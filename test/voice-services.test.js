const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hear,
  say,
  modelsOf,
  startVoice,
  checkVoiceKey,
  languageOf,
  novaLanguage,
} = require("../app/voice-services");
const { short, long } = require("../app/sarvam-voices");
const { setOption } = require("../app/options");
const { trouble } = require("../app/trouble");
const { voiceName } = require("../app/router-voice");
const { voiceService, voiceServiceName, voiceServices } = require("../app/ai");
const { availableKey, readKey, saveConfig } = require("../app/providers");
const { wave } = require("../app/speech");

const clip = wave(Buffer.alloc(32000), 16000);
const sound = Buffer.from(clip.split(",")[1], "base64");
const signal = new AbortController().signal;
// Answers once and keeps what was sent.
function service(answer) {
  const sent = [];
  const request = async (address, options) => {
    sent.push({ address: new URL(address), ...options });
    return answer(sent.length, options);
  };
  return { sent, request };
}
const words = (transcript) =>
  Response.json({
    results: { channels: [{ alternatives: [{ transcript }] }] },
  });
const listen = (request, options) =>
  hear(clip, {
    model: "deepgram:nova-3",
    key: "sample-key",
    ai: "claude",
    language: "hi",
    request,
    signal,
    ...options,
  });

test("Deepgram gets the clip once, and may not keep it", async () => {
  const { sent, request } = service(() => words(" नीचे  स्क्रॉल करो "));
  assert.equal(await listen(request), "नीचे स्क्रॉल करो");
  assert.equal(sent.length, 1);
  const [{ address, headers, body, redirect }] = sent;
  assert.equal(
    address.origin + address.pathname,
    "https://api.deepgram.com/v1/listen",
  );
  assert.equal(address.searchParams.get("model"), "nova-3");
  assert.equal(address.searchParams.get("language"), "hi");
  assert.equal(address.searchParams.get("mip_opt_out"), "true");
  assert.equal(headers.Authorization, "Token sample-key");
  assert.equal(headers["Content-Type"], "audio/wav");
  assert.equal(redirect, "error");
  assert.deepEqual(body, sound);
});

test("the language is the one they chose, or several at once", () => {
  assert.equal(novaLanguage("auto"), "multi");
  assert.equal(novaLanguage("ur"), "ur");
  assert.equal(novaLanguage("en"), "en");
  assert.equal(novaLanguage("zh-Hant"), "zh-Hant");
});

test("noise and words in a strange script are no request", async () => {
  for (const heard of ["", "[noise]", "谢谢观看"])
    assert.equal(await listen(service(() => words(heard)).request), "");
});

test("Deepgram’s problems name Deepgram and never quote it", async () => {
  for (const [status, message, page] of [
    [401, /^Deepgram didn’t accept your key/, "voiceKey"],
    [402, /^Deepgram needs more credits/, "other"],
    [429, /^Deepgram rate limit reached/, "other"],
    [500, /^Deepgram couldn’t turn speech into text/, "unheard"],
  ]) {
    const { sent, request } = service(
      () => new Response("sample-key leaked", { status }),
    );
    const error = await listen(request).then(assert.fail, (e) => e);
    assert.match(error.message, message);
    assert.equal(sent.length, 1);
    const shown = trouble(error.message, {
      connection: "claude",
      speech: "Deepgram",
      platform: "win32",
      original: error.text,
      tr: (text, values = {}) =>
        text.replace(/\{(\w+)\}/g, (gap, name) => values[name] ?? gap),
    });
    assert.equal(shown.id, page);
    // It isn't Claude's key, limit or connection.
    assert.ok(!(shown.title + shown.text).includes("Claude"));
  }
  const offline = service(() => {
    throw Error("fetch failed");
  });
  await assert.rejects(listen(offline.request), /Deepgram couldn’t/);
  const none = service(assert.fail);
  await assert.rejects(listen(none.request, { key: "" }), /accept your key/);
});

test("Stop ends the clip without a problem of its own", async () => {
  const stop = new AbortController();
  const { request } = service((_, options) => {
    stop.abort(Error("Cancelled"));
    throw options.signal.reason;
  });
  await assert.rejects(listen(request, { signal: stop.signal }), /Cancelled/);
});

test("OpenRouter’s speech problems aren’t about another AI’s key", async () => {
  const refused = service(() => new Response("", { status: 401 }));
  const ask = (ai) =>
    hear(clip, {
      model: "openai/whisper-1",
      key: "sk-or-sample",
      ai,
      language: "en",
      request: refused.request,
      signal,
    }).then(assert.fail, (e) => e.message);
  assert.equal(await ask("openrouter"), "Check your OpenRouter API key.");
  assert.match(await ask("claude"), /Settings → Voice/);
});

const speak = (text, request, options) =>
  say(text, {
    key: "sample-key",
    ai: "claude",
    language: "auto",
    request,
    signal,
    ...options,
  });
test("Sarvam gets the text, the voice and the language of the letters", async () => {
  const { sent, request } = service(() =>
    Response.json({ audios: [sound.toString("base64")] }),
  );
  const options = { model: "sarvam:bulbul:v4-flash", voice: "shubh_enhi_ads" };
  assert.deepEqual(await speak("हो गया।", request, options), sound);
  assert.equal(sent[0].address.href, "https://api.sarvam.ai/text-to-speech");
  assert.equal(sent[0].headers["api-subscription-key"], "sample-key");
  assert.deepEqual(JSON.parse(sent[0].body), {
    text: "हो गया।",
    language_code: "hi-IN",
    model: "bulbul:v4-flash",
    speaker: "shubh_enhi_ads",
    output_audio_codec: "wav",
  });
  await speak("ହେଲା", request, options);
  assert.equal(JSON.parse(sent[1].body).language_code, "od-IN");
});

test("Bakbak gets the text, and an English word keeps the voice’s language", async () => {
  const { sent, request } = service(() => new Response(sound));
  const options = { model: "bakbak:m1", voice: "v-1", native: "hi" };
  assert.deepEqual(await speak("Done.", request, options), sound);
  assert.equal(
    sent[0].address.href,
    "https://hub.getraya.app/v1/text-to-speech",
  );
  assert.equal(sent[0].headers["X-API-Key"], "sample-key");
  const body = JSON.parse(sent[0].body);
  assert.equal(body.voice_id, "v-1");
  assert.equal(body.model, "m1");
  assert.equal(body.language, "hi");
  assert.equal(body.output_format.container, "wav");
  // M1 doesn't speak Tamil. Nothing is sent.
  await assert.rejects(speak("முடிந்தது", request, options), /can’t say this/);
  assert.equal(sent.length, 1);
});

test("letters decide the language, then the setting", () => {
  for (const [text, setting, language] of [
    ["हो गया। Chrome खुला है।", "auto", "hi"],
    ["झाले", "mr", "mr"],
    ["Done.", "auto", "en"],
    ["Done.", "hi", "hi"],
    ["Done.", "ur", "en"],
    ["C’est fini.", "fr", ""],
    ["ہو گیا", "ur", ""],
  ])
    assert.equal(languageOf(text, setting), language, text + setting);
});

test("a failed voice says so once, without the service’s words", async () => {
  for (const [model, name] of [
    ["sarvam:bulbul:v3", "Sarvam"],
    ["bakbak:standard", "Bakbak"],
  ])
    for (const [status, message] of [
      [403, "didn’t accept your key"],
      [402, "needs more credits"],
      [429, "rate limit reached"],
      [422, "Choose another voice or model."],
      [503, "isn’t answering"],
    ]) {
      const { sent, request } = service(
        () => new Response("sample-key", { status }),
      );
      const error = await speak("Done.", request, {
        model,
        voice: "a",
      }).then(assert.fail, (e) => e);
      assert.ok(error.message.includes(message), error.message);
      if (status !== 422) assert.ok(error.message.startsWith(name));
      assert.equal(sent.length, 1);
    }
  const page = service(() => new Response("<html>"));
  await assert.rejects(
    speak("Done.", page.request, { model: "bakbak:standard", voice: "a" }),
    /isn’t answering/,
  );
});

test("each service lists its own models and voices", async () => {
  assert.equal(short.length, 37);
  assert.equal(long.length, 222);
  assert.ok([...short, ...long].every(voiceName));
  const [flash, v3] = await modelsOf("sarvam", "", assert.fail);
  assert.ok(flash.voices.includes(startVoice(flash, "hi")));
  assert.match(startVoice(flash, "ta"), /_ta_/);
  assert.match(startVoice(flash, "en-US"), /_en_/);
  assert.ok(v3.voices.includes(startVoice(v3, "hi")));
  const { sent, request } = service(() =>
    Response.json({
      voices: [
        { id: "e-1", name: "Emma", language: "en-us", model: "m1" },
        { id: "h-1", name: "Asha", language: "hi", model: "m1" },
        { id: "s-1", name: "Ravi", language: "hi", model: "standard" },
        { id: 3, name: "Broken" },
        null,
      ],
    }),
  );
  const [m1, standard] = await modelsOf("bakbak", "sample-key", request);
  assert.equal(sent[0].headers["X-API-Key"], "sample-key");
  assert.deepEqual(m1.voices, ["e-1", "h-1"]);
  assert.equal(m1.labels["h-1"], "Asha");
  assert.equal(startVoice(m1, "hi"), "h-1");
  assert.equal(startVoice(m1, "en"), "e-1");
  assert.equal(startVoice(standard, "fr"), "s-1");
  await assert.rejects(modelsOf("bakbak", "", assert.fail), /accept your key/);
});

test("a key is checked with its own service only, and free of charge", async () => {
  for (const [id, address, status] of [
    ["deepgram", "https://api.deepgram.com/v1/auth/token", 200],
    ["sarvam", "https://api.sarvam.ai/text-to-speech", 400],
    ["bakbak", "https://hub.getraya.app/v1/voices", 200],
  ]) {
    const good = service(() => new Response("", { status }));
    await checkVoiceKey(id, "sample-key-1234", good.request);
    assert.equal(good.sent[0].address.href, address);
    if (good.sent[0].body) assert.equal(JSON.parse(good.sent[0].body).text, "");
    const bad = service(() => new Response("", { status: 403 }));
    await assert.rejects(
      checkVoiceKey(id, "sample-key-1234", bad.request),
      /didn’t accept this key/,
    );
    const away = service(() => new Response("", { status: 503 }));
    await assert.rejects(
      checkVoiceKey(id, "sample-key-1234", away.request),
      /Couldn’t reach/,
    );
    // Somebody pasted the key of another company.
    await assert.rejects(
      checkVoiceKey(id, "sk-or-v1-sample", assert.fail),
      /didn’t accept this key/,
    );
  }
  await assert.rejects(checkVoiceKey("openrouter", "sample-key", assert.fail));
});

test("a voice service is never an AI, and never one to fall back on", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text),
    decryptString: String,
  };
  for (const id of ["deepgram", "sarvam", "bakbak"]) {
    assert.throws(
      () => saveConfig({}, { provider: id, model: "a", key: "k" }, storage, {}),
      /Unknown connection/,
    );
    const env = { [id.toUpperCase() + "_API_KEY"]: "sample" };
    assert.equal(availableKey({}, env), undefined);
    assert.equal(readKey(id, {}, storage, env), "sample");
  }
});

test("only models Opensky knows can be picked by name", () => {
  for (const { hears = [], speaks = [], id } of voiceServices)
    for (const [list, option] of [
      [hears, "routerSpeech"],
      [speaks, "spokenModel"],
    ])
      for (const model of list) {
        assert.equal(setOption({}, option, model.id)[option], model.id);
        assert.equal(voiceService(model.id), id);
      }
  assert.throws(() => setOption({}, "routerSpeech", "sarvam:bulbul:v3"));
  assert.throws(() => setOption({}, "spokenModel", "deepgram:nova-3"));
  // The same company’s model at OpenRouter still goes through OpenRouter.
  assert.equal(voiceServiceName("deepgram/nova-3"), "OpenRouter");
  assert.equal(voiceService(""), "");
});
