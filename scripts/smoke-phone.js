// A made-up phone connects to the real app on this computer. Its microphone is
// a tone, and the screen it watches is a drawing. Nothing leaves the computer.
const { BrowserWindow, nativeImage } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { WebSocket } = require("ws");
const { TestPhone } = require("../test/helpers/phone");

module.exports = async function checkPhone({
  phones,
  bar,
  run,
  check,
  open,
  row,
  until,
  onlyHere,
  answering,
  saved,
}) {
  const originalFetch = global.fetch;
  const voiceBefore = saved().voice !== false;
  const heard = [];
  // What the phone's owner says next, what the AI answers and what it was asked.
  const words = [];
  const answers = [];
  const asked = [];
  global.fetch = async (address, options) => {
    if (String(address).endsWith("/audio/transcriptions")) {
      heard.push(JSON.parse(options.body));
      return Response.json({
        text: words.shift() ?? "What changed in my budget?",
      });
    }
    if (answers.length && String(address).endsWith("/chat/completions")) {
      const { content } = JSON.parse(options.body).messages.at(-1);
      asked.push(
        content.find?.((part) => part.type === "text").text ?? content,
      );
      return Response.json({
        choices: [{ message: { content: answers.shift() } }],
      });
    }
    return onlyHere(originalFetch)(address, options);
  };
  const picture = async (name) => {
    if (!process.env.SKY_TEST_IMAGES) return;
    await wait(500);
    fs.writeFileSync(
      path.join(process.env.SKY_TEST_IMAGES, name + ".png"),
      (await bar.webContents.capturePage()).toPNG(),
    );
  };
  const press = (label) =>
    run(
      `[...$("settings").querySelectorAll(".btn")].find((b) => b.textContent === ${JSON.stringify(label)}).click()`,
    );
  const handset = new BrowserWindow({
    show: false,
    webPreferences: {
      partition: "smoke-phone",
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  const inPhone = (code) => handset.webContents.executeJavaScript(code, true);
  const phone = new TestPhone("Pixel 9");
  let socket;
  try {
    await handset.loadURL("data:text/html,<title>Phone</title>");
    await inPhone(`(${handsetPage})()`);
    await run(`sky.invoke("set", "voice", true);
      sky.invoke("set", "routerSpeech", "openai/gpt-4o-mini-transcribe");
      window.microphones = 0;
      window.ownMicrophone = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async () => { microphones++; throw Error("The phone is the microphone."); };
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width: 1920, height: 1080 });
      const paint = canvas.getContext("2d");
      let at = 0;
      window.painting = setInterval(() => {
        paint.fillStyle = "white"; paint.fillRect(0, 0, 1920, 1080);
        paint.fillStyle = "blue"; paint.fillRect(at = (at + 12) % 1700, 300, 200, 200);
      }, 1000 / 60);
      phoneLink.share = async () => canvas.captureStream(30);
      true`);

    await open("phone");
    await press("Add a phone");
    await check('!!$("settings").querySelector(".qr path")');
    await picture("phone-code");
    const { code } = phones.now.state();
    const { p, r } = JSON.parse(Buffer.from(code.slice(9), "base64url"));
    assert.deepEqual(r, []);
    socket = new WebSocket(`ws://127.0.0.1:${p}`);
    await new Promise((resolve) => socket.once("open", resolve));
    socket.on("message", (data) => phone.receive(JSON.parse(data)));
    const send = (envelope) => socket.send(JSON.stringify(envelope));
    phone.scan(code, send);
    await phone.until("wait");
    await check(
      `$("settings").innerText.includes("Let Pixel 9 use this computer?") && $("settings").innerText.includes("${phone.digits}")`,
    );
    await picture("phone-allow");
    // A phone isn't let in by itself, and a page can't say yes for the person.
    assert.equal(saved().phones, undefined);
    await press("Allow");
    phone.use(await phone.until("paired"));
    phone.hello();
    await phone.until("pong");
    await check(`${row("Pixel 9")}?.textContent.includes("Ready")`);
    assert.equal(saved().phones.length, 1);
    assert(!JSON.stringify(saved()).includes(phone.key.toString("base64url")));
    await picture("phone-list");

    // A click on this computer connects, and the phone answers by itself.
    const carry = async () => {
      const offer = await phone.until("offer");
      assert(offer.sdp.includes("a=candidate"), "The offer has no address");
      assert(!offer.sdp.includes(".local"), "Android can’t find .local names");
      phone.say({
        t: "answer",
        sdp: await inPhone(`answer(${JSON.stringify(offer.sdp)})`),
      });
      for (;;) {
        const { c } = await phone.until("ice", 1500).catch(() => ({}));
        if (!c) return;
        assert(
          !c.candidate.includes(".local"),
          "Android can’t find " + c.candidate,
        );
        await inPhone(`pc.addIceCandidate(${JSON.stringify(c)})`);
      }
    };
    const direct = async () => {
      for (const text of await inPhone("got.splice(0)"))
        phone.receive(JSON.parse(text));
    };
    const message = async (t, fits = () => true) => {
      let found;
      await until(
        async () => {
          await direct();
          const at = phone.got.findIndex((m) => m.t === t && fits(m));
          if (at >= 0) [found] = phone.got.splice(at, 1);
          return found;
        },
        `the phone to get “${t}”`,
        10,
      );
      return found;
    };
    const say = (m) =>
      inPhone(
        `data.send(${JSON.stringify(JSON.stringify(phone.sealed("d", m)))})`,
      );
    await run(`${row("Pixel 9")}.click()`);
    const carried = carry();
    await message("hello");

    // It listens to the phone and never opens this computer's microphone.
    await check('voice && mode === "listening" && audioReady');
    await message("state", (m) => m.mode === "listening" && m.voice);
    await picture("phone-listening");
    answering.text = "You’re $205 over this month, mostly on groceries.";
    await inPhone("speakUp(0.4)");
    await wait(1500);
    await inPhone("speakUp(0)");
    await message("state", (m) => m.reply.includes("$205"));
    assert.equal(heard.length, 1);
    assert.equal(await run("microphones"), 0);
    await carried;

    // A pause shows its button on the phone, and the phone's microphone stays on.
    answering.text = "";
    const speak = async (text) => {
      words.push(text);
      const before = heard.length;
      await inPhone("speakUp(0.4)");
      await wait(1500);
      await inPhone("speakUp(0)");
      await until(() => heard.length > before, "the words from the phone", 10);
    };
    const pauses = () =>
      message("state", (m) => m.carry === "Carry on" && m.voice);
    const task = "Put my screenshots in a folder";
    const again =
      "Carry on with this request. Part of it may already be done, so look at the screen first: " +
      task;
    answers.push("Paused · You took control");
    await speak(task);
    await pauses();
    assert.equal(await run("mode"), "paused");
    await check('$("words").scrollWidth <= $("words").clientWidth');
    assert.match(asked[0], new RegExp(task));
    await picture("phone-paused");
    // A touch on the phone presses the button of the bar.
    answers.push("Paused · The target changed. Ask again.");
    await say({ t: "carry" });
    await until(() => asked.length === 2, "the request to go on by touch");
    assert(asked[1].includes(again), asked[1]);
    await pauses();
    assert.equal(await run('$("sheet").dataset.kind'), "notice");
    // A cough doesn't take the pause away, and “carry on” out loud goes on.
    await speak("");
    await pauses();
    answers.push("Paused · You took control");
    await speak("Carry on.");
    await until(() => asked.length === 3, "the request to go on by voice");
    assert(asked[2].includes(again), asked[2]);
    await pauses();
    // Stop ends the pause, so a late touch finds nothing to press.
    await say({ t: "stop" });
    await message("state", (m) => !m.carry && !m.voice && m.mode === "idle");
    await say({ t: "carry" });
    await wait(500);
    assert.equal(asked.length, 3);
    assert.equal(await run("!voice && !busy && microphones === 0"), true);
    console.log("Carrying on from a phone by touch and by voice passed");

    // Its voice comes out of the phone and not of this computer.
    assert(
      await run(
        "speaker.output(new AudioContext()) instanceof MediaStreamAudioDestinationNode",
      ),
    );
    await run(`{
      const context = new AudioContext();
      const source = context.createOscillator();
      const volume = context.createGain();
      volume.gain.value = 0.3;
      source.connect(volume).connect(phoneLink.output(context));
      source.start();
      setTimeout(() => context.close(), 1500);
    } true`);
    await until(
      async () => (await inPhone("level()")) > 0.02,
      "sound on the phone",
    );

    // The live screen.
    await say({ t: "screen", on: true });
    await message("watching", (m) => m.on);
    await wait(1500);
    const before = await inPhone("frames()");
    await wait(2000);
    const after = await inPhone("frames()");
    const rate =
      (after.decoded - before.decoded) / ((after.at - before.at) / 1000);
    console.log(
      `Phone screen: ${after.width}x${after.height}, ${rate.toFixed(1)} frames a second, ${after.codec}`,
    );
    // A shared test machine can be too busy for all 30.
    assert(rate > (process.env.CI ? 5 : 20), "The screen isn’t smooth");
    await open("phone");
    await check('$("settings").innerText.includes("Watching now")');
    await picture("phone-connected");
    await run('sky.invoke("set", "phoneScreen", false)');
    await message("watching", (m) => !m.on);
    assert.equal(await run("!phoneLink.now.picture"), true);
    await run('sky.invoke("set", "phoneScreen", true); closeSettings()');

    // The same question on both. Whoever answers first decides.
    const { approve } = require("../app/controls/review");
    const frame = nativeImage
      .createFromBitmap(Buffer.alloc(320 * 140 * 4, 255), {
        width: 320,
        height: 140,
      })
      .toDataURL();
    const ask = (hand) =>
      approve(
        {
          frame,
          step: { action: "click", x: 500, y: 500 },
          item: { name: "Send", number: 2 },
          hand,
          signal: AbortSignal.timeout(10000),
        },
        (text, values) => require("../app/i18n").translate("en", text, values),
        { listen: false, remote: (...all) => phones.now.ask(...all) },
      );
    for (const [hand, yes, result] of [
      [false, true, true],
      [false, false, false],
      [true, false, false],
    ]) {
      const answer = ask(hand);
      const { id, allow, title, picture } = await message("ask");
      assert(title.includes("Send"));
      assert(picture.startsWith("data:image/"));
      assert.equal(allow, !hand);
      await wait(500);
      if (hand) {
        // Paying and deleting need somebody at this computer.
        await say({ t: "answer", id, yes: true });
        await wait(200);
        assert.equal(require("../app/controls/review").reviewing(), true);
      }
      await say({ t: "answer", id, yes });
      assert.equal(await answer, result);
      await message("asked", (m) => m.id === id);
    }

    // Without the phone, this computer's microphone stays off.
    await inPhone("pc.close()");
    await check(
      '$("sheet").innerText.includes("Pixel 9 disconnected") && $("sheet").innerText.includes("microphone here is still off")',
    );
    await picture("phone-lost");
    assert.equal(await run("!voice && microphones === 0"), true);
    await open("phone");
    phones.now.remove(phones.now.phones[0].id);
    await phone.until("removed");
    assert.deepEqual(saved().phones, []);
  } finally {
    global.fetch = originalFetch;
    answering.text = "";
    socket?.terminate();
    handset.destroy();
    await run(`clearInterval(window.painting);
      if (window.ownMicrophone) navigator.mediaDevices.getUserMedia = ownMicrophone;
      delete navigator.mediaDevices.getUserMedia;
      phoneLink.share = (want) => navigator.mediaDevices.getDisplayMedia(want);
      sky.send("stop"); closeSettings(); closeSheet(); refresh(); true`);
    await run('sky.invoke("set", "routerSpeech", "")');
    if (!voiceBefore) await run('sky.invoke("set", "voice", false)');
  }
  console.log("Talking and watching from a phone passed");
};
// Runs in the made-up phone's own page.
function handsetPage() {
  const context = new AudioContext();
  const volume = context.createGain();
  volume.gain.value = 0;
  const source = context.createOscillator();
  const out = context.createMediaStreamDestination();
  source.connect(volume).connect(out);
  source.start();
  window.got = [];
  window.speakUp = (gain) => {
    volume.gain.value = gain;
  };
  window.answer = async (sdp) => {
    window.pc = new RTCPeerConnection();
    pc.ondatachannel = ({ channel }) => {
      window.data = channel;
      channel.onmessage = ({ data }) => got.push(data);
    };
    await pc.setRemoteDescription({ type: "offer", sdp });
    const [voice] = pc.getTransceivers();
    voice.direction = "sendrecv";
    await voice.sender.replaceTrack(out.stream.getAudioTracks()[0]);
    const done = new Promise((resolve) => {
      pc.onicegatheringstatechange = () =>
        pc.iceGatheringState === "complete" && resolve();
    });
    await pc.setLocalDescription(await pc.createAnswer());
    await done;
    const playing = new Audio();
    playing.muted = true;
    playing.srcObject = new MediaStream([voice.receiver.track]);
    playing.play();
    const ears = context.createAnalyser();
    context.createMediaStreamSource(playing.srcObject).connect(ears);
    window.level = () => {
      const wave = new Float32Array(ears.fftSize);
      ears.getFloatTimeDomainData(wave);
      return Math.max(...wave.map(Math.abs));
    };
    return pc.localDescription.sdp;
  };
  const report = async (kind) => {
    const all = [...(await pc.getStats()).values()];
    const found = all.find((s) => s.type === "inbound-rtp" && s.kind === kind);
    return { found, all };
  };
  window.frames = async () => {
    const { found, all } = await report("video");
    return {
      decoded: found?.framesDecoded ?? 0,
      at: found?.timestamp ?? 0,
      width: found?.frameWidth,
      height: found?.frameHeight,
      codec: all.find((s) => s.id === found?.codecId)?.mimeType,
    };
  };
  return true;
}
// The app makes its own list of phones. The test needs to look into it.
module.exports.watch = () => {
  const all = require("../app/phone/phones");
  const seen = {};
  all.Phones = class extends all.Phones {
    constructor(options) {
      super(options);
      seen.now = this;
    }
  };
  return seen;
};
