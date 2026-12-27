// Settings, one page at a time inside the bar. Changes apply at once. If one
// can't be saved, the control goes back and the page says why.
let page = "";
const followsWindow = () =>
  prefs.screens?.some((s) => s.id === "auto" && s.selected);
const here = () =>
  tr(
    prefs.platform === "darwin"
      ? "this Mac"
      : prefs.platform === "win32"
        ? "this PC"
        : "this computer",
  );
const set = async (name, value) =>
  applyPrefs(await sky.invoke("set", name, value));
// Run something from a page and show its problem there, not over it.
const attempt = (fn) => async (value) => {
  $("settings").querySelector(".problem")?.remove();
  try {
    await fn(value);
  } catch (error) {
    const text = tr(reason(error));
    $("settings").append(h("p.problem", { role: "alert" }, text));
    throw error;
  }
};
const quietly = (fn) => (value) => attempt(fn)(value).catch(() => {});
const languageName = (id) => {
  const entry = prefs.languages.find((l) => l.id === id);
  return entry?.native || entry?.label || tr("Automatic");
};
const askNames = {
  matters: "Moving, sending, buying, deleting",
  all: "Every click and keystroke",
  never: "Never asks",
};
function accessRows() {
  const { input, screen, mic } = prefs.permissions;
  const fix = (action) => () =>
    prefs.platform === "darwin" && action !== "mic"
      ? sky.invoke("openSetup", "access").catch(fail)
      : sky.invoke("permissions", action).then(watchAccess, fail);
  const rows = [];
  const add = (title, detail, state, action) => {
    const off = ["allow", "settings", "help", "restricted"].includes(state);
    rows.push({
      off,
      node: off
        ? h(
            "button.ln",
            { onclick: fix(action), disabled: state === "restricted" },
            h("span.st.no"),
            words(
              title,
              state === "restricted"
                ? tr("Turned off by whoever manages this computer")
                : detail,
            ),
            h(
              "span.r",
              null,
              h(
                "span.btn.sec.sm",
                null,
                tr(state === "help" ? "Help" : "Turn on"),
              ),
            ),
          )
        : row(title, detail, tr("On"), "ok"),
    });
  };
  if (prefs.voice) add(tr("Microphone"), tr("To hear you"), mic, "mic");
  if (prefs.platform === "win32") return rows;
  const action = prefs.platform === "linux" ? "help" : "input";
  add(
    tr("Click and type"),
    tr("Only when you ask for something"),
    input,
    action,
  );
  add(
    tr("See your screen"),
    tr("To find the right button"),
    screen,
    prefs.platform === "linux" ? "help" : "screen",
  );
  return rows;
}
// Access changes in System Settings. Notice when people come back.
async function watchAccess() {
  applyPrefs(await sky.invoke("settings"));
}
window.addEventListener("focus", () => {
  if (page === "access" || page === "main") watchAccess().catch(() => {});
});

function aiLine() {
  if (!prefs.configured) return tr("Not set up yet");
  const name = modelName(prefs.model);
  return tr(serviceName(prefs.provider)) + (name ? ", " + name : "");
}
function aiStatus() {
  const id = prefs.provider;
  if (id === "chatgpt") return tr("Signed in");
  if (["here", "ollama", "studio", "minicpm"].includes(id))
    return tr("On {computer}", { computer: here() });
  const saved = prefs.credentials[id];
  if (id === "custom") return prefs.customBaseUrl;
  return saved?.env
    ? tr("Key from {variable}", { variable: saved.env })
    : tr("Key saved on {computer}", { computer: here() });
}
// OpenRouter’s speech models, once they were loaded.
let speechList;
const speechName = (id) =>
  speechList?.find((m) => m.id === id)?.name || id.split("/").at(-1);
// The models that can say a reply, once they were loaded.
let voiceModelList;
const voiceModelName = (id) =>
  voiceModelList?.find((m) => m.id === id)?.name || id.split("/").at(-1);
// “en-US-Harper:MAI-Voice-2” is a name for programs.
const voiceTitle = (voice) =>
  voice
    .split(":")[0]
    .replaceAll("_", " ")
    .replace(/^./u, (c) => c.toUpperCase());
const speaksIn = ({ id, languages, suggested }) =>
  !languages
    ? id
    : languages === "en"
      ? tr("English only")
      : languages === "many"
        ? tr("Several languages")
        : suggested
          ? tr("{count} languages. Answers quickly.", { count: languages })
          : tr("{count} languages", { count: languages });
// Fills a page with a list from OpenRouter, or offers another try.
function loadModels(name, { find, list, note }, ready) {
  find.hidden = true;
  if (note) note.textContent = "";
  list.replaceChildren(tip(tr("Looking…")));
  sky.invoke(name).then(
    (models) => {
      find.hidden = false;
      ready(models);
    },
    () =>
      list.replaceChildren(
        tip(
          tr("Couldn’t load the models. Check your internet connection."),
          "warn",
        ),
        two(
          btn("sec", tr("Try again"), () =>
            loadModels(name, { find, list, note }, ready),
          ),
        ),
      ),
  );
}
let playing = false;
const endVoice = () => playing && sky.invoke("hearVoice", false);
// Where the sound goes. Only ChatGPT works both ways without a live
// conversation, so only there it's a choice.
function hearing() {
  const computer = { computer: here() };
  if (prefs.provider === "openrouter")
    return section(
      "speech",
      tr("Speech to text"),
      prefs.hears === "router"
        ? tr("{model}. Your voice goes to {service}.", {
            model: speechName(prefs.routerSpeech),
            service: "OpenRouter",
          })
        : prefs.hears === "ai"
          ? tr("{service} hears you directly while you talk.", {
              service: "OpenRouter",
            })
          : tr("On {computer}. The sound is never saved or sent.", computer),
    );
  if (prefs.provider !== "chatgpt")
    return tip(
      prefs.hears === "ai"
        ? tr("{service} hears you directly while you talk.", {
            service: tr(serviceName(prefs.provider)),
          })
        : tr(
            "Speech is turned into text on {computer}. The sound is never saved or sent.",
            computer,
          ),
    );
  return (
    prefs.voice &&
    toggles(
      tr("Turn speech into text on {computer}", computer),
      tr(
        prefs.hears === "here"
          ? "The sound is never saved or sent"
          : "Off. ChatGPT hears you directly.",
      ),
      prefs.hears === "here",
      attempt((on) => set("localVoice", on)),
    )
  );
}
const connect = async (connection, model) => {
  const saved = await sky.invoke("connect", { connection, model });
  if (saved) applyPrefs(saved);
  return saved;
};

// Identify the destination even when a model or permission changes the rows.
const section = (name, title, detail, props) =>
  opens(title, detail, () => go(name), { ...props, "data-page": name });

let checkResults = [],
  checking = false,
  checkError = false,
  navigation = 0;
function checkButton(label) {
  const button = btn("sec", tr(checking ? "Testing…" : label), async () => {
    if (checking) return;
    const visit = navigation;
    let shown = false;
    checkError = false;
    checking = button.disabled = true;
    button.textContent = tr("Testing…");
    try {
      const result = await sky.invoke("testAccess");
      if (visit !== navigation) return;
      checkResults = result;
      checking = false;
      go("checks");
      shown = true;
    } catch {
      if (visit === navigation) checkError = true;
    } finally {
      checking = false;
      if (!shown && ["access", "checks"].includes(page)) applyPrefs(prefs);
    }
  });
  button.disabled = checking;
  return button;
}
const pages = {
  main() {
    const off = accessRows().some((r) => r.off);
    const places =
      prefs.platform === "darwin" ? ["Menu bar", "Dock"] : ["Tray", "Taskbar"];
    return [
      section("ai", tr("Your AI"), aiLine()),
      section(
        "voice",
        tr("Voice"),
        !prefs.voice
          ? tr("Off")
          : prefs.hears === "ai"
            ? tr("Heard by {service}", {
                service: tr(serviceName(prefs.provider)),
              })
            : prefs.hears === "router"
              ? tr("Turned into text by {service}", { service: "OpenRouter" })
              : tr("Turned into text on {computer}", { computer: here() }),
      ),
      section("ask", tr("Ask before"), tr(askNames[prefs.reviewMode])),
      section(
        "access",
        tr("Access"),
        tr(off ? "Something is off" : "Everything is on"),
        { warn: off },
      ),
      prefs.phones &&
        section(
          "phone",
          tr("Phone"),
          prefs.phones.connected
            ? tr("{phone} is connected", { phone: prefs.phones.connected })
            : tr("Talk to Opensky from your phone"),
        ),
      section(
        "shortcut",
        tr("Shortcut"),
        prefs.shortcutKeys.join(" ") || tr("Not set"),
        { warn: !prefs.shortcutKeys.length && !prefs.shortcutFixed },
      ),
      prefs.platform !== "linux" &&
        row(
          tr("Show Opensky in"),
          "",
          segments(
            tr("Show Opensky in"),
            [
              ["bar", tr(places[0])],
              ["dock", tr(places[1])],
              ["both", tr("Both")],
            ],
            prefs.show,
            attempt((value) => set("show", value)),
          ),
        ),
      prefs.startAtLoginAvailable &&
        toggles(
          tr("Open at login"),
          "",
          prefs.startAtLogin,
          attempt((on) => sky.invoke("startAtLogin", on).then(applyPrefs)),
        ),
      section("more", tr("More"), "", {
        value: tr("Version {version}", { version: prefs.version }),
      }),
    ];
  },
  ai() {
    const service = serviceFor(prefs.provider);
    const chat = prefs.provider === "chatgpt";
    const list = chat
      ? chatModels.map((m) => ({ ...m, connection: "chatgpt" }))
      : (service?.models || []).filter((m) => !m.live || m.id === prefs.model);
    const current = prefs.provider + " " + prefs.model;
    const key = (m) => m.connection + " " + m.id;
    if (prefs.model && !list.some((m) => key(m) === current))
      list.push({
        connection: prefs.provider,
        id: prefs.model,
        name: modelName(prefs.model),
        detail: tr("The one you chose"),
      });
    const pair = livePair(prefs.provider);
    const live = isLive(prefs.provider);
    const name = tr(serviceName(prefs.provider));
    return [
      section(
        "switch",
        name,
        prefs.configured ? aiStatus() : tr("Not set up yet"),
        { value: tr("Switch") },
      ),
      list.length > 0 && h(".lab", null, tr("Model")),
      list.length > 0 &&
        choices(
          tr("Model"),
          list.map((m, i) => ({
            value: key(m),
            title: m.name,
            detail: tr(m.detail),
            badge: !i && list.length > 1 && !live && tr("Suggested"),
          })),
          current,
          attempt((value) => {
            const at = value.indexOf(" ");
            return connect(value.slice(0, at), value.slice(at + 1));
          }),
        ),
      (chat ||
        browsable.includes(prefs.provider) ||
        ["custom", "ollama"].includes(prefs.provider)) &&
        section("models", tr("More models"), ""),
      chat &&
        row(
          tr("Speed"),
          tr("Fast uses more of your plan"),
          segments(
            tr("Speed"),
            [
              ["", tr("Normal")],
              ["priority", tr("Fast")],
            ],
            prefs.speed === "ultrafast" ? "priority" : prefs.speed,
            attempt((value) => set("speed", value)),
          ),
        ),
      pair &&
        toggles(
          tr("Live conversation"),
          live
            ? followsWindow()
              ? tr(
                  "Your voice and the screen with the active window go to {service} until you stop.",
                  { service: name },
                )
              : tr("Your voice and screen go to {service} while you talk", {
                  service: name,
                })
            : tr("Follows along as you talk. Costs more."),
          live,
          attempt((on) => {
            const next = on ? pair.live : pair.quiet;
            return connect(next.connection, next.id);
          }),
        ),
    ];
  },
  models() {
    const list = h("div", null, tip(tr("Looking…")));
    const find = h("input.find", {
      placeholder: tr("Search models"),
      "aria-label": tr("Search models"),
    });
    sky.invoke("models").then(
      (models) => {
        find.oninput = () => {
          const query = find.value.trim().toLowerCase();
          const shown = models
            .filter((m) => m.id.toLowerCase().includes(query))
            .slice(0, 60);
          list.replaceChildren(
            shown.length
              ? choices(
                  tr("Model"),
                  shown.map((m) => ({
                    value: m.id,
                    title: modelName(m.id),
                    detail: modelName(m.id) === m.id ? "" : m.id,
                  })),
                  prefs.model,
                  attempt(async (id) => {
                    if (await connect(prefs.provider, id)) go("ai");
                  }),
                )
              : tip(
                  prefs.provider === "custom"
                    ? tr("Nothing found. Try another name.")
                    : tr("Nothing found. Only models that can see are listed."),
                ),
          );
        };
        find.oninput();
      },
      (error) => list.replaceChildren(tip(tr(reason(error)), "warn")),
    );
    return [find, list];
  },
  switch() {
    const setup = (step) => () => sky.invoke("openSetup", step).catch(fail);
    const variable = prefs.credentials.openrouter?.env;
    const router =
      variable &&
      !["openrouter", "routerlive"].includes(prefs.provider) &&
      opens(
        "OpenRouter",
        tr("Key from {variable}", { variable }),
        quietly(async () => {
          router.disabled = true;
          try {
            if (
              (await connect("openrouter", prefs.models.openrouter)) &&
              page === "switch"
            )
              go("ai");
          } finally {
            router.disabled = false;
          }
        }),
      );
    return [
      opens("ChatGPT", tr("Uses the plan you already have"), setup("chatgpt")),
      opens(
        tr("On {computer}", { computer: here() }),
        tr("Private and free. One 1.9 GB download."),
        setup("local"),
      ),
      router,
      opens(
        tr("API key"),
        tr("OpenAI, Google, OpenRouter, Vercel and more"),
        setup("key"),
      ),
      opens(
        tr("Your own server"),
        tr("On your network or online"),
        setup("server"),
      ),
      tip(tr("Your current AI stays connected until the new one works.")),
    ];
  },
  voice() {
    return [
      toggles(
        tr("Voice"),
        tr(prefs.voice ? "Say it instead of typing" : "You can still type"),
        prefs.voice,
        attempt((on) => set("voice", on)),
      ),
      section("language", tr("Language"), languageName(prefs.language)),
      prefs.voice &&
        toggles(
          tr("Start listening when Opensky opens"),
          prefs.hears === "router"
            ? tr(
                "Your voice goes to {service} until you stop. This can cost money.",
                { service: "OpenRouter" },
              )
            : prefs.hears === "ai" &&
                (followsWindow()
                  ? tr(
                      "Your voice and the screen with the active window go to {service} until you stop. This can cost money.",
                      { service: tr(serviceName(prefs.provider)) },
                    )
                  : tr(
                      "Your voice and screen go to {service} until you stop. This can cost money.",
                      { service: tr(serviceName(prefs.provider)) },
                    )),
          prefs.autoListen,
          attempt((on) => set("autoListen", on)),
        ),
      hearing(),
      prefs.provider === "openrouter" &&
        section(
          "speak",
          tr("Spoken replies"),
          prefs.spokenModel
            ? tr("{model}. Replies go to {service}.", {
                model: voiceModelName(prefs.spokenModel),
                service: "OpenRouter",
              })
            : tr("Off. Opensky answers in writing."),
        ),
      typeof prefs.hearComputer === "boolean" &&
        toggles(
          tr("Hear what this computer plays"),
          !prefs.hearComputer
            ? tr("Off. Opensky only hears your microphone.")
            : prefs.routerSpeech
              ? tr(
                  "Only when you ask about it, for up to 30 seconds. The sound goes to OpenRouter.",
                )
              : tr(
                  "Only when you ask about it, for up to 30 seconds. Only the words go to OpenRouter.",
                ),
          prefs.hearComputer,
          attempt((on) => set("hearComputer", on)),
        ),
    ];
  },
  speech() {
    const chosen = prefs.routerSpeech;
    const pick = attempt((id) => set("routerSpeech", id));
    const direct = prefs.routerHears === "ai";
    const list = h("div");
    const find = h("input.find", {
      placeholder: tr("Search models"),
      "aria-label": tr("Search models"),
    });
    const note = tip("");
    const draw = () => {
      const query = find.value.trim().toLowerCase();
      const shown = speechList
        .filter((m) => (m.name + " " + m.id).toLowerCase().includes(query))
        .sort((a, b) => (b.id === chosen) - (a.id === chosen));
      list.replaceChildren(
        shown.length
          ? choices(
              tr("With your OpenRouter key"),
              shown.map((m) => ({ value: m.id, title: m.name, detail: m.id })),
              chosen,
              pick,
            )
          : tip(tr("Nothing found. Try another name.")),
      );
      const company = speechList.find((m) => m.id === chosen)?.company;
      note.textContent = !chosen
        ? tr(
            "If you pick one, your voice goes to OpenRouter and the company that runs the model. OpenRouter charges for it.",
          )
        : company
          ? tr(
              "Your voice goes to OpenRouter and {company}. OpenRouter charges for it.",
              { company },
            )
          : tr(
              "Your voice goes to OpenRouter and the company that runs the model. OpenRouter charges for it.",
            );
    };
    find.oninput = draw;
    if (speechList) draw();
    else
      loadModels("speechModels", { find, list, note }, (models) => {
        speechList = models;
        draw();
      });
    return [
      choices(
        tr("Speech to text"),
        [
          direct
            ? {
                value: "",
                title: tr("Heard by {service}", { service: "OpenRouter" }),
                detail: tr("{service} hears you directly while you talk.", {
                  service: "OpenRouter",
                }),
              }
            : {
                value: "",
                title: tr("On {computer}", { computer: here() }),
                detail: tr("Private and free. Works offline."),
                badge: tr("Suggested"),
              },
        ],
        chosen,
        pick,
      ),
      h(".lab", null, tr("With your OpenRouter key")),
      find,
      list,
      note,
    ];
  },
  speak() {
    const chosen = prefs.spokenModel;
    const pick = attempt((id) => set("spokenModel", id));
    const list = h("div");
    const find = h("input.find", {
      placeholder: tr("Search models"),
      "aria-label": tr("Search models"),
    });
    const note = tip("");
    const draw = () => {
      const query = find.value.trim().toLowerCase();
      const shown = voiceModelList
        .filter((m) => (m.name + " " + m.id).toLowerCase().includes(query))
        .sort((a, b) => (b.id === chosen) - (a.id === chosen));
      list.replaceChildren(
        shown.length
          ? choices(
              tr("With your OpenRouter key"),
              shown.map((m) => ({
                value: m.id,
                title: m.name,
                detail: speaksIn(m),
                badge: m.suggested && tr("Suggested"),
              })),
              chosen,
              pick,
            )
          : tip(tr("Nothing found. Try another name.")),
      );
      const company = voiceModelList.find((m) => m.id === chosen)?.company;
      note.textContent = !chosen
        ? tr(
            "If you pick one, what Opensky says goes to OpenRouter and the company that runs the model. OpenRouter charges for it.",
          )
        : company
          ? tr(
              "What Opensky says goes to OpenRouter and {company}. OpenRouter charges for it.",
              { company },
            )
          : tr(
              "What Opensky says goes to OpenRouter and the company that runs the model. OpenRouter charges for it.",
            );
    };
    find.oninput = draw;
    if (voiceModelList) draw();
    else
      loadModels("voiceModels", { find, list, note }, (models) => {
        voiceModelList = models;
        draw();
      });
    return [
      choices(
        tr("Spoken replies"),
        [
          {
            value: "",
            title: tr("Off"),
            detail: tr("Opensky answers in writing."),
          },
        ],
        chosen,
        pick,
      ),
      prefs.spokenVoice &&
        section("voices", tr("Voice"), voiceTitle(prefs.spokenVoice)),
      h(".lab", null, tr("With your OpenRouter key")),
      find,
      list,
      note,
    ];
  },
  voices() {
    const chosen = prefs.spokenVoice;
    const pick = attempt((voice) => set("spokenVoice", voice));
    const list = h("div");
    const find = h("input.find", {
      placeholder: tr("Search voices"),
      "aria-label": tr("Search voices"),
    });
    const draw = () => {
      const query = find.value.trim().toLowerCase();
      const all =
        voiceModelList.find((m) => m.id === prefs.spokenModel)?.voices || [];
      const shown = all
        .filter((v) => (v + " " + voiceTitle(v)).toLowerCase().includes(query))
        .sort((a, b) => (b === chosen) - (a === chosen));
      list.replaceChildren(
        shown.length
          ? choices(
              tr("Voice"),
              shown.map((v) => ({ value: v, title: voiceTitle(v) })),
              chosen,
              pick,
            )
          : tip(tr("Nothing found. Try another name.")),
      );
    };
    find.oninput = draw;
    if (voiceModelList) draw();
    else
      loadModels("voiceModels", { find, list }, (models) => {
        voiceModelList = models;
        draw();
      });
    const hear = btn("sec", tr("Hear this voice"), async () => {
      if (playing) return endVoice();
      playing = true;
      hear.textContent = tr("Stop");
      try {
        await quietly(() => sky.invoke("hearVoice", true))();
      } finally {
        playing = false;
        hear.textContent = tr("Hear this voice");
      }
    });
    return [find, two(hear), list];
  },
  phone() {
    const { phones, code, guest, connected, watch, watching } = prefs.phones;
    const press = (action, id) =>
      quietly(async () => {
        applyPrefs(await sky.invoke("phone", action, id));
      });
    if (guest)
      return [
        h(
          "b.sh",
          null,
          tr("Let {phone} use this computer?", { phone: guest.name }),
        ),
        h(
          "p.sp2",
          null,
          tr(
            "It can give Opensky requests, hear its replies and watch your screen. Allow it only if the phone shows {digits}.",
            { digits: guest.digits },
          ),
        ),
        two(
          btn("sec", tr("Don’t allow"), press("refuse")),
          btn("pri", tr("Allow"), press("allow")),
        ),
      ];
    if (code)
      return [
        h(".qrbox", null, qrCode(code)),
        tip(
          tr(
            "Scan this with the Opensky app on your phone. The code works once, for 2 minutes.",
          ),
        ),
      ];
    const now = phones.find((p) => p.connected);
    if (now)
      return [
        row(
          now.name,
          tr("The microphone and Opensky’s voice are on the phone."),
          "",
          "ok",
        ),
        toggles(
          tr("Phone can watch the screen"),
          watching
            ? tr("Watching now. The picture goes only to the phone.")
            : tr("The picture goes only to the phone."),
          watch,
          attempt((on) => set("phoneScreen", on)),
        ),
        two(
          btn("sec", tr("Remove phone"), press("remove", now.id)),
          btn("sec", tr("Disconnect"), press("disconnect")),
        ),
      ];
    return [
      ...phones.map((p) =>
        h(
          "button.ln",
          { onclick: press("connect", p.id), disabled: p.connecting },
          h("span.st." + (p.there ? "ok" : "no")),
          words(
            p.name,
            p.connecting
              ? tr("Connecting…")
              : p.there
                ? tr("Ready. Click to connect.")
                : tr("Open Opensky on the phone first"),
          ),
          h("span.r", null, draw("go")),
        ),
      ),
      tip(
        tr(
          "Uses your Wi-Fi if both are on it, and the internet otherwise. Sound and picture are encrypted and go straight to the phone. A public relay only helps the two find each other.",
        ),
      ),
      prefs.phones.turn &&
        tip(
          tr(
            "If there’s no direct way, your TURN server passes them on, still encrypted.",
          ),
        ),
      two(
        ...phones
          .filter((p) => !p.there)
          .slice(0, 1)
          .map((p) =>
            btn(
              "sec",
              tr("Remove {phone}", { phone: p.name }),
              press("remove", p.id),
            ),
          ),
        btn(phones.length ? "sec" : "pri", tr("Add a phone"), press("add")),
      ),
    ];
  },
  language() {
    const find = h("input.find", {
      placeholder: tr("Search {count} languages", {
        count: prefs.languages.length,
      }),
      "aria-label": tr("Search languages"),
    });
    const list = h("div");
    const all = [
      {
        value: "auto",
        title: tr("Automatic"),
        detail: tr("Switches as you do"),
        badge: tr("Suggested"),
      },
      ...prefs.languages.map((l) => ({
        value: l.id,
        title: l.native || l.label,
        detail:
          l.whisper === false && prefs.hears === "here"
            ? tr("Typing only")
            : l.native && l.native !== l.label
              ? l.label
              : "",
      })),
    ];
    find.oninput = () => {
      const query = find.value.trim().toLowerCase();
      const shown = all.filter(
        (l) =>
          // Some have no name on this computer. A search by code finds them.
          (query || l.title !== l.value) &&
          (l.value + " " + l.title + " " + l.detail)
            .toLowerCase()
            .includes(query),
      );
      list.replaceChildren(
        shown.length
          ? choices(
              tr("Language"),
              shown,
              prefs.language,
              attempt((id) => set("language", id)),
            )
          : tip(tr("No language with that name.")),
      );
    };
    find.oninput();
    return [find, list];
  },
  ask() {
    const never = prefs.reviewMode === "never";
    return [
      choices(
        tr("Ask before"),
        [
          {
            value: "matters",
            title: tr("Only when it matters"),
            detail: tr("Moving, sending, buying, deleting or recording."),
            badge: tr("Suggested"),
          },
          {
            value: "all",
            title: tr("Every click and keystroke"),
            detail: tr("Slower. You approve each step."),
          },
          {
            value: "never",
            title: tr("Never"),
            detail: tr("Opensky acts without checking with you."),
          },
        ],
        prefs.reviewMode,
        attempt((mode) => set("reviewMode", mode)),
      ),
      tip(
        tr(
          never
            ? "A wrong click could send, buy or delete something. Stop still works at any time."
            : "You can always say or press Stop.",
        ),
        never && "warn",
      ),
    ];
  },
  access() {
    return [
      ...accessRows().map((r) => r.node),
      tip(tr("The test stays on {computer}.", { computer: here() })),
      checkError && tip(tr("Stop the current task and check again.")),
      two(checkButton("Check my computer")),
    ];
  },
  checks() {
    return [
      ...checkResults.map(({ name, detail, ok, skipped }) =>
        row(
          tr(name),
          tr(detail),
          tr(skipped ? "Skipped" : ok ? "Ready" : "Check"),
          skipped ? "" : ok ? "ok" : "no",
        ),
      ),
      tip(
        tr("No typing, clicks or recording. Results stay on {computer}.", {
          computer: here(),
        }),
      ),
      checkError && tip(tr("Stop the current task and check again.")),
      two(checkButton("Check again")),
    ];
  },
  shortcut() {
    if (prefs.shortcutFixed)
      return [
        tip(
          tr(
            "Your desktop doesn’t let apps set this. Add a shortcut in its keyboard settings that opens Opensky.",
          ),
        ),
      ];
    return [
      caps(prefs.shortcutKeys),
      prefs.shortcutKeys.length
        ? tip(tr("Opens and hides Opensky from any app."))
        : tip(tr("Not set"), "warn"),
      two(btn("sec", tr("Change"), () => recordShortcut())),
    ];
  },
  more() {
    return [
      section(
        "commands",
        tr("What you can say"),
        tr("Quick commands that skip your AI"),
      ),
      section(
        "instructions",
        tr("Instructions"),
        tr("How Opensky should work with you"),
      ),
      prefs.screens?.length > 0 &&
        h(".lab", null, tr("Screen to share until you quit")),
      prefs.screens?.length > 0 &&
        choices(
          tr("Screen to share until you quit"),
          prefs.screens.map(({ id, main, label, width, height }, i) =>
            id === "auto"
              ? {
                  value: id,
                  title: tr("The screen I’m using"),
                  detail: tr("Follows the window you work in"),
                }
              : {
                  value: id,
                  // The first one in the list is the choice above.
                  title: main
                    ? tr("Main screen")
                    : tr("Screen {number}", { number: i }),
                  detail: [label, width + " × " + height]
                    .filter(Boolean)
                    .join(" · "),
                },
          ),
          prefs.screens.find((s) => s.selected)?.id,
          attempt((id) => set("workScreen", id)),
        ),
      // Linux shares the pointer, so movement there can pause a task.
      prefs.platform === "linux" &&
        row(
          tr("Pause when I move the mouse"),
          "",
          segments(
            tr("Pause when I move the mouse"),
            [
              ["sensitive", tr("Easily")],
              ["standard", tr("Normal")],
              ["controller", tr("Less")],
            ],
            prefs.pointerMode,
            attempt((mode) => set("pointerMode", mode)),
          ),
        ),
      (prefs.windowSupported || prefs.oneWindow) &&
        toggles(
          tr("One window only"),
          prefs.oneWindow
            ? tr(
                "Focus the window, open the bar with your shortcut and type “use this window”.",
              )
            : tr("Keep other windows out of view."),
          prefs.oneWindow,
          attempt((on) => set("oneWindow", on)),
        ),
      toggles(
        tr("Slower mouse"),
        tr("So you can follow along"),
        prefs.slow,
        attempt((on) => set("slow", on)),
      ),
      prefs.controlNames &&
        toggles(
          tr("Share button names"),
          tr("Helps your AI find things. Names can include private text."),
          prefs.shareControls,
          attempt((on) => set("shareControls", on)),
        ),
      section("updates", tr("Updates"), ""),
      opens(tr("Set up again"), "", () =>
        sky.invoke("openSetup", "welcome").catch(fail),
      ),
    ];
  },
  commands() {
    const own = prefs.languages.find((l) => l.id === prefs.language)?.examples;
    return [
      h(
        ".cmds",
        null,
        ...[
          ...(own && prefs.language !== "en"
            ? own.map((text) => ["“" + text + "”", ""])
            : []),
          ["“Scroll down”", "Any page"],
          ["“Open Calculator”", "Any app"],
          ["“Press Command A”", "Any keys"],
          ["“Type Hello”", "Where you’re typing"],
          ["“Show numbers”", "Then “Click 6”"],
          ["“Point to the Search button”", ""],
          ["“Take a screenshot”", "To the clipboard"],
          ["“Record 10”", "Seconds of video"],
        ].map(([say, what]) =>
          h("div", null, h("bdi", null, say), h("span", null, tr(what))),
        ),
      ),
      tip(tr("These happen right away, without your AI.")),
    ];
  },
  instructions() {
    const area = h("textarea.area", {
      "aria-label": tr("Instructions"),
      placeholder: tr("For example: use metric units, and keep emails short."),
      maxlength: 3000,
      dir: "auto",
    });
    area.value = prefs.preferences;
    return [
      area,
      tip(
        tr("Sent to {service} with your requests. Don’t put passwords here.", {
          service: tr(serviceName(prefs.provider)),
        }),
      ),
      two(
        btn(
          "pri",
          tr("Save"),
          quietly(async () => {
            await set("preferences", area.value);
            go("more");
          }),
        ),
      ),
    ];
  },
  updates() {
    return [
      row("Opensky " + prefs.version, prefs.updateProgress, ""),
      prefs.packaged &&
        toggles(
          tr(prefs.updatesItself ? "Update automatically" : "Check every day"),
          "",
          prefs.automaticUpdates,
          attempt((on) => set("automaticUpdates", on)),
        ),
      two(
        btn(
          "sec",
          tr("Check now"),
          quietly(() => sky.invoke("checkUpdates")),
        ),
      ),
    ];
  },
};
const titles = {
  ai: ["Your AI", "main"],
  models: ["More models", "ai"],
  switch: ["Switch AI", "ai"],
  voice: ["Voice", "main"],
  speech: ["Speech to text", "voice"],
  speak: ["Spoken replies", "voice"],
  voices: ["Voice", "speak"],
  language: ["Language", "voice"],
  phone: ["Phone", "main"],
  ask: ["Ask before", "main"],
  access: ["Access", "main"],
  checks: ["Computer check", "access"],
  shortcut: ["Shortcut", "main"],
  more: ["More", "main"],
  commands: ["What you can say", "more"],
  instructions: ["Instructions", "more"],
  updates: ["Updates", "more"],
};

let recording;
function stopRecording(action = "cancel") {
  if (!recording) return;
  recording = null;
  window.removeEventListener("keydown", onShortcutKey, true);
  // Leaving the page resumes the old shortcut. A change registers its own.
  if (action === "cancel") sky.invoke("shortcut", "cancel").catch(fail);
}
// Electron's names for the keys. The physical key counts, so the shortcut
// stays the same on every keyboard layout.
function keyOf({ code }) {
  if (code === "Space") return "Space";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  return {
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Enter: "Enter",
    Tab: "Tab",
  }[code];
}
function shortcutHint(retry = false) {
  if (prefs.platform !== "darwin")
    return tr("Use Ctrl or Alt with another key.");
  return retry
    ? tr("Hold Control, Option or Command and press another key with it.")
    : tr("Use Control, Option or Command with another key.");
}
async function onShortcutKey(event) {
  event.preventDefault();
  event.stopPropagation();
  if (event.code === "Escape") return go("shortcut");
  const key = keyOf(event);
  if (!key || event.repeat) return;
  const held = [
    event.metaKey && (prefs.platform === "darwin" ? "Command" : "Super"),
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ].filter(Boolean);
  stopRecording("change");
  const result = await sky
    .invoke("shortcut", "change", [...held, key].join("+"))
    .catch(() => ({ error: "unsaved" }));
  if (!result?.error) return go("shortcut");
  const owner =
    result.owner === "input"
      ? tr("switching keyboards")
      : result.owner === "system" || !result.owner
        ? ""
        : result.owner;
  let warning;
  if (result.error === "unsuitable") warning = shortcutHint(true);
  else if (result.error === "unsaved") warning = tr("That didn’t work");
  else
    warning = owner
      ? tr("{app} already uses this one. Pick another.", { app: owner })
      : tr("Another app already uses this one. Pick another.");
  draw1(
    "Shortcut",
    "shortcut",
    caps(result.keys || []),
    tip(warning, "warn"),
    two(
      btn(
        "sec",
        prefs.shortcutKeys.length
          ? tr("Keep {keys}", { keys: prefs.shortcutKeys.join(" ") })
          : tr("Cancel"),
        () => go("shortcut"),
      ),
      btn("pri", tr("Try again"), () => recordShortcut()),
    ),
  );
}
async function recordShortcut() {
  if (recording) return;
  const request = (recording = sky.invoke("shortcut", "record"));
  try {
    await request;
  } catch (error) {
    if (recording !== request) return;
    recording = null;
    return fail(error);
  }
  // Back or Close may already have cancelled this particular recording.
  if (recording !== request) return;
  const box = caps([], "rec");
  box.append(tr("Press the keys you want"));
  draw1(
    "Shortcut",
    "shortcut",
    box,
    tip(shortcutHint()),
    two(btn("sec", tr("Cancel"), () => go("shortcut"))),
  );
  window.addEventListener("keydown", onShortcutKey, true);
}

// Draw a page under its title. The main page keeps the bar on top instead.
function draw1(title, back, ...nodes) {
  const main = !title;
  panel.classList.toggle("paged", !main);
  $("settings").replaceChildren(
    ...(main
      ? []
      : [
          h(
            ".head",
            null,
            round("", tr("Back"), "back", () => go(back)),
            h(
              "span",
              { role: "heading", "aria-level": "1", tabindex: "-1" },
              tr(title),
            ),
            round("", tr("Close"), "close", closeSettings),
          ),
        ]),
    ...nodes.flat().filter(Boolean),
  );
}
const positions = new Map();
function go(next) {
  navigation++;
  checkError = false;
  stopRecording();
  const settings = $("settings");
  const from = page;
  if (from === "phone" && next !== from) endPairing();
  const [title, back] = titles[next] || [];
  if (back === from) positions.set(from, settings.scrollTop);
  page = next;
  draw1(title, back, pages[next]());
  // Fit the page with or without the command bar before scrollTop is clamped.
  refresh();
  const opener = settings.querySelector(`[data-page="${from}"]`);
  if (opener) {
    opener.focus({ preventScroll: true });
    // scrollIntoView can move the whole document while the native window
    // is growing. Only scroll Settings, keeping the row in the visible area.
    const view = settings.getBoundingClientRect();
    const row = opener.getBoundingClientRect();
    const first = Math.ceil(settings.scrollTop + row.bottom - view.bottom);
    const last = Math.floor(settings.scrollTop + row.top - view.top);
    const saved = positions.get(next) ?? 0;
    settings.scrollTop = Math.min(last, Math.max(first, saved));
    return;
  }
  settings.scrollTop = 0;
  // Start at the search field or the title, so Tab reaches the controls next.
  if (next !== "main")
    settings.querySelector("input.find, [role=heading]").focus();
}
// Leaving the page takes the code away.
function endPairing() {
  if (prefs.phones?.code || prefs.phones?.guest)
    sky.invoke("phone", "close").catch(() => {});
}
function openSettings(next = "main") {
  if (prefs?.wayland) return;
  stopListening();
  closeSheet();
  positions.clear();
  page = "";
  $("settings").hidden = false;
  go(Object.hasOwn(pages, next) ? next : "main");
}
function closeSettings() {
  endVoice();
  if (page === "phone") endPairing();
  navigation++;
  checkResults = [];
  stopRecording();
  $("settings").hidden = true;
  $("settings").replaceChildren();
  panel.classList.remove("paged");
  page = "";
  refresh();
  input.focus();
}
function settingsBack() {
  const back = titles[page]?.[1];
  if (back) go(back);
  else closeSettings();
}
// Draw the open page again when something changed, but keep the place, what
// is being typed and the focused control.
function applyPrefs(next) {
  prefs = next;
  input.lang = prefs.language === "auto" ? "" : prefs.language;
  refresh();
  if (
    !page ||
    recording ||
    ["instructions", "models", "language"].includes(page)
  )
    return;
  const top = $("settings").scrollTop;
  const list = () => [...$("settings").querySelectorAll("button, input")];
  const at = list().indexOf(document.activeElement);
  const [title, back] = titles[page] || [];
  draw1(title, back, pages[page]());
  $("settings").scrollTop = top;
  list()[at]?.focus({ preventScroll: true });
}

$("gear").onclick = () =>
  $("settings").hidden ? openSettings() : closeSettings();
// Drawn as shapes, so no picture has to be loaded.
function qrCode(rows) {
  const d = rows
    .flatMap((row, y) =>
      [...row].map((bit, x) => (bit === "1" ? `M${x} ${y}h1v1h-1z` : "")),
    )
    .join("");
  const size = rows.length + 8;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `-4 -4 ${size} ${size}`);
  svg.setAttribute("class", "qr");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", tr("Code to scan"));
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
// Clicking anywhere else closes Settings, in the bar or in another app. Not
// while that would lose something: text that isn't saved, keys being recorded
// or a permission people are turning on in the system's own settings.
function leaveSettings() {
  if (
    $("settings").hidden ||
    recording ||
    (checking && ["access", "checks"].includes(page)) ||
    // The person is looking at the phone, or about to answer it.
    (page === "phone" && (prefs.phones?.code || prefs.phones?.guest))
  )
    return;
  const area = $("settings").querySelector("textarea");
  if (area && area.value !== prefs.preferences) return;
  if (page === "access" && accessRows().some((r) => r.off)) return;
  closeSettings();
}
window.addEventListener("blur", leaveSettings);
panel.addEventListener("pointerdown", ({ target }) => {
  if (!$("settings").contains(target) && !$("gear").contains(target))
    leaveSettings();
});
sky
  .invoke("settings")
  .then(async (saved) => {
    setPlatform(saved.platform);
    setUiLanguage(saved.locale);
    applyPrefs(saved);
    // A login launch stays quiet: no microphone, screen or ChatGPT process
    // until the bar is opened and the person asks.
    if (
      !saved.wayland &&
      !saved.startedAtLogin &&
      saved.onboarded &&
      !saved.autoListen &&
      saved.provider === "chatgpt"
    )
      sky.send("warm");
    settled = true;
    offer();
    await listenOnOpen();
  })
  .catch(fail);
