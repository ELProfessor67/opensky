// Speech services that only do speech. Any AI that answers in text can use
// them, so one company can hear, another think and a third speak. Each gets
// only its own part, with its own key, and none ever stands in for another.
const { voiceServices, voiceService, recognize } = require("./ai");
const { cleanTranscript } = require("./commands");
const { languageCode, strayScript } = require("./languages");
const { madeUp } = require("./local-services");
const { transcribeAway } = require("./router-speech");
const {
  sayAway,
  voiceModels,
  voiceName,
  firstVoice,
} = require("./router-voice");
const { short, long } = require("./sarvam-voices");

const nameOf = (id) => voiceServices.find((s) => s.id === id)?.name;

// The words of a problem, for the person. Never what a service wrote: that can
// quote a key or a request.
class ServiceError extends Error {
  constructor(text, service, more) {
    const values = { service: nameOf(service), ...more };
    super(text.replace(/\{(\w+)\}/g, (gap, name) => values[name] ?? gap));
    Object.assign(this, { text, values });
  }
}
const badKey =
  "{service} didn’t accept your key. Check it in Settings → Voice.";
const noCredit = "{service} needs more credits. Add some there.";
const tooMany = "{service} rate limit reached. Try again shortly.";
const unheard = "{service} couldn’t turn speech into text.";
const silent = "{service} isn’t answering. Try again soon.";
const otherVoice = "Choose another voice or model.";
const otherLanguage =
  "{service} can’t say this language. Choose another voice model.";
const refusals = { 401: badKey, 403: badKey, 402: noCredit, 429: tooMany };

// OpenRouter as the AI has pages of its own for its key and credit. Next to
// another AI, the same words would point at the wrong company.
const fromRouter = {
  "Check your OpenRouter API key.": badKey,
  "OpenRouter needs more credits.": noCredit,
  "OpenRouter rate limit reached. Try again shortly.": tooMany,
};
const asService = (error) =>
  fromRouter[error.message]
    ? new ServiceError(fromRouter[error.message], "openrouter")
    : error;

const maxBytes = 24 << 20;
async function bytes(response, limit = maxBytes) {
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > limit) throw Error("Too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

// ——— Deepgram ———
// What Nova-3 knows on its own. Any other language, and Automatic, uses the
// model that follows somebody who changes language halfway.
const nova = new Set(
  `ab ady af ak am ar as az be bg bn brx bs ca ckb cs cy da dav de dv el en es
   et eu fa fi fr fy gl gu ha he hi hr hu hy id is it ja ka kab kbd kk kln kmr
   kn ko kok ks ky lg lt luo lv mhr mk ml mn mr ms ne nl no nr or pa pl ps pt ro
   ru rw sat sd si sk sl sq sr sv sw ta te th tl tn tr ug uk ur uz ve vi yo zh
   zh-Hans zh-Hant zu`.split(/\s+/),
);
const novaLanguage = (language) => {
  const code = languageCode(language);
  const base = { nb: "no", fil: "tl" }[code] || code.split("-")[0];
  return nova.has(code) ? code : nova.has(base) ? base : "multi";
};
const hearLimit = 30000;
async function deepgram(wav, { key, language, request, signal }) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(hearLimit)]);
  const address = new URL("https://api.deepgram.com/v1/listen");
  address.search = new URLSearchParams({
    model: "nova-3",
    language: novaLanguage(language),
    smart_format: "true",
    // Without this, Deepgram may keep the voice to improve its models.
    mip_opt_out: "true",
  });
  let response, data;
  try {
    response = await request(address.href, {
      method: "POST",
      redirect: "error",
      signal: stop,
      headers: { Authorization: "Token " + key, "Content-Type": "audio/wav" },
      body: Buffer.from(wav.split(",")[1], "base64"),
    });
    if (response.ok) data = JSON.parse(await bytes(response, 4 << 20));
  } catch {
    if (signal.aborted) throw signal.reason;
    if (stop.aborted)
      throw new ServiceError(
        "{service} took more than {seconds} seconds to turn speech into text.",
        "deepgram",
        { seconds: hearLimit / 1000 },
      );
    throw new ServiceError(unheard, "deepgram");
  }
  signal.throwIfAborted();
  if (!response.ok)
    throw new ServiceError(refusals[response.status] || unheard, "deepgram");
  const words = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if (typeof words !== "string") throw new ServiceError(unheard, "deepgram");
  const text = cleanTranscript(words.replace(/\s+/g, " "), language);
  return madeUp.test(text) || strayScript(text, language) ? "" : text;
}

// One finished clip to the service in `model`. `ai` is the connection that
// answers. Without a key nothing is sent.
async function hear(wav, { model, key, ai, tr, ...options }) {
  const service = voiceService(model);
  try {
    if (!key) throw new ServiceError(badKey, service);
    if (service === "deepgram") return await deepgram(wav, { key, ...options });
    return await transcribeAway(wav, { model, key, tr, ...options });
  } catch (caught) {
    const error = ai === "openrouter" ? caught : asService(caught);
    throw error.text && tr ? Error(tr(error.text, error.values)) : error;
  }
}

// ——— Replies out loud ———
const scripts = {
  Devanagari: ["hi", "mr", "ne"],
  Bengali: ["bn", "as"],
  Gujarati: ["gu"],
  Gurmukhi: ["pa"],
  Kannada: ["kn"],
  Malayalam: ["ml"],
  Oriya: ["or"],
  Tamil: ["ta"],
  Telugu: ["te"],
};
// Both services want to be told the language, and read only its usual script.
// The letters say more than the setting, which can be Automatic. Empty means
// that neither could say it.
function languageOf(text, language) {
  const spoken = languageCode(language).split("-")[0];
  const count = (script) =>
    text.match(new RegExp(`\\p{Script=${script}}`, "gu"))?.length ?? 0;
  const indian = Object.keys(scripts)
    .map((script) => [count(script), script])
    .sort((a, b) => b[0] - a[0])[0];
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  // A few English names don't make a Hindi sentence English.
  if (indian[0] && indian[0] * 4 >= letters) {
    const fits = scripts[indian[1]];
    return fits.includes(spoken) ? spoken : fits[0];
  }
  if (count("Latin") * 2 < letters) return "";
  // In Urdu or Arabic, Latin letters are English. French uses them itself.
  if (
    spoken === "auto" ||
    (spoken !== "en" && new Intl.Locale(spoken).maximize().script !== "Latn")
  )
    return Object.values(scripts).flat().includes(spoken) ? spoken : "en";
  return spoken === "en" ? "en" : "";
}
const sarvamCodes = new Set("bn en gu hi kn ml mr or pa ta te".split(" "));
const bakbakCodes = {
  m1: new Set(["hi", "en", "kn"]),
  standard: new Set("hi mr te kn bn as gu ne ml ta pa en".split(" ")),
};

const sayLimit = 20000;
async function sound(service, address, headers, body, read, options) {
  const { request = fetch, signal } = options;
  const stop = AbortSignal.any([signal, AbortSignal.timeout(sayLimit)]);
  let response, result;
  try {
    response = await request(address, {
      method: "POST",
      redirect: "error",
      signal: stop,
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) result = read(await bytes(response));
  } catch {
    if (signal.aborted) throw signal.reason;
    throw new ServiceError(silent, service);
  }
  signal.throwIfAborted();
  const { status } = response;
  if ([400, 404, 422].includes(status))
    throw new ServiceError(otherVoice, service);
  if (!response.ok) throw new ServiceError(refusals[status] || silent, service);
  // A file that isn't sound would end as “check your speakers”.
  if (result?.toString("latin1", 0, 4) !== "RIFF")
    throw new ServiceError(silent, service);
  return result;
}
function sarvam(text, { key, model, voice, language, ...options }) {
  const code = languageOf(text, language);
  if (!sarvamCodes.has(code)) throw new ServiceError(otherLanguage, "sarvam");
  return sound(
    "sarvam",
    "https://api.sarvam.ai/text-to-speech",
    { "api-subscription-key": key },
    {
      text,
      language_code: (code === "or" ? "od" : code) + "-IN",
      model: model.slice("sarvam:".length),
      speaker: voice,
      output_audio_codec: "wav",
    },
    (data) => Buffer.from(JSON.parse(data).audios[0], "base64"),
    options,
  );
}
function bakbak(text, { key, model, voice, native, language, ...options }) {
  const kind = model.slice("bakbak:".length);
  const code = languageOf(text, language);
  if (!bakbakCodes[kind]?.has(code))
    throw new ServiceError(otherLanguage, "bakbak");
  return sound(
    "bakbak",
    "https://hub.getraya.app/v1/text-to-speech",
    { "X-API-Key": key },
    {
      text,
      voice_id: voice,
      model: kind,
      // A Hindi voice reads an English word as part of its own language.
      language:
        code !== "en" ? code : native || (kind === "m1" ? "en" : "en-in"),
      output_format: {
        container: "wav",
        encoding: "pcm_s16le",
        sample_rate: 24000,
      },
    },
    (data) => data,
    options,
  );
}
// Turns one piece into a sound file, once, at the service in `model`.
async function say(text, options) {
  const service = voiceService(options.model);
  if (!options.key) throw new ServiceError(badKey, service);
  if (service === "sarvam") return sarvam(text, options);
  if (service === "bakbak") return bakbak(text, options);
  return sayAway(text, options).catch((error) => {
    throw options.ai === "openrouter" ? error : asService(error);
  });
}

// ——— Models and voices ———
const own = (service) =>
  voiceServices.find((s) => s.id === service)?.speaks ?? [];
async function bakbakVoices(key, request) {
  let response, list;
  try {
    response = await request("https://hub.getraya.app/v1/voices", {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      headers: { "X-API-Key": key },
    });
    if (response.ok) list = JSON.parse(await bytes(response, 4 << 20)).voices;
  } catch {
    throw new ServiceError(silent, "bakbak");
  }
  if (!response.ok)
    throw new ServiceError(refusals[response.status] || silent, "bakbak");
  if (!Array.isArray(list)) throw new ServiceError(silent, "bakbak");
  return list.filter(
    (v) => voiceName(v?.id) && voiceName(v.name) && typeof v.model === "string",
  );
}
// The models of one service with their voices. Only Bakbak's need a key.
async function modelsOf(service, key, request = fetch) {
  if (service === "openrouter") return voiceModels(request);
  if (service === "sarvam")
    return own(service).map(({ id, name }) => ({
      id,
      name,
      voices: id.endsWith("v3") ? short : long,
    }));
  if (service !== "bakbak") return [];
  if (!key) throw new ServiceError(badKey, service);
  const voices = await bakbakVoices(key, request);
  return own(service).map(({ id, name }) => {
    const mine = voices.filter((v) => "bakbak:" + v.model === id);
    return {
      id,
      name,
      voices: mine.map((v) => v.id),
      labels: Object.fromEntries(mine.map((v) => [v.id, v.name])),
      natives: Object.fromEntries(
        mine.map((v) => [
          v.id,
          /^[a-z]{2}(-[a-z]{2})?$/.test(v.language) ? v.language : "",
        ]),
      ),
    };
  });
}
// A voice to start with, in the language of the person if there is one.
function startVoice({ id, voices, natives }, language) {
  const code = String(language || "").split("-")[0];
  if (id.startsWith("sarvam:")) {
    if (voices === short) return "shubh";
    const other = voices.find((v) => v.split("_")[1] === code);
    // The first one mixes Hindi and English, and is Sarvam's own choice.
    return code === "en"
      ? "simran_en_customer"
      : code !== "hi" && other
        ? other
        : "shubh_enhi_ads";
  }
  if (!natives) return firstVoice(voices, language);
  const speaks = (wanted) =>
    voices.find((v) => natives[v].split("-")[0] === wanted);
  return speaks(code) || speaks("hi") || speaks("en") || voices[0] || "";
}

// Asks the service whether it knows a key, without using any credit. A key
// that is plainly another company's never leaves the computer.
async function checkVoiceKey(service, key, request = fetch) {
  const refused = () =>
    new ServiceError(
      "{service} didn’t accept this key. Copy the whole key and try again.",
      service,
    );
  const known = recognize(key).service;
  if (
    !/^[\x21-\x7e]{8,512}$/.test(key) ||
    (known && known !== nameOf(service)) ||
    (service === "openrouter" && !known)
  )
    throw refused();
  const [address, headers, body] = {
    deepgram: [
      "https://api.deepgram.com/v1/auth/token",
      { Authorization: "Token " + key },
    ],
    // It has no address for this. Without a text there is nothing to charge.
    sarvam: [
      "https://api.sarvam.ai/text-to-speech",
      { "api-subscription-key": key, "Content-Type": "application/json" },
      '{"text":"","language_code":"hi-IN"}',
    ],
    bakbak: ["https://hub.getraya.app/v1/voices", { "X-API-Key": key }],
    openrouter: [
      "https://openrouter.ai/api/v1/key",
      { Authorization: "Bearer " + key },
    ],
  }[service];
  const response = await request(address, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers,
    ...(body ? { body } : {}),
  }).catch(() => {});
  response?.body?.cancel().catch(() => {});
  const status = response?.status;
  if (status === 401 || status === 403) throw refused();
  const works = status === 200 || (body && [400, 422].includes(status));
  if (!works)
    throw new ServiceError(
      "Couldn’t reach {service}. Check your internet connection, then try again.",
      service,
    );
}
module.exports = {
  hear,
  say,
  modelsOf,
  startVoice,
  checkVoiceKey,
  languageOf,
  novaLanguage,
  ServiceError,
};
