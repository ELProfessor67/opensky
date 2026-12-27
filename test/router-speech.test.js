const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { OpenRouterText } = require("../app/openrouter");
const { hear } = require("../app/voice-services");
const { speechModels, transcribeAway } = require("../app/router-speech");
const { setOption } = require("../app/options");
const { trouble } = require("../app/trouble");
const { wave } = require("../app/speech");

const url = "https://openrouter.ai/api/v1/audio/transcriptions";
const clip = wave(Buffer.alloc(32000), 16000);
const send = (request, options = {}) =>
  transcribeAway(clip, {
    key: "sk-or-sample",
    model: "openai/whisper-1",
    language: "auto",
    signal: new AbortController().signal,
    request,
    ...options,
  });

function setup(answer, { working = () => false } = {}) {
  const requests = [],
    actions = [],
    errors = [],
    done = [];
  const request = async (address, options) => {
    requests.push({ address, options });
    return answer(requests.length, options);
  };
  const client = new OpenRouterText(
    "sk-or-sample",
    {
      model: "openai/gpt-6.1-terra",
      // As the main process passes it, with the model from Settings.
      hearAway: (audio, signal) =>
        hear(audio, {
          model: "openai/whisper-1",
          key: "sk-or-sample",
          ai: "openrouter",
          language: "en",
          request,
          signal,
        }),
      language: "en",
      partial() {},
      working,
      arm() {},
      cancel() {},
      status() {},
      missed: () => done.push("missed"),
      done: (message) => done.push(message),
      error: (message) => errors.push(message),
      frame: assert.fail,
      act: async (steps) => void actions.push(...steps),
    },
    request,
  );
  const input = (n, loud = false) => {
    const frame = Buffer.alloc(client.rate / 25, loud ? 20 : 0);
    for (let i = 0; i < n; i++) client.audio(frame);
  };
  return { client, input, requests, actions, errors, done };
}
const settle = async () => {
  for (let i = 0; i < 8; i++) await tick();
};

test("a spoken command goes to the chosen model once, during the pause", async () => {
  const { client, input, requests, actions, errors } = setup(() =>
    Response.json({ text: "Scroll down." }),
  );
  input(30, true);
  input(24);
  await settle();
  // No previews, because each one costs money.
  assert.equal(requests.length, 0);
  input(1);
  await settle();
  assert.equal(requests.length, 1);
  const { address, options } = requests[0];
  assert.equal(address, url);
  assert.equal(options.redirect, "error");
  assert.equal(options.headers.Authorization, "Bearer sk-or-sample");
  const body = JSON.parse(options.body);
  assert.equal(body.model, "openai/whisper-1");
  assert.equal(body.language, "en");
  assert.equal(body.input_audio.format, "wav");
  const audio = Buffer.from(body.input_audio.data, "base64");
  assert.equal(audio.toString("latin1", 0, 4), "RIFF");
  assert.deepEqual(actions, [{ action: "scroll", dy: 600 }]);
  assert.deepEqual(errors, []);
  client.close();
});

test("a request waits for the whole pause, and long thoughts cost little", async () => {
  const { client, input, requests, actions } = setup(() =>
    Response.json({ text: "Write to Sam about" }),
  );
  const asked = [];
  client.ask = async (_, audio, pending) =>
    asked.push(
      await client.speech.transcript(audio, AbortSignal.any([]), pending),
    );
  input(30, true);
  for (let i = 0; i < 5; i++) {
    input(40);
    await settle();
    input(20, true);
  }
  // Two pauses looked like the end. After that it waits for the real one.
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ options }) => options.signal.aborted));
  input(59);
  await settle();
  assert.deepEqual([requests.length, asked], [2, []]);
  input(1);
  await settle();
  assert.equal(requests.length, 3);
  assert.deepEqual(asked, ["Write to Sam about"]);
  assert.deepEqual(actions, []);
  client.close();
});

test("noise that comes back as Chinese isn’t a Hindi request", async () => {
  const hear = (text, language) =>
    send(async () => Response.json({ text }), { language });
  assert.equal(await hear("请不吝点赞订阅", "hi"), "");
  assert.equal(await hear("ご視聴ありがとうございました", "en"), "");
  assert.equal(await hear("बजट खोलो", "hi"), "बजट खोलो");
  assert.equal(await hear("北京 का मौसम बताओ", "hi"), "北京 का मौसम बताओ");
  assert.equal(await hear("打开计算器", "auto"), "打开计算器");
  assert.equal(await hear("打开计算器", "zh-Hans"), "打开计算器");
});

test("a failed clip stops voice and isn’t sent anywhere else", async () => {
  const { client, input, requests, actions, errors } = setup(
    () => new Response("secret provider text", { status: 502 }),
  );
  input(30, true);
  input(60);
  await settle();
  assert.deepEqual(
    requests.map((r) => r.address),
    [url],
  );
  assert.deepEqual(errors, ["OpenRouter couldn’t turn speech into text."]);
  assert.deepEqual(actions, []);
  client.close();
});

test("words that arrive after Stop do nothing", async () => {
  const late = Promise.withResolvers();
  const { client, input, requests, actions, errors, done } = setup(
    () => late.promise,
  );
  input(30, true);
  input(60);
  await settle();
  assert.equal(requests.length, 1);
  client.close();
  assert.equal(requests[0].options.signal.aborted, true);
  late.resolve(Response.json({ text: "Scroll down." }));
  await settle();
  assert.deepEqual([actions, errors, done], [[], [], []]);
});

test("a clip without words asks for nothing", async () => {
  const { client, input, requests, actions, done } = setup(() =>
    Response.json({ text: "Thank you." }),
  );
  input(30, true);
  input(60);
  await settle();
  assert.equal(requests.length, 1);
  assert.deepEqual(done, ["missed"]);
  assert.deepEqual(actions, []);
  client.close();
});

test("a sound during other work holds the next step until it was read", async () => {
  const first = Promise.withResolvers();
  const { client, input, requests } = setup(() => first.promise, {
    working: () => true,
  });
  input(20, true);
  await settle();
  // Read before the pause, or a noise that goes on would stop the work.
  assert.equal(requests.length, 1);
  assert.equal(client.speech.unclear, true);
  client.close();
});

test("each refusal says what to do and never repeats the service’s text", async () => {
  for (const [status, message] of [
    [401, "Check your OpenRouter API key."],
    [402, "OpenRouter needs more credits."],
    [429, "OpenRouter rate limit reached. Try again shortly."],
    [404, "OpenRouter couldn’t turn speech into text."],
    [500, "OpenRouter couldn’t turn speech into text."],
  ])
    await assert.rejects(
      send(async () => new Response("sk-or-sample leaked", { status })),
      { message },
    );
  for (const request of [
    async () => Promise.reject(Error("fetch failed")),
    async () => new Response("not json"),
    async () => Response.json({ words: [] }),
  ])
    await assert.rejects(send(request), {
      message: "OpenRouter couldn’t turn speech into text.",
    });
});

test("a language without a two-letter code is left to the model", async () => {
  const bodies = [];
  const request = async (_, { body }) => {
    bodies.push(JSON.parse(body));
    return Response.json({ text: "Hello" });
  };
  await send(request, { language: "auto" });
  await send(request, { language: "zh-Hant" });
  assert.equal("language" in bodies[0], false);
  assert.equal(bodies[1].language, "zh");
});

test("the list needs no key and drops anything malformed", async () => {
  const models = await speechModels(async (address, options) => {
    assert.equal(address, url + "/models");
    assert.equal(options.headers, undefined);
    return Response.json({
      data: [
        {
          id: "openai/gpt-4o-mini-transcribe",
          name: "OpenAI: GPT-4o Mini Transcribe",
          endpoints: [{ provider_name: "OpenAI" }],
        },
        {
          id: "openai/whisper-large-v3",
          name: "bad\nname",
          endpoints: [{ provider_name: "Groq" }, { provider_name: "Together" }],
        },
        { id: "../escape" },
        null,
      ],
    });
  });
  assert.deepEqual(models, [
    {
      id: "openai/gpt-4o-mini-transcribe",
      name: "GPT-4o Mini Transcribe",
      company: "OpenAI",
    },
    {
      id: "openai/whisper-large-v3",
      name: "openai/whisper-large-v3",
      company: "",
    },
  ]);
  await assert.rejects(speechModels(async () => Response.json({})));
  await assert.rejects(
    speechModels(async () => new Response("", { status: 500 })),
  );
});

test("Settings stores only a model name, or nothing for this computer", () => {
  const on = setOption({}, "routerSpeech", "openai/whisper-1");
  assert.equal(on.routerSpeech, "openai/whisper-1");
  assert.equal(setOption(on, "routerSpeech", "").routerSpeech, "");
  for (const bad of [null, true, "whisper", "a/b c", "https://x.example/a"])
    assert.throws(() => setOption({}, "routerSpeech", bad));
});

test("a failure offers this computer and another try, and never switches", () => {
  const tr = (text, values = {}) =>
    text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "{" + name + "}");
  for (const original of [
    "OpenRouter couldn’t turn speech into text.",
    "OpenRouter took more than {seconds} seconds to turn speech into text.",
  ]) {
    const page = trouble(original, {
      connection: "openrouter",
      platform: "win32",
      tr,
    });
    assert.equal(page.id, "unheard");
    assert.deepEqual(page.left, {
      label: "Use this PC",
      act: "settings",
      page: "speech",
    });
    assert.equal(page.right.act, "listen");
  }
});
