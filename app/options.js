const { languageCode } = require("./languages");
const { pointerMode } = require("./input-guard");
const { speechModel } = require("./router-speech");
const { voiceName } = require("./router-voice");
const { voiceServices } = require("./ai");

// Settings apply one at a time, as soon as someone changes them. Each has its
// own check, so a window can't store anything else.
const flag = (value) => typeof value === "boolean";
const ownModel = (kind, value) =>
  voiceServices.some((s) => s[kind]?.some((m) => m.id === value));
const options = {
  voice: flag,
  autoListen: flag,
  localVoice: flag,
  // Empty means that this computer does it.
  routerSpeech: (value) =>
    value === "" || speechModel(value) || ownModel("hears", value),
  // Empty means that replies are only written.
  spokenModel: (value) =>
    value === "" || speechModel(value) || ownModel("speaks", value),
  spokenVoice: voiceName,
  hearComputer: flag,
  // Whether Opensky remembers things between requests.
  remember: flag,
  // Whether a connected phone may watch the screen.
  phoneScreen: flag,
  slow: flag,
  shareControls: flag,
  oneWindow: flag,
  automaticUpdates: flag,
  reviewMode: (value) => ["matters", "all", "never"].includes(value),
  speed: (value) => ["", "priority", "ultrafast"].includes(value),
  pointerMode: (value) => value === pointerMode(value),
  language: (value) =>
    typeof value === "string" && languageCode(value) === value,
  preferences: (value) => typeof value === "string" && value.length <= 3000,
  show: (value) => ["bar", "dock", "both"].includes(value),
  setupStep: (value) =>
    typeof value === "string" && /^[a-z]{1,20}$/.test(value),
};
function setOption(config, name, value) {
  if (!Object.hasOwn(options, name) || !options[name](value))
    throw Error("That setting couldn’t be changed.");
  const next = { ...config, [name]: value };
  // This is their own choice now, so an update leaves it alone.
  if (name === "reviewMode") next.asksLess = true;
  return next;
}
module.exports = { setOption };
