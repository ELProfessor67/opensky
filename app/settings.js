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

// The AIs that come with a plan instead of a key.
const hasPlan = (id) => ["chatgpt", "claude"].includes(id);
function aiLine() {
  if (!prefs.configured) return tr("Not set up yet");
  const name = modelName(prefs.model);
  return tr(serviceName(prefs.provider)) + (name ? ", " + name : "");
}
function aiStatus() {
  const id = prefs.provider;
  if (hasPlan(id)) return tr("Signed in");
  if (["here", "ollama", "studio", "minicpm"].includes(id))
    return tr("On {computer}", { computer: here() });
  if (id === "custom") return prefs.customBaseUrl;
  return keyStatus(id);
}
const keyStatus = (id) => {
  const variable = prefs.credentials[id]?.env;
  return variable
    ? tr("Key from {variable}", { variable })
    : tr("Key saved on {computer}", { computer: here() });
};
const hasKey = (id) => {
  const { saved, env } = prefs.credentials[id] ?? {};
  return !!(saved || env);
};
// OpenRouter’s speech models, once they were loaded.
let speechList;
const speechName = (id) =>
  speechList?.find((m) => m.id === id)?.name || modelName(id).split("/").at(-1);
// The models that can say a reply, by service, once they were loaded.
const voiceModelLists = {};
const voiceModelOf = (id) =>
  voiceModelLists[voiceService(id)]?.find((m) => m.id === id);
const voiceModelName = (id) =>
  voiceModelOf(id)?.name || modelName(id).split("/").at(-1);
const capital = (text) => text.replace(/^./u, (c) => c.toUpperCase());
const languagesIn = (codes) =>
  codes
    .map((code) =>
      new Intl.DisplayNames([prefs.locale], { type: "language" }).of(code),
    )
    .join(", ");
// “en-US-Harper:MAI-Voice-2” and “shubh_enhi_ads” are names for programs.
function aboutVoice(voice, model) {
  const { labels, natives } = voiceModelOf(model) ?? {};
  if (labels?.[voice])
    return {
      title: labels[voice],
      detail: natives[voice] && languagesIn([natives[voice]]),
    };
  const [name, languages, ...style] = voice.split("_");
  if (model.startsWith("sarvam:") && languages)
    return {
      title: capital([name, style.join(" ")].filter(Boolean).join(", ")),
      detail: languagesIn(languages === "enhi" ? ["en", "hi"] : [languages]),
    };
  return { title: capital(voice.split(":")[0].replaceAll("_", " ")) };
}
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
// Fills a page with the list of a service, or offers another try.
function loadModels(name, service, { find, list, note }, ready) {
  find.hidden = true;
  if (note) note.textContent = "";
  list.replaceChildren(tip(tr("Looking…")));
  sky.invoke(name, service).then(
    (models) => {
      find.hidden = false;
      ready(models);
    },
    (error) =>
      list.replaceChildren(
        tip(
          service === "openrouter"
            ? tr("Couldn’t load the models. Check your internet connection.")
            : tr(reason(error)),
          "warn",
        ),
        two(
          btn("sec", tr("Try again"), () =>
            loadModels(name, service, { find, list, note }, ready),
          ),
        ),
      ),
  );
}
let playing = false;
const endVoice = () => playing && sky.invoke("hearVoice", false);
// Where the sound goes. A live conversation always hears them itself.
function hearing() {
  const service = { service: tr(serviceName(prefs.provider)) };
  if (isLive(prefs.provider))
    return tip(tr("{service} hears you directly while you talk.", service));
  return section(
    "speech",
    tr("Speech to text"),
    prefs.hears === "router"
      ? tr("{model}. Your voice goes to {service}.", {
          model: speechName(prefs.routerSpeech),
          service: voiceServiceName(prefs.routerSpeech),
        })
      : prefs.hears === "ai"
        ? tr("{service} hears you directly while you talk.", service)
        : tr("On {computer}. The sound is never saved or sent.", {
            computer: here(),
          }),
  );
}
// The key page belongs to one service. It can finish a choice that needed it.
let keyFor;
function askKey(service, back, choice) {
  keyFor = { service, back, choice };
  titles.key = ["API key", back];
  go("key");
}
// Picks a model that hears or speaks, once its service has a key.
async function pickVoiceModel(option, id, back) {
  const service = voiceService(id);
  if (service && !hasKey(service)) return askKey(service, back, { option, id });
  if (option === "spokenModel" && service && !voiceModelLists[service])
    voiceModelLists[service] = await sky.invoke("voiceModels", service);
  await set(option, id);
}
const ownModels = (kind) =>
  voiceServices
    .flatMap((s) => s[kind] || [])
    .map((m) => ({ value: m.id, title: m.name, detail: tr(m.detail) }));
// Whose key is in use, below the models. The key of the AI is on its own page.
const keyRow = (model, back) => {
  const id = voiceService(model);
  return (
    id &&
    id !== prefs.provider &&
    opens(
      tr("{service} key", { service: voiceServiceName(model) }),
      keyStatus(id),
      () => askKey(id, back),
    )
  );
};
const routerKey = (back) =>
  opens("OpenRouter", tr("Add a key to choose from its models"), () =>
    askKey("openrouter", back),
  );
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
              ? tr("Turned into text by {service}", {
                  service: voiceServiceName(prefs.routerSpeech),
                })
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
    const plan = hasPlan(prefs.provider) && (chat ? chatModels : claudeModels);
    const list = plan
      ? plan.map((m) => ({ ...m, connection: prefs.provider }))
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
      (plan ||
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
      opens("Claude", tr("Uses the plan you already have"), setup("claude")),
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
                { service: voiceServiceName(prefs.routerSpeech) },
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
      !isLive(prefs.provider) &&
        section(
          "speak",
          tr("Spoken replies"),
          prefs.spokenModel
            ? tr("{model}. Replies go to {service}.", {
                model: voiceModelName(prefs.spokenModel),
                service: voiceServiceName(prefs.spokenModel),
              })
            : tr("Off. Opensky answers in writing."),
        ),
      typeof prefs.hearComputer === "boolean" &&
        toggles(
          tr("Hear what this computer plays"),
          !prefs.hearComputer
            ? tr("Off. Opensky only hears your microphone.")
            : tr(
                !prefs.routerSpeech
                  ? "Only when you ask about it, for up to 30 seconds. Only the words go to {ai}."
                  : voiceServiceName(prefs.routerSpeech) ===
                      serviceName(prefs.provider)
                    ? "Only when you ask about it, for up to 30 seconds. The sound goes to {ai}."
                    : "Only when you ask about it, for up to 30 seconds. The sound goes to {service} and the words go to {ai}.",
                {
                  service: voiceServiceName(prefs.routerSpeech),
                  ai: serviceName(prefs.provider),
                },
              ),
          prefs.hearComputer,
          attempt((on) => set("hearComputer", on)),
        ),
    ];
  },
  speech() {
    const chosen = prefs.routerSpeech;
    const service = voiceService(chosen);
    const ai = tr(serviceName(prefs.provider));
    const pick = attempt(async (value) => {
      if (value !== "here" && value !== "ai")
        return pickVoiceModel("routerSpeech", value, "speech");
      // Only ChatGPT works both ways without a live conversation.
      if (prefs.provider === "chatgpt")
        await set("localVoice", value === "here");
      if (chosen) await set("routerSpeech", "");
    });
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
      note.textContent =
        service !== "openrouter"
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
    if (!hasKey("openrouter")) list.append(routerKey("speech"));
    else if (speechList) draw();
    else
      loadModels(
        "speechModels",
        "openrouter",
        { find, list, note },
        (models) => {
          speechList = models;
          draw();
        },
      );
    return [
      choices(
        tr("Speech to text"),
        [
          (!direct || prefs.provider === "chatgpt") && {
            value: "here",
            title: tr("On {computer}", { computer: here() }),
            detail: tr("Private and free. Works offline."),
            badge: tr("Suggested"),
          },
          (direct || prefs.provider === "chatgpt") && {
            value: "ai",
            title: tr("Heard by {service}", { service: ai }),
            detail: tr("{service} hears you directly while you talk.", {
              service: ai,
            }),
          },
          ...ownModels("hears"),
        ].filter(Boolean),
        chosen || (direct ? "ai" : "here"),
        pick,
      ),
      service &&
        service !== "openrouter" &&
        tip(
          tr("Your voice goes to {service}. {service} may charge for it.", {
            service: voiceServiceName(chosen),
          }),
        ),
      keyRow(chosen, "speech"),
      h(".lab", null, tr("With your OpenRouter key")),
      hasKey("openrouter") && find,
      list,
      hasKey("openrouter") && note,
    ];
  },
  speak() {
    const chosen = prefs.spokenModel;
    const service = voiceService(chosen);
    const pick = attempt((id) => pickVoiceModel("spokenModel", id, "speak"));
    const list = h("div");
    const find = h("input.find", {
      placeholder: tr("Search models"),
      "aria-label": tr("Search models"),
    });
    const note = tip("");
    const draw = () => {
      const query = find.value.trim().toLowerCase();
      const shown = voiceModelLists.openrouter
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
      const company = voiceModelLists.openrouter.find(
        (m) => m.id === chosen,
      )?.company;
      note.textContent =
        service !== "openrouter"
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
    if (!hasKey("openrouter")) list.append(routerKey("speak"));
    else if (voiceModelLists.openrouter) draw();
    else
      loadModels(
        "voiceModels",
        "openrouter",
        { find, list, note },
        (models) => {
          voiceModelLists.openrouter = models;
          draw();
        },
      );
    return [
      choices(
        tr("Spoken replies"),
        [
          {
            value: "",
            title: tr("Off"),
            detail: tr("Opensky answers in writing."),
          },
          ...ownModels("speaks"),
        ],
        chosen,
        pick,
      ),
      prefs.spokenVoice &&
        section(
          "voices",
          tr("Voice"),
          prefs.spokenLabel || aboutVoice(prefs.spokenVoice, chosen).title,
        ),
      service &&
        service !== "openrouter" &&
        tip(
          tr(
            "What Opensky says goes to {service}. {service} may charge for it.",
            { service: voiceServiceName(chosen) },
          ),
        ),
      keyRow(chosen, "speak"),
      h(".lab", null, tr("With your OpenRouter key")),
      hasKey("openrouter") && find,
      list,
      hasKey("openrouter") && note,
    ];
  },
  voices() {
    const chosen = prefs.spokenVoice;
    const model = prefs.spokenModel;
    const service = voiceService(model);
    const pick = attempt((voice) => set("spokenVoice", voice));
    const list = h("div");
    const find = h("input.find", {
      placeholder: tr("Search voices"),
      "aria-label": tr("Search voices"),
    });
    const draw = () => {
      const query = find.value.trim().toLowerCase();
      const shown = (voiceModelOf(model)?.voices || [])
        .map((value) => ({ value, ...aboutVoice(value, model) }))
        .filter(({ value, title, detail = "" }) =>
          [value, title, detail].join(" ").toLowerCase().includes(query),
        )
        .sort((a, b) => (b.value === chosen) - (a.value === chosen));
      list.replaceChildren(
        shown.length
          ? choices(tr("Voice"), shown, chosen, pick)
          : tip(tr("Nothing found. Try another name.")),
      );
    };
    find.oninput = draw;
    if (voiceModelLists[service]) draw();
    else
      loadModels("voiceModels", service, { find, list }, (models) => {
        voiceModelLists[service] = models;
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
  // One service that hears or speaks, next to the AI.
  key() {
    const { service: id, back, choice } = keyFor;
    const { name, keyPage, hears, speaks } = voiceServices.find(
      (s) => s.id === id,
    );
    const { saved } = prefs.credentials[id];
    const field = h("input.find", {
      type: "password",
      "aria-label": tr("API key"),
      placeholder: hasKey(id) ? tr("Paste a new key") : tr("Paste a key"),
      autocomplete: "off",
      spellcheck: "false",
    });
    const change = (value) => async () => {
      if (save.disabled) return;
      save.disabled = true;
      if (value) save.textContent = tr("Checking…");
      try {
        applyPrefs(await sky.invoke("voiceKey", id, value && field.value));
        delete voiceModelLists[id];
        if (value && choice)
          await pickVoiceModel(choice.option, choice.id, back);
        if (page === "key") go(back);
      } finally {
        save.disabled = false;
        save.textContent = tr("Save key");
      }
    };
    const save = btn("pri", tr("Save key"), () => {
      if (field.value.trim()) quietly(change(true))();
      else field.focus();
    });
    field.onkeydown = (event) => {
      if (event.key === "Enter") save.click();
    };
    return [
      h("b.sh", null, name),
      h(
        "p.sp2",
        null,
        tr(
          hears
            ? "It turns your voice into text. Your voice goes to {service}, which may charge for it."
            : speaks
              ? "It says replies out loud. What Opensky says goes to {service}, which may charge for it."
              : "Its models can turn your voice into text or say replies. OpenRouter charges for them.",
          { service: name },
        ),
      ),
      field,
      two(
        btn(
          "sec",
          tr("Get a key"),
          quietly(() => sky.invoke("openLink", keyPage)),
        ),
        save,
      ),
      safe(
        tr(
          "Encrypted on {computer}. Only ever sent to {service}, never to Opensky.",
          { computer: here(), service: name },
        ),
      ),
      hasKey(id) && tip(keyStatus(id)),
      saved && two(btn("sec", tr("Remove key"), () => quietly(change(""))())),
    ];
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
      section("memory", tr("Memory"), memoryStatus()),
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
  memory() {
    const { on, learns, notes, recent } = prefs.memory;
    const act = (action, value) =>
      quietly(async () => {
        applyPrefs(await sky.invoke("memory", action, value));
      });
    if (forgetting)
      return [
        h("b.sh", null, tr("Forget everything?")),
        h(
          "p.sp2",
          null,
          tr(
            "Opensky forgets all notes and earlier requests. You can’t undo this.",
          ),
        ),
        two(
          btn("sec", tr("Cancel"), () => {
            forgetting = false;
            applyPrefs(prefs);
          }),
          btn("pri", tr("Forget everything"), () => {
            forgetting = false;
            act("clear")();
          }),
        ),
      ];
    const service = tr(serviceName(prefs.provider));
    const field = h("input.find", {
      "aria-label": tr("Something to remember"),
      placeholder: tr("For example: my name is Sam"),
      maxlength: 200,
      dir: "auto",
      onkeydown: (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        add();
      },
    });
    const add = quietly(async () => {
      const text = field.value.trim();
      if (!text) return;
      const next = await sky.invoke("memory", "add", text);
      field.value = "";
      applyPrefs(next);
      $("settings").querySelector("input.find")?.focus();
    });
    return [
      toggles(
        tr("Remember things"),
        !on
          ? tr("Off. Nothing new is saved, and nothing here is sent.")
          : learns
            ? tr(
                "Your name, your accounts and what worked. Saved on {computer}.",
                {
                  computer: here(),
                },
              )
            : tr("{service} can use these notes, but can’t add any.", {
                service,
              }),
        on,
        attempt((value) => set("remember", value)),
      ),
      ...notes.map(({ id, text }) =>
        row(
          h("bdi", null, text),
          "",
          round(
            "",
            tr("Forget: {note}", { note: text }),
            "close",
            act("forget", id),
          ),
        ),
      ),
      recent > 0 &&
        row(
          tr("Earlier requests"),
          tr("The last {count}, in a few words", { count: recent }),
          "",
        ),
      on && field,
      on && two(btn("sec", tr("Add"), add)),
      on &&
        tip(
          tr(
            "Sent to {service} with your requests. Don’t put passwords here.",
            {
              service,
            },
          ),
        ),
      (notes.length > 0 || recent > 0) &&
        two(
          btn("sec", tr("Forget everything"), () => {
            forgetting = true;
            applyPrefs(prefs);
          }),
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
  memory: ["Memory", "more"],
  updates: ["Updates", "more"],
};

// Forgetting everything can't be undone, so it asks once more.
let forgetting = false;
const noteField = () => $("settings").querySelector("input.find");
const memoryStatus = () => {
  const { on, notes } = prefs.memory;
  if (!on) return tr("Off");
  if (!notes.length) return tr("Nothing saved yet");
  return notes.length === 1
    ? tr("1 note")
    : tr("{count} notes", { count: notes.length });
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
  forgetting = false;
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
  // A key page needs to know whose key it’s about.
  go(Object.hasOwn(pages, next) && next !== "key" ? next : "main");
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
    ["instructions", "models", "language", "key"].includes(page)
  )
    return;
  // Somebody is still writing a note.
  if (page === "memory" && !forgetting && noteField()?.value) return;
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
  if (page === "memory" && noteField()?.value) return;
  if (page === "access" && accessRows().some((r) => r.off)) return;
  // They get the key in the browser and come back with it.
  if (page === "key") return;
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
    // A login launch stays quiet: no microphone, screen or AI process
    // until the bar is opened and the person asks.
    if (
      !saved.wayland &&
      !saved.startedAtLogin &&
      saved.onboarded &&
      !saved.autoListen &&
      hasPlan(saved.provider)
    )
      sky.send("warm");
    settled = true;
    offer();
    await listenOnOpen();
  })
  .catch(fail);
