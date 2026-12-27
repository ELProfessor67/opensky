const ChatCompletions = require("./chat-completions");
const { WhisperGateway } = require("./vercel");
const { complete } = require("./complete");
const { routerModels } = require("./providers");
const { transcribeAway } = require("./router-speech");

async function catalog(request = fetch) {
  const response = await request("https://openrouter.ai/api/v1/models", {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw Error("OpenRouter model list unavailable.");
  return routerModels((await response.json()).data);
}

// Short answers matter more than long thinking for one click at a time.
const quick = (model) =>
  ["google/gemini-3.5-flash", "google/gemini-4-neon"].includes(model) ||
  model.startsWith("openai/gpt-6")
    ? { reasoning: { effort: "low" } }
    : {};

class OpenRouter extends ChatCompletions {
  static stream = true;
  static label = "OpenRouter";
  static endpoint = "https://openrouter.ai/api/v1/chat/completions";
  static headers = { "X-Title": "Opensky" };
  static rate = 24000;
  options() {
    return quick(this.model);
  }
  async voiceReady() {
    if (!this.audioEnabled)
      throw Error("Choose an OpenRouter model with audio input in Settings.");
  }
}
// The same service, with speech turned into text on this computer. It works
// with every model that can see the screen, not only those that hear audio.
class OpenRouterText extends WhisperGateway {
  static stream = true;
  static label = OpenRouter.label;
  static endpoint = OpenRouter.endpoint;
  static headers = OpenRouter.headers;
  options() {
    return quick(this.model);
  }
}
// Somebody chose a speech model in Settings. Their voice goes to OpenRouter as
// a clip, and the AI still only gets the words.
class OpenRouterSpeech extends OpenRouterText {
  constructor(...args) {
    super(...args);
    this.speech.useRemoteTranscription(
      (audio, signal) =>
        transcribeAway(audio, {
          key: this.key,
          model: this.speechModel,
          language: this.language,
          request: this.request,
          tr: this.tr,
          signal,
        }),
      this.partial && ((text) => this.partial(text)),
      (text) => complete(text, this.shortcuts, this.language),
    );
  }
  // Nothing has to start on this computer.
  async voiceReady() {}
}
module.exports = { OpenRouter, OpenRouterText, OpenRouterSpeech, catalog };
