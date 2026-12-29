const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { PassThrough } = require("node:stream");
const { setTimeout: delay } = require("node:timers/promises");

// Claude Code itself is never started here. This stands in for it and speaks
// its protocol.
const started = [];
let account = { subscriptionType: "Claude Max", apiProvider: "firstParty" };
let source = "none";
const realSpawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => {
  const child = Object.assign(new EventEmitter(), {
    file,
    args,
    options,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    sent: [],
    killed: false,
    kill() {
      this.killed = true;
    },
  });
  const events = new EventEmitter();
  child.say = (message) => child.stdout.write(JSON.stringify(message) + "\n");
  child.next = async (type) => {
    for (;;) {
      const at = child.sent.findIndex((m) => m.type === type);
      if (at >= 0) return child.sent.splice(at, 1)[0];
      await once(events, "message");
    }
  };
  let rest = "";
  child.stdin.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line);
      if (message.request?.subtype === "initialize") {
        child.setup = message.request;
        child.say({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: message.request_id,
            response: {
              account: { email: "person@example.com", ...account },
              models: [
                { value: "sonnet", resolvedModel: "claude-sonnet-5-6" },
                { value: "haiku", resolvedModel: "claude-haiku-5-5" },
              ],
            },
          },
        });
        child.say({ type: "system", subtype: "init", apiKeySource: source });
        continue;
      }
      child.sent.push(message);
      events.emit("message");
    }
  });
  started.push(child);
  return child;
};
const realExists = fs.existsSync;
let installed = true;
fs.existsSync = (file) =>
  /^claude(\.exe)?$/.test(path.basename(String(file)))
    ? installed
    : realExists(file);
const { Claude, environment, inspect, login } = require("../app/claude");
test.after(() => {
  childProcess.spawn = realSpawn;
  fs.existsSync = realExists;
});

const picture = "data:image/jpeg;base64,/9j/2wBD";
function setup(options = {}) {
  // The screen looks different each time.
  let pictures = 0;
  const log = { acts: [], done: [], errors: [], cancelled: 0 };
  const client = new Claude(null, {
    model: "claude-sonnet-5-6",
    preferences: "Reply in Hindi.",
    language: "en",
    status() {},
    arm() {},
    prepare() {},
    cancel: () => log.cancelled++,
    frame: async () => picture + "ABCD".repeat(++pictures),
    act: async (steps) => {
      log.acts.push(steps);
      return "Executed";
    },
    done: (message) => log.done.push(message),
    error: (message) => log.errors.push(message),
    ...options,
  });
  client.ready?.catch(() => {});
  return { client, log, child: started.at(-1) };
}
const call = (child, id, name, args) =>
  child.say({
    type: "control_request",
    request_id: id,
    request: {
      subtype: "mcp_message",
      server_name: "opensky",
      message: {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name, arguments: args },
      },
    },
  });
const answer = (child, text) => {
  child.say({
    type: "assistant",
    message: { content: [{ type: "text", text }] },
  });
  child.say({ type: "result", subtype: "success", is_error: false });
};
const until = async (ready) => {
  for (let i = 0; i < 200 && !ready(); i++) await delay(5);
  assert.ok(ready());
};

test("Claude looks, acts through Opensky’s own tool and answers", async () => {
  const { client, log, child } = setup();
  client.ask("Scroll down");
  const { message } = await child.next("user");
  assert.deepEqual(message.content[0], {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: "/9j/2wBDABCD" },
  });
  assert.match(message.content.at(-1).text, /Scroll down/);
  call(child, "a", "desktop", {
    steps: [{ action: "scroll", x: 500, y: 500, dy: 5, effect: "none" }],
  });
  const reply = await child.next("control_response");
  assert.equal(log.acts.length, 1);
  assert.equal(reply.response.request_id, "a");
  const { id, result } = reply.response.response.mcp_response;
  assert.equal(id, 7);
  assert.equal(result.isError, false);
  assert.ok(result.content.some((part) => part.type === "image"));
  answer(child, "Scrolled down.");
  await until(() => log.done.length);
  assert.deepEqual(log.done, ["Scrolled down."]);
  assert.deepEqual(log.errors, []);
  client.close();
  assert.equal(child.killed, true);
});

test("Claude Code gets no tools, settings or commands of its own", () => {
  const { client, child } = setup();
  assert.ok(path.isAbsolute(child.file));
  for (const flag of [
    "--tools=",
    "--setting-sources=",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-prompts=none",
    "--allowedTools=mcp__opensky__desktop",
    "--model=claude-sonnet-5-6",
  ])
    assert.ok(child.args.includes(flag), flag);
  // Other programs can read a command line, so what they told Opensky about
  // themselves goes another way.
  assert.ok(!child.args.join(" ").includes("Hindi"));
  assert.match(child.setup.systemPrompt, /Reply in Hindi/);
  client.close();
});

test("its environment holds no key, and nothing of another Claude Code", () => {
  const env = environment({
    PATH: "/bin",
    ANTHROPIC_API_KEY: "sk-ant-sample",
    ANTHROPIC_BASE_URL: "https://example.com",
    CLAUDECODE: "1",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_OAUTH_TOKEN: "sample",
    CLAUDE_CONFIG_DIR: "/home/me/claude",
    OPENROUTER_API_KEY: "sk-or-sample",
    DEEPGRAM_API_KEY: "sample",
    SARVAM_API_KEY: "sample",
    BAKBAK_API_KEY: "sample",
  });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.CLAUDE_CONFIG_DIR, "/home/me/claude");
  const left = Object.keys(env).filter((name) =>
    /ANTHROPIC|CLAUDE|_API_KEY|TOKEN/.test(name),
  );
  assert.deepEqual(left.sort(), [
    "CLAUDE_CODE_MAX_RETRIES",
    "CLAUDE_CONFIG_DIR",
  ]);
});

test("without a plan nothing is asked, so no account is billed", async (t) => {
  t.after(() => {
    account = { subscriptionType: "Claude Max", apiProvider: "firstParty" };
    source = "none";
  });
  for (const other of [
    {},
    { subscriptionType: "Claude Max", apiProvider: "bedrock" },
  ]) {
    account = other;
    const { client, log, child } = setup();
    await assert.rejects(client.ask("Hello"));
    await until(() => log.errors.length);
    assert.deepEqual(log.errors, ["Sign in to Claude in Opensky Settings."]);
    assert.ok(!child.sent.some((m) => m.type === "user"));
    client.close();
  }
  account = { subscriptionType: "Claude Max" };
  source = "ANTHROPIC_API_KEY";
  const { log, child } = setup();
  await until(() => log.errors.length);
  assert.deepEqual(log.errors, ["Sign in to Claude in Opensky Settings."]);
  assert.equal(child.killed, true);
});

test("a model outside the plan is refused before anything is sent", async () => {
  const { client, log, child } = setup({ model: "claude-opus-5-6" });
  await assert.rejects(client.ask("Hello"));
  await until(() => log.errors.length);
  assert.match(log.errors[0], /plan doesn’t offer this model/);
  assert.ok(!child.sent.some((m) => m.type === "user"));
  client.close();
});

test("a problem is told in Opensky’s words, never the service’s", async () => {
  for (const [error, words] of [
    ["rate_limit", "Claude usage limit reached."],
    ["authentication_failed", "Sign in to Claude in Opensky Settings."],
    ["model_not_found", /plan doesn’t offer this model/],
    ["server_error", /couldn’t finish this request/],
  ]) {
    const { client, log, child } = setup();
    client.ask("Hello");
    await child.next("user");
    child.say({
      type: "assistant",
      error,
      message: { content: [{ type: "text", text: "person@example.com" }] },
    });
    child.say({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "person@example.com",
    });
    await until(() => log.errors.length);
    assert.match(log.errors[0], new RegExp(words.source ?? words));
    assert.ok(!JSON.stringify(log).includes("person@"));
    client.close();
  }
});

test("Stop ends the turn, and a late call of it runs nothing", async () => {
  const { client, log, child } = setup();
  client.ask("Click it");
  await child.next("user");
  client.interrupt();
  const stop = await child.next("control_request");
  assert.equal(stop.request.subtype, "interrupt");
  call(child, "late", "desktop", {
    steps: [{ action: "click", x: 1, y: 1, effect: "none" }],
  });
  const { response } = await child.next("control_response");
  assert.equal(response.response.mcp_response.result.isError, true);
  assert.deepEqual(log.acts, []);
  // The next request waits until Claude Code has let go of this one.
  client.ask("And now?");
  await delay(30);
  assert.ok(!child.sent.some((m) => m.type === "user"));
  child.say({ type: "result", subtype: "error_during_execution" });
  await child.next("user");
  answer(child, "Hi.");
  await until(() => log.done.length);
  assert.deepEqual(log.done, ["Hi."]);
  client.close();
});

test("only Opensky’s tools can be called", async () => {
  const { client, log, child } = setup();
  client.ask("Hello");
  await child.next("user");
  call(child, "x", "Bash", { command: "echo" });
  await until(() => log.errors.length);
  assert.deepEqual(log.acts, []);
  client.close();
  const other = setup();
  await delay(5);
  other.child.say({
    type: "control_request",
    request_id: "p",
    request: { subtype: "can_use_tool", tool_name: "Bash" },
  });
  const { response } = await other.child.next("control_response");
  assert.equal(response.subtype, "error");
  other.client.close();
});

test("Claude hears this computer only when Opensky offers that", async () => {
  const heard = [];
  const { client, log, child } = setup({
    hear: async (seconds) => {
      heard.push(seconds);
      return "They said hello.";
    },
  });
  assert.ok(
    child.args.includes(
      "--allowedTools=mcp__opensky__desktop,mcp__opensky__hear_computer",
    ),
  );
  client.ask("What do they say?");
  await child.next("user");
  call(child, "h", "hear_computer", { seconds: 5 });
  const { response } = await child.next("control_response");
  assert.match(
    response.response.mcp_response.result.content[0].text,
    /They said hello/,
  );
  assert.deepEqual(heard, [5]);
  answer(child, "Hello.");
  await until(() => log.done.length);
  client.close();
});

test("Claude saves a note while it works on a request", async () => {
  const saved = [];
  const { client, log, child } = setup({
    saveNote: (args) => (saved.push(args), "Saved."),
  });
  assert.ok(
    child.args.includes(
      "--allowedTools=mcp__opensky__desktop,mcp__opensky__remember",
    ),
  );
  client.ask("My name is Ali");
  await child.next("user");
  const note = { note: "Their name is Ali", replaces: 0 };
  call(child, "r", "remember", note);
  const { response } = await child.next("control_response");
  assert.match(response.response.mcp_response.result.content[0].text, /Saved/);
  assert.deepEqual(saved, [note]);
  // Nothing changed on the screen, so there's no new picture to wait for.
  assert.equal(response.response.mcp_response.result.content.length, 1);
  answer(child, "Hello Ali.");
  await until(() => log.done.length);
  assert.deepEqual(log.acts, []);
  client.close();
});

test("the voice goes to the chosen service, and Claude gets the words", async () => {
  const clips = [];
  const { client, child } = setup({
    partial() {},
    working: () => false,
    hearAway: async (audio) => {
      clips.push(audio);
      return "What is on my screen";
    },
  });
  assert.equal(await client.voiceReady(), undefined);
  assert.equal(client.rate, 16000);
  const input = (n, loud) => {
    const frame = Buffer.alloc(client.rate / 25, loud ? 20 : 0);
    for (let i = 0; i < n; i++) client.audio(frame);
  };
  input(20, true);
  input(120, false);
  const { message } = await child.next("user");
  assert.equal(clips.length, 1);
  assert.match(clips[0], /^data:audio\/wav;base64,/);
  assert.match(message.content.at(-1).text, /What is on my screen/);
  assert.ok(!message.content.some((part) => part.type === "audio"));
  client.close();
});

test("asking about the sign-in tells nothing about the person", async (t) => {
  t.after(() => {
    installed = true;
    account = { subscriptionType: "Claude Max", apiProvider: "firstParty" };
  });
  assert.deepEqual(await inspect(), {
    installed: true,
    signedIn: true,
    models: ["claude-sonnet-5-6", "claude-haiku-5-5"],
  });
  assert.equal(started.at(-1).killed, true);
  account = {};
  assert.equal((await inspect()).signedIn, false);
  installed = false;
  assert.deepEqual(await inspect(), {
    installed: false,
    signedIn: false,
    models: [],
  });
});

test("signing in is Claude Code’s own, and can be given up", async () => {
  const first = login(new AbortController().signal);
  const child = started.at(-1);
  assert.deepEqual(child.args, ["auth", "login", "--claudeai"]);
  child.emit("exit", 0);
  await first;
  const stop = new AbortController();
  const second = login(stop.signal);
  stop.abort();
  assert.equal(started.at(-1).killed, true);
  started.at(-1).emit("exit", null);
  await assert.rejects(second, /Sign-in was cancelled/);
});
