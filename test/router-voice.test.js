const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const {
  voiceModels,
  firstVoice,
  spokenText,
  opening,
  sayAway,
  speakAway,
} = require("../app/router-voice");
const { Speaker } = require("../app/speaker");
const { setOption } = require("../app/options");

const url = "https://openrouter.ai/api/v1/audio/speech";
const sound = (bytes = [1, 2, 3]) =>
  new Response(Uint8Array.from(bytes), {
    headers: { "content-type": "audio/mpeg" },
  });
const options = (request, more = {}) => ({
  key: "sk-or-sample",
  model: "elevenlabs/eleven-flash-v2.5",
  voice: "george",
  format: "mp3",
  signal: new AbortController().signal,
  request,
  ...more,
});
const settle = async () => {
  for (let i = 0; i < 8; i++) await tick();
};

test("a reply goes to the chosen model and voice, once", async () => {
  const requests = [],
    played = [];
  await speakAway("Done. The file is saved.", {
    ...options(async (address, init) => {
      requests.push({ address, init });
      return sound();
    }),
    play: async (file) => void played.push([...file]),
  });
  assert.equal(requests.length, 1);
  const { address, init } = requests[0];
  assert.equal(address, url);
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, "Bearer sk-or-sample");
  assert.deepEqual(JSON.parse(init.body), {
    model: "elevenlabs/eleven-flash-v2.5",
    input: "Done. The file is saved.",
    response_format: "mp3",
    voice: "george",
  });
  assert.deepEqual(played, [[1, 2, 3]]);
});

test("each piece is spoken in the language from Settings", async () => {
  const hint = async (model, language) => {
    let body;
    await sayAway(
      "ठीक है",
      options(async (_, init) => ((body = JSON.parse(init.body)), sound()), {
        model,
        language,
      }),
    );
    return body.provider;
  };
  const says = (code) => ({
    options: { elevenlabs: { language_code: code } },
  });
  const flash = "elevenlabs/eleven-flash-v2.5";
  assert.deepEqual(await hint(flash, "hi"), says("hi"));
  assert.deepEqual(await hint(flash, "zh-Hant"), says("zh"));
  assert.deepEqual(await hint("elevenlabs/eleven-v4", "nb"), says("no"));
  // A code it doesn't know would be refused.
  for (const [model, language] of [
    [flash, "auto"],
    [flash, "yo"],
    ["elevenlabs/eleven-flash-v2", "hi"],
    ["google/gemini-3.8-flash-tts", "hi"],
  ])
    assert.equal(await hint(model, language), undefined);
});

test("the voice starts with a short piece that can be asked for early", async () => {
  const first =
    "The monthly budget is two hundred and five dollars over its limit.";
  const text = first + " Groceries cost the most. Rent stayed the same.";
  assert.deepEqual(spokenText(text), [
    first,
    "Groceries cost the most. Rent stayed the same.",
  ]);
  // The end of what was written so far can still change.
  assert.equal(opening(first), "");
  assert.equal(opening(first + " Gro"), first);

  const sent = [],
    played = [];
  await speakAway(text, {
    ...options(async (_, { body }) => {
      sent.push(JSON.parse(body).input);
      return sound([2]);
    }),
    ready: { text: first, sound: Promise.resolve(Buffer.from([1])) },
    play: async (file) => void played.push([...file]),
  });
  assert.deepEqual(sent, ["Groceries cost the most. Rent stayed the same."]);
  assert.deepEqual(played, [[1], [2]]);
});

test("the next piece is handed over early, and a failure lets this one end", async () => {
  const text = Array.from({ length: 3 }, (_, i) =>
    (i + " word").repeat(40).concat("."),
  ).join(" ");
  const turns = [];
  let sent = 0;
  const said = speakAway(text, {
    ...options(async () =>
      ++sent === 3 ? new Response("no", { status: 402 }) : sound(),
    ),
    play: () => {
      const turn = Promise.withResolvers();
      turns.push(turn);
      return turn.promise;
    },
  });
  let failed;
  said.catch((error) => (failed = error.message));
  await settle();
  assert.deepEqual([turns.length, sent], [2, 2]);
  turns[0].resolve();
  await settle();
  assert.deepEqual([turns.length, sent, failed], [2, 3, undefined]);
  turns[1].resolve();
  await settle();
  assert.equal(failed, "OpenRouter needs more credits.");
});

test("only the next piece is on its way, and Stop ends both", async () => {
  const text = Array.from({ length: 5 }, (_, i) =>
    (i + " word").repeat(40).concat("."),
  ).join(" ");
  const pieces = spokenText(text);
  assert.ok(pieces.length >= 3);
  const signals = [],
    controller = new AbortController();
  const said = speakAway(text, {
    ...options(
      async (_, { signal }) => {
        signals.push(signal);
        return sound();
      },
      { signal: controller.signal },
    ),
    play: () =>
      new Promise((_, reject) =>
        controller.signal.addEventListener("abort", () =>
          reject(Error("stopped")),
        ),
      ),
  });
  await settle();
  assert.equal(signals.length, 2);
  controller.abort();
  await assert.rejects(said);
  await settle();
  assert.equal(signals.length, 2);
  assert.ok(signals.every((s) => s.aborted));
});

test("a refusal says what to do and never repeats the service’s text", async () => {
  for (const [status, message] of [
    [400, "Choose another voice or model."],
    [401, "Check your OpenRouter API key."],
    [402, "OpenRouter needs more credits."],
    [429, "OpenRouter rate limit reached. Try again shortly."],
    [500, "OpenRouter isn’t answering."],
  ])
    await assert.rejects(
      sayAway(
        "Hi",
        options(async () => new Response("sk-or-sample leaked", { status })),
      ),
      { message },
    );
  let sent = 0;
  for (const request of [
    async () => Promise.reject(Error("fetch failed")),
    async () => Response.json({ url: "https://example.com/a.mp3" }),
    async () => sound([]),
  ])
    await assert.rejects(
      sayAway(
        "Hi",
        options((...args) => (sent++, request(...args))),
      ),
      { message: "OpenRouter isn’t answering." },
    );
  assert.equal(sent, 3);
});

test("raw sound becomes a file that says how fast to play it", async () => {
  const file = await sayAway(
    "Hi",
    options(async () => sound([1, 0, 2, 0, 3]), { format: "pcm" }),
  );
  assert.equal(file.toString("latin1", 0, 4), "RIFF");
  assert.equal(file.readUInt32LE(24), 44100);
  assert.deepEqual([...file.subarray(44)], [1, 0, 2, 0]);
});

test("formatting and long addresses aren’t read out", () => {
  assert.deepEqual(
    spokenText("## Done\n- **Two** files\n- https://www.example.com/a?b=c"),
    ["Done Two files example.com"],
  );
  assert.deepEqual(spokenText("…\n\n---"), []);
  const long = spokenText("One more sentence here. ".repeat(500));
  assert.ok(long.join(" ").length <= 1200);
  assert.ok(long.every((p) => p.length <= 300 && p.endsWith(".")));
  const unbroken = spokenText("字".repeat(700));
  assert.ok(unbroken.every((p) => p.length <= 300));
  assert.equal(unbroken.join("").length, 700);
});

const model = (id, { voices, formats, languages, description } = {}) => ({
  id,
  name: "Maker: " + id.split("/")[1],
  description,
  endpoints: [{ provider_name: "Maker" }],
  output_modalities: [
    {
      type: "speech",
      languages,
      supported_parameters: {
        voice: voices ? { values: voices } : { type: "unknown" },
        response_format: { values: formats || ["mp3", "pcm"] },
      },
    },
  ],
});
test("the list needs no key and puts many languages first", async () => {
  const list = await voiceModels(async (address, init) => {
    assert.equal(address, url + "/models");
    assert.equal(init.headers, undefined);
    return Response.json({
      data: [
        model("a/english", {
          description: "An English-only, fast text-to-speech model.",
        }),
        model("a/quiet"),
        model("a/some", { description: "A multilingual model." }),
        model("a/many", { description: "Supports 90+ languages.", voices: [] }),
        model("a/listed", { languages: ["hi", "en", "ur"] }),
        model("a/wave", { formats: ["pcm", "wav"] }),
        model("heygen/raw", { formats: ["pcm"] }),
        // Nobody says how fast this one has to be played.
        model("a/raw", { formats: ["pcm"] }),
        model("elevenlabs/eleven-flash-v2.5", {
          description: "Supports 32 languages.",
          voices: ["george", "bad\nname", 5],
        }),
        { id: "../escape" },
        null,
      ],
    });
  });
  assert.deepEqual(
    list.map((m) => [m.id, m.languages, m.format]),
    [
      ["elevenlabs/eleven-flash-v2.5", "32", "mp3"],
      ["a/many", "90+", "mp3"],
      ["a/listed", "3", "mp3"],
      ["a/some", "many", "mp3"],
      ["a/quiet", "", "mp3"],
      ["a/wave", "", "wav"],
      ["heygen/raw", "", "pcm"],
      ["a/english", "en", "mp3"],
    ],
  );
  assert.deepEqual(list[0].voices, ["george"]);
  assert.equal(list[0].company, "Maker");
  await assert.rejects(voiceModels(async () => Response.json({})));
  await assert.rejects(
    voiceModels(async () => new Response("", { status: 500 })),
  );
});

test("the first voice speaks the person’s language if its name says so", () => {
  const voices = ["cs-CZ-Grant:M", "en-US-Ann:M", "hi-IN-Arjun:M"];
  assert.equal(firstVoice(voices, "hi-IN"), "hi-IN-Arjun:M");
  assert.equal(firstVoice(voices, "ur"), "en-US-Ann:M");
  assert.equal(
    firstVoice(["en_paul_sad", "en_paul_neutral"]),
    "en_paul_neutral",
  );
  assert.equal(firstVoice(["george"], "auto"), "george");
  assert.equal(firstVoice([]), "");
});

test("Settings stores only a model and a voice name", () => {
  assert.equal(setOption({}, "spokenModel", "a/b").spokenModel, "a/b");
  assert.equal(setOption({}, "spokenModel", "").spokenModel, "");
  assert.equal(setOption({}, "spokenVoice", "george").spokenVoice, "george");
  for (const bad of [null, true, "b", "https://x.example/a"])
    assert.throws(() => setOption({}, "spokenModel", bad));
  for (const bad of [null, "", "a\nb", "a".repeat(161)])
    assert.throws(() => setOption({}, "spokenVoice", bad));
});

function fakeContext(decode = async () => ({ duration: 1 })) {
  const context = {
    state: "running",
    currentTime: 0,
    starts: [],
    decodeAudioData: decode,
    createBufferSource: () =>
      (context.source = {
        connect() {},
        start: (at) => context.starts.push(at),
      }),
    resume: async () => {},
    close: async () => void (context.state = "closed"),
  };
  return context;
}
test("the player says whether a sound was heard, and Stop is immediate", async () => {
  let context = fakeContext();
  const speaker = new Speaker(() => context);
  let playing = speaker.play([1, 2]);
  await settle();
  context.source.onended();
  assert.equal(await playing, true);
  speaker.stop();
  assert.equal(context.state, "closed");

  context = fakeContext();
  playing = speaker.play([1, 2]);
  await settle();
  speaker.stop();
  assert.equal(context.state, "closed");
  assert.equal(await playing, undefined);

  context = fakeContext(async () => Promise.reject(Error("bad file")));
  assert.equal(await speaker.play([1]), false);

  // Stopped while the file was still being read, it never starts.
  const slow = Promise.withResolvers();
  context = fakeContext(() => slow.promise);
  playing = speaker.play([1]);
  speaker.stop();
  slow.resolve({ duration: 1 });
  assert.equal(await playing, undefined);
  assert.deepEqual(context.starts, []);
});

test("pieces follow each other without a gap in one output", async () => {
  const context = fakeContext();
  let opened = 0;
  const speaker = new Speaker(() => (opened++, context));
  const first = speaker.play([1]);
  await settle();
  const { source } = context;
  context.currentTime = 0.4;
  const second = speaker.play([2]);
  await settle();
  assert.deepEqual([opened, context.starts], [1, [0, 1]]);
  source.onended();
  assert.equal(await first, true);
  assert.equal(context.state, "running");
  speaker.stop();
  assert.equal(await second, undefined);
  assert.equal(context.state, "closed");
});
