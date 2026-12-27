// Claude with the plan somebody already has. It runs the Claude Code that they
// installed and signed in to, unchanged. Opensky never sees the sign-in, and
// gives the AI its own desktop tool instead of the ones Claude Code brings.
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { existsSync } = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { delimiter, isAbsolute, join } = require("node:path");
const { createInterface } = require("node:readline");
const { Subscription } = require("./codex");
const { hearTool } = require("./hear-tool");
const { takeProviderEnvironment } = require("./providers");
const { proxyVariables } = require("./proxy");
const { quickInstructions } = require("./realtime");
const { desktopTool } = require("./zoom");

const missing = "Install Claude Code first, then connect Claude in Settings.";
const signedOut = "Sign in to Claude in Opensky Settings.";
const wrongModel =
  "Your Claude plan doesn’t offer this model. Choose another one in Settings.";
const stopped = "Claude Code stopped. Try again.";
const server = "opensky";

function command() {
  const win = process.platform === "win32";
  const home = homedir();
  const npm = join(process.env.APPDATA || home, "npm");
  const inPackage = join("node_modules", "@anthropic-ai", "claude-code", "bin");
  const folders = [
    join(home, ".local", "bin"),
    ...(win
      ? [join(npm, inPackage), npm]
      : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ...(process.env.PATH || "").split(delimiter),
  ];
  for (const dir of folders) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, win ? "claude.exe" : "claude");
    if (existsSync(file)) return file;
  }
  throw Error(missing);
}

// With a key in its environment, Claude Code bills that key and not the plan.
// What another Claude Code left there would change how this one works.
function environment(source = process.env) {
  const env = { ...source };
  takeProviderEnvironment(env);
  for (const name of Object.keys(env))
    if (
      /^(?:ANTHROPIC_|CLAUDE)/i.test(name) &&
      !/^CLAUDE_(?:CONFIG_DIR|CODE_GIT_BASH_PATH)$/i.test(name)
    )
      delete env[name];
  return Object.assign(env, proxyVariables(env), {
    API_TIMEOUT_MS: "90000",
    CLAUDE_CODE_MAX_RETRIES: "2",
    // Somebody may take a while to answer a question about a step.
    MCP_TOOL_TIMEOUT: "600000",
  });
}

// No files, no commands, no settings, servers or skills of the person. Only the
// one server that Opensky answers itself. Nothing is kept afterwards.
const flags = [
  "--print",
  "--input-format=stream-json",
  "--output-format=stream-json",
  "--verbose",
  "--include-partial-messages",
  "--tools=",
  "--strict-mcp-config",
  "--mcp-config=" +
    JSON.stringify({ mcpServers: { [server]: { type: "sdk", name: server } } }),
  "--setting-sources=",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--permission-prompts=none",
  "--effort=low",
];

// Never show what the service or the program wrote. It can name an account.
function reasonFor({ kind, offline }) {
  if (kind === "rate_limit") return "Claude usage limit reached.";
  if (["authentication_failed", "oauth_org_not_allowed"].includes(kind))
    return signedOut;
  if (kind === "model_not_found") return wrongModel;
  if (offline) return "Could not reach Claude. Check your network.";
  return "Claude couldn’t finish this request. Try again.";
}

// Speaks the same language as the Codex transport, so both plans share one
// tested loop for looking, checking and acting.
class Server {
  constructor({ model, instructions = "", tools = [] } = {}) {
    this.instructions = instructions;
    this.tools = tools;
    this.pending = new Map();
    this.calls = new Map();
    const args = [...flags];
    if (model) args.push("--model=" + model);
    if (tools.length)
      args.push(
        "--allowedTools=" +
          tools.map(({ name }) => `mcp__${server}__${name}`).join(","),
      );
    this.child = spawn(command(), args, {
      env: environment(),
      cwd: tmpdir(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const gone = () => this.close(stopped);
    this.child.once("error", gone);
    this.child.once("exit", gone);
    this.child.stdin.on("error", gone);
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      if (this.closed) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && typeof message === "object") this.receive(message);
    });
  }
  write(message) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(message) + "\n");
  }
  control(request) {
    if (this.closed) return Promise.reject(Error(stopped));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const done = (error, value) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (error) reject(Error(stopped));
        else resolve(value);
      };
      const timer = setTimeout(() => done(true), 30000);
      this.pending.set(id, done);
      this.write({ type: "control_request", request_id: id, request });
    });
  }
  // Which plan and models this sign-in has. Without a plan, a request could be
  // billed to an account for developers.
  async account() {
    const about = await this.control({
      subtype: "initialize",
      hooks: null,
      sdkMcpServers: [server],
      systemPrompt: this.instructions,
    });
    const { subscriptionType, apiProvider = "firstParty" } =
      about?.account ?? {};
    this.models = (Array.isArray(about?.models) ? about.models : [])
      .map((m) => m?.resolvedModel)
      .filter((id) => typeof id === "string");
    return !!subscriptionType && apiProvider === "firstParty";
  }
  async request(method, params) {
    if (method === "turn/interrupt") {
      if (this.turn?.id === params.turnId)
        await this.control({ subtype: "interrupt" });
      return;
    }
    // The end of a request that was stopped must not end this one.
    if (this.turn) {
      const { promise, resolve } = Promise.withResolvers();
      const late = setTimeout(resolve, 5000);
      await Promise.race([this.turn.ended, promise]);
      clearTimeout(late);
    }
    if (this.closed || this.turn) throw Error(stopped);
    const { promise: ended, resolve: end } = Promise.withResolvers();
    this.turn = { id: randomUUID(), ended, end };
    this.write({
      type: "user",
      session_id: "",
      parent_tool_use_id: null,
      message: { role: "user", content: params.input.map(content) },
    });
    return { turn: { id: this.turn.id } };
  }
  // The answer to a call of a tool.
  send({ id, result }) {
    const call = this.calls.get(id);
    this.calls.delete(id);
    if (call === undefined) return;
    this.answer(id, call, {
      content: result.contentItems.length
        ? result.contentItems.map(toolContent)
        : [{ type: "text", text: "Cancelled. Nothing ran." }],
      isError: !result.success,
    });
  }
  answer(id, call, result) {
    this.write({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: id,
        response: { mcp_response: { jsonrpc: "2.0", id: call, result } },
      },
    });
  }
  emit(method, params = {}, id) {
    if (this.turn)
      this.onEvent?.({
        id,
        method,
        params: { threadId: server, turnId: this.turn.id, ...params },
      });
  }
  receive(message) {
    const { type, subtype, request_id: id } = message;
    if (type === "control_response") {
      const { response = {} } = message;
      this.pending.get(response.request_id)?.(
        response.subtype !== "success",
        response.response,
      );
    } else if (type === "control_request") this.asked(id, message.request);
    else if (type === "control_cancel_request") this.calls.delete(id);
    else if (type === "system" && subtype === "init") {
      // Whoever runs this computer may have set a key that nothing above sees.
      if (message.apiKeySource && message.apiKeySource !== "none")
        this.close(signedOut);
    } else if (type === "system" && subtype === "api_retry") {
      if (this.turn) this.turn.offline = message.error_status == null;
    } else if (type === "stream_event") {
      const { event } = message;
      if (event?.type === "message_start" && this.turn)
        this.turn.offline = false;
      if (event?.delta?.type === "text_delta")
        this.emit("item/agentMessage/delta", { delta: event.delta.text });
    } else if (type === "assistant") {
      if (message.error && this.turn) this.turn.kind = message.error;
      const text = (message.message?.content ?? [])
        .filter((part) => part?.type === "text")
        .map((part) => part.text)
        .join("");
      if (text && !message.error)
        this.emit("item/completed", { item: { type: "agentMessage", text } });
    } else if (type === "result") {
      const { turn } = this;
      if (!turn) return;
      const failed = message.is_error || subtype !== "success";
      this.emit("turn/completed", {
        turn: failed
          ? { status: "failed", error: { message: reasonFor(turn) } }
          : { status: "completed" },
      });
      this.turn = undefined;
      turn.end();
    }
  }
  // Claude Code asks what Opensky's server offers, and calls it.
  asked(id, request) {
    const { id: call, method, params } = request?.message ?? {};
    if (request?.subtype !== "mcp_message" || request.server_name !== server)
      return this.write({
        type: "control_response",
        response: { subtype: "error", request_id: id, error: "Unsupported" },
      });
    if (method === "initialize")
      return this.answer(id, call, {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: server, version: "1" },
      });
    if (method === "tools/list")
      return this.answer(id, call, {
        tools: this.tools.map(({ name, description, parameters }) => ({
          name,
          description,
          inputSchema: parameters,
        })),
      });
    if (method !== "tools/call") return this.answer(id, call ?? 0, {});
    this.calls.set(id, call);
    if (!this.turn)
      return this.send({ id, result: { success: false, contentItems: [] } });
    this.emit(
      "item/tool/call",
      { tool: params?.name, arguments: params?.arguments },
      id,
    );
  }
  close(message) {
    if (this.closed) return;
    this.closed = true;
    for (const done of this.pending.values()) done(true);
    this.turn?.end();
    this.child.stdin.end();
    this.child.kill();
    if (message) this.onError?.(message);
  }
}
const inline =
  /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
function picture(url) {
  const [, type, data] = inline.exec(url) ?? [];
  if (!data) throw Error("Missing screen image.");
  return { type, data };
}
function content(part) {
  if (part.type !== "image") return { type: "text", text: part.text };
  const { type, data } = picture(part.url);
  return { type: "image", source: { type: "base64", media_type: type, data } };
}
function toolContent(part) {
  if (part.type !== "inputImage") return { type: "text", text: part.text };
  const { type, data } = picture(part.imageUrl);
  return { type: "image", mimeType: type, data };
}

class Claude extends Subscription {
  static Transport = Server;
  static connecting = "Connecting to Claude…";
  static cut = "Claude ended the turn during an action.";
  constructor(key, callbacks, Transport) {
    // It never hears the voice itself, only the words.
    const mine = { ...callbacks, localVoice: true };
    mine.instructions =
      quickInstructions +
      " Only use the tools you are given.\n" +
      (callbacks.preferences || "");
    mine.tools = [desktopTool(mine), ...(mine.hear ? [hearTool] : [])];
    super(key, mine, Transport);
  }
  async start() {
    if (!(await this.server.account())) throw Error(signedOut);
    if (!this.server.models.includes(this.model)) throw Error(wrongModel);
    this.selected?.(this.model);
    this.threadId = server;
  }
}

// Whether Claude Code is here, and what its sign-in offers. Asks nothing of the
// AI, so it uses none of the plan.
async function inspect(Transport = Server) {
  let transport;
  try {
    transport = new Transport();
  } catch {
    return { installed: false, signedIn: false, models: [] };
  }
  try {
    const signedIn = await transport.account();
    return { installed: true, signedIn, models: transport.models };
  } finally {
    transport.close();
  }
}

// Claude Code opens its own sign-in page in the browser and keeps the result.
function login(signal) {
  const child = spawn(command(), ["auth", "login", "--claudeai"], {
    env: environment(),
    cwd: tmpdir(),
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const { promise, resolve, reject } = Promise.withResolvers();
  const end = () => child.kill();
  signal.addEventListener("abort", end, { once: true });
  child.once("error", () => reject(Error(stopped)));
  child.once("exit", (code) =>
    code === 0
      ? resolve()
      : reject(
          Error(
            signal.reason?.name === "TimeoutError"
              ? "Sign-in timed out. Try again."
              : "Sign-in was cancelled.",
          ),
        ),
  );
  return promise.finally(() => signal.removeEventListener("abort", end));
}
module.exports = {
  Claude,
  Server,
  command,
  environment,
  inspect,
  login,
  missing,
  signedOut,
  wrongModel,
};
