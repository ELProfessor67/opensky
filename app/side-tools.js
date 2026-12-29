const { hearTool, secondsOf, heardEnough, mostHears } = require("./hear-tool");
const { rememberTool, savedEnough, mostSaves } = require("./memory");

// What an AI can call besides the desktop. None of these can click or type,
// and an AI only gets the ones that Opensky offers it.
const isNote = (name) => name === rememberTool.name;
const sideTools = (client) => [
  ...(client.hear ? [hearTool] : []),
  ...(client.saveNote ? [rememberTool] : []),
];
// Runs one call. `used` counts them for one request. Without a result, the
// person was asked something instead, and their answer starts over.
async function runSideTool(client, name, args, used, signal) {
  used[name] = (used[name] ?? 0) + 1;
  if (isNote(name))
    return used[name] > mostSaves ? savedEnough : client.saveNote(args);
  return used[name] > mostHears
    ? heardEnough
    : client.hear(secondsOf(args), signal);
}
module.exports = { isNote, sideTools, runSideTool };
