const { cleanTranscript } = require("./commands");
const { languageCode, strayScript } = require("./languages");
const { timeoutError, madeUp } = require("./local-services");

const base = "https://openrouter.ai/api/v1/audio/transcriptions";
// One request can hold 2 minutes of speech. Waiting longer than this for the
// words helps nobody, and a late answer must not start anything.
const limit = 30000;
const maxListBytes = 4 << 20;
const failed = "OpenRouter couldn’t turn speech into text.";

const speechModel = (id) =>
  typeof id === "string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(id) &&
  id.length <= 160;
const label = (value) =>
  typeof value === "string" && /^[^\p{Cc}]{1,80}$/u.test(value) ? value : "";

// The public list. It takes no key and says nothing about the person.
async function speechModels(request = fetch) {
  const response = await request(base + "/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenRouter model list unavailable.");
  const text = await response.text();
  if (text.length > maxListBytes)
    throw Error("OpenRouter model list unavailable.");
  const { data } = JSON.parse(text);
  if (!Array.isArray(data)) throw Error("OpenRouter model list unavailable.");
  return data
    .filter((m) => speechModel(m?.id))
    .map((m) => {
      const hosts = new Set(
        (Array.isArray(m.endpoints) ? m.endpoints : []).map((e) =>
          label(e?.provider_name),
        ),
      );
      return {
        id: m.id,
        name: label(m.name).replace(/^[^:]+: /, "") || m.id,
        // Only a single known host can be named as the one who hears it.
        company: hosts.size === 1 ? [...hosts][0] : "",
      };
    });
}

// Sends one finished clip, once. It never falls back to another service.
async function transcribeAway(
  wav,
  { key, model, language, request, signal, tr },
) {
  // OpenRouter wants two letters. Without them, the model finds the language.
  const spoken = languageCode(language).split("-")[0];
  const stop = AbortSignal.any([signal, AbortSignal.timeout(limit)]);
  const problem = (error) => {
    if (signal.aborted) return signal.reason;
    return timeoutError(
      error,
      signal,
      limit,
      "OpenRouter took more than {seconds} seconds to turn speech into text.",
      tr,
    );
  };
  let response, data;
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
        input_audio: { data: wav.split(",")[1], format: "wav" },
        ...(/^[a-z]{2}$/.test(spoken) ? { language: spoken } : {}),
      }),
    });
    if (response.ok) data = await response.json();
  } catch (error) {
    const cause = problem(stop.aborted ? stop.reason : error);
    // Never show what a service or the network layer wrote.
    if (signal.aborted || cause.cause?.name === "TimeoutError") throw cause;
    throw Error(failed);
  }
  if (stop.aborted) throw problem(stop.reason);
  if (!response.ok)
    throw Error(
      {
        401: "Check your OpenRouter API key.",
        402: "OpenRouter needs more credits.",
        429: "OpenRouter rate limit reached. Try again shortly.",
      }[response.status] || failed,
    );
  if (typeof data?.text !== "string") throw Error(failed);
  const text = cleanTranscript(data.text.replace(/\s+/g, " "), language);
  return madeUp.test(text) || strayScript(text, language) ? "" : text;
}
module.exports = { speechModel, speechModels, transcribeAway };
