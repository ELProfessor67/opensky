const { speechModel } = require("./router-speech");
const { wave } = require("./speech");
const { languageCode } = require("./languages");

const base = "https://openrouter.ai/api/v1/audio/speech";
// A sentence that comes later than this no longer fits what is on the screen.
const limit = 20000;
const maxListBytes = 4 << 20;
const maxSoundBytes = 24 << 20;
// Nobody listens to a page of text, and each letter costs money. All of it
// stays in the bar.
const longest = 1200;
// Short enough for the first words to come soon.
const pieceLength = 300;
// The first one is shorter still, so that the voice starts soon. It lasts long
// enough to fetch the next.
const openingLength = 60;
const failed = "OpenRouter isn’t answering.";
const suggested = "elevenlabs/eleven-flash-v2.5";

// Without a hint, ElevenLabs guesses the language of each piece on its own, and
// a short one can come out in another language. These are the languages that all
// of its models with a choice share. It refuses codes that a model doesn't know.
const elevenLabs = new Set(
  `ar bg cs da de el en es fi fil fr hi hr hu id it ja ko ms nl no pl pt ro ru
   sk sv ta tr uk vi zh`.split(/\s+/),
);
function languageHint(model, language) {
  if (!/^elevenlabs\/eleven-(?:v\d|(?:flash|turbo)-v2\.5)/.test(model))
    return {};
  const base = languageCode(language).split("-")[0];
  const code = base === "nb" ? "no" : base;
  return elevenLabs.has(code)
    ? { provider: { options: { elevenlabs: { language_code: code } } } }
    : {};
}

const voiceName = (value) =>
  typeof value === "string" && /^[^\p{Cc}]{1,160}$/u.test(value);
const label = (value) =>
  typeof value === "string" && /^[^\p{Cc}]{1,80}$/u.test(value) ? value : "";

// A file says how fast to play it. Raw sound doesn't, so it's only used where
// OpenRouter documents the speed.
function soundFormat(id, formats) {
  if (!Array.isArray(formats)) return;
  if (formats.includes("mp3")) return "mp3";
  if (formats.includes("wav")) return "wav";
  if (formats.includes("pcm") && id.startsWith("heygen/")) return "pcm";
}
// Hardly any model lists its languages, but most descriptions count them.
function languagesOf(output, description) {
  const listed = Array.isArray(output.languages) ? output.languages.length : 0;
  if (listed > 1) return { count: listed, languages: String(listed) };
  const text = typeof description === "string" ? description : "";
  const number = /\b(\d{1,3})\+? languages\b/.exec(text);
  if (number)
    return { count: Number(number[1]), languages: number[0].split(" ")[0] };
  if (/multilingual/i.test(text)) return { count: 2, languages: "many" };
  if (
    (listed && output.languages[0] === "en") ||
    /\bEnglish(?:-only)?,? (?:[\w-]+ )?(?:text-to-speech|speech)/.test(text)
  )
    return { count: 1, languages: "en" };
  return { count: 0, languages: "" };
}
// The public lists. They take no key and say nothing about the person.
async function voiceModels(request = fetch) {
  const read = async (address) => {
    const response = await request(address, {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    const text = response.ok ? await response.text() : "";
    if (!text || text.length > maxListBytes)
      throw Error("OpenRouter model list unavailable.");
    const { data } = JSON.parse(text);
    if (!Array.isArray(data)) throw Error("OpenRouter model list unavailable.");
    return data;
  };
  const models = await read(base + "/models");
  const found = [];
  for (const m of models) {
    const output = m?.output_modalities?.find?.((o) => o?.type === "speech");
    if (!speechModel(m?.id) || !output) continue;
    const can = output.supported_parameters || {};
    const format = soundFormat(m.id, can.response_format?.values);
    if (!format) continue;
    const hosts = new Set(
      (Array.isArray(m.endpoints) ? m.endpoints : []).map((e) =>
        label(e?.provider_name),
      ),
    );
    const { count, languages } = languagesOf(output, m.description);
    found.push({
      id: m.id,
      name: label(m.name).replace(/^[^:]+: /, "") || m.id,
      // Only a single known host can be named as the one who gets the words.
      company: hosts.size === 1 ? [...hosts][0] : "",
      voices: (Array.isArray(can.voice?.values) ? can.voice.values : []).filter(
        voiceName,
      ),
      format,
      count,
      languages,
      suggested: m.id === suggested,
    });
  }
  // English on its own goes last, below the ones that don't say.
  const rank = (m) => (m.suggested ? 1000 : m.count === 1 ? -1 : m.count);
  return found.sort((a, b) => rank(b) - rank(a));
}
// Some names start or end with a language. The first in the list could be a
// Czech one, so prefer the person's language and then English.
function firstVoice(voices, language) {
  const speaks = (code) => {
    const fits = voices.filter((v) =>
      new RegExp(`^${code}[-_]|[-_]${code}$`, "i").test(v.split(":")[0]),
    );
    // One company has a sad and an angry version of the same person.
    return fits.find((v) => /neutral/i.test(v)) || fits[0];
  };
  const code = String(language || "").split("-")[0];
  return (
    (/^[a-z]{2}$/.test(code) && speaks(code)) || speaks("en") || voices[0] || ""
  );
}

// What is worth hearing: no formatting marks, and only the site of an address.
function spokenText(text) {
  const plain = text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^[^\S\n]*(?:#{1,6}|[-*•])[^\S\n]+/gm, "")
    .replace(/https?:\/\/(?:www\.)?([^\s/<>"”)\]]+)[^\s<>"”)\]]*/g, "$1")
    .replace(/[^\S\n]+/g, " ")
    .trim();
  const sentences = plain
    .split(/(?<=[.!?…।؟۔])\s+|(?<=[。！？])|\n+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s))
    .flatMap((s) => s.match(/.{1,300}(?:\s|$)|.{1,300}/gsu));
  const pieces = [];
  let length = 0;
  for (const sentence of sentences) {
    length += sentence.length + 1;
    if (length > longest) break;
    const last = pieces.at(-1);
    const full =
      pieces.length === 1 && last.length >= openingLength ? 0 : pieceLength;
    if (last && last.length + sentence.length < full)
      pieces[pieces.length - 1] = last.trim() + " " + sentence.trim();
    else pieces.push(sentence.trim());
  }
  return pieces;
}

// The first piece of an answer that's still being written, once the words after
// it show that it won't change.
function opening(text) {
  const pieces = spokenText(text);
  return pieces.length > 1 ? pieces[0] : "";
}

// Turns one piece into a sound file, once. It never tries another service.
async function sayAway(
  text,
  { key, model, voice, format, language, request = fetch, signal },
) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(limit)]);
  let response, sound;
  try {
    response = await request(base, {
      method: "POST",
      redirect: "error",
      signal: stop,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "X-Title": "Opensky",
      },
      body: JSON.stringify({
        model,
        input: text,
        response_format: format,
        ...(voice ? { voice } : {}),
        ...languageHint(model, language),
      }),
    });
    if (response.ok) {
      const parts = [];
      let size = 0;
      for await (const part of response.body) {
        size += part.length;
        if (size > maxSoundBytes) throw Error(failed);
        parts.push(part);
      }
      sound = Buffer.concat(parts);
    }
  } catch {
    if (signal.aborted) throw signal.reason;
    // Never show what a service or the network layer wrote.
    throw Error(failed);
  }
  signal.throwIfAborted();
  if (!response.ok)
    throw Error(
      {
        400: "Choose another voice or model.",
        404: "Choose another voice or model.",
        401: "Check your OpenRouter API key.",
        402: "OpenRouter needs more credits.",
        429: "OpenRouter rate limit reached. Try again shortly.",
      }[response.status] || failed,
    );
  const type = response.headers.get("content-type") || "";
  if (!sound.length || !/^audio\//i.test(type)) throw Error(failed);
  return format === "pcm"
    ? Buffer.from(
        wave(sound.subarray(0, sound.length & ~1), 44100).split(",")[1],
        "base64",
      )
    : sound;
}
// Says the pieces in order. While one plays, only the next is on its way, so
// Stop never leaves a whole answer to pay for. Each piece is handed over before
// the one before it ends, so there's no gap. `ready` is an opening that was
// already asked for, and `say` turns one piece into sound.
async function speakAway(text, { play, ready, say = sayAway, ...options }) {
  const pieces = spokenText(text);
  const get = (i) => {
    const sound = i < pieces.length ? say(pieces[i], options) : undefined;
    // Stop can come before anybody waits for this one.
    sound?.catch(() => {});
    return sound;
  };
  let next = ready && ready.text === pieces[0] ? ready.sound : get(0);
  let playing;
  for (let i = 0; i < pieces.length; i++) {
    let sound;
    try {
      sound = await next;
    } catch (error) {
      // What's being said now can still end.
      await playing;
      throw error;
    }
    options.signal.throwIfAborted();
    const before = playing;
    playing = play(sound);
    playing.catch(() => {});
    await before;
    options.signal.throwIfAborted();
    next = get(i + 1);
  }
  await playing;
  options.signal.throwIfAborted();
}
module.exports = {
  voiceModels,
  voiceName,
  firstVoice,
  spokenText,
  opening,
  sayAway,
  speakAway,
};
