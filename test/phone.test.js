const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket, WebSocketServer } = require("ws");
const { Phones, readPhones, writePhones } = require("../app/phone/phones");
const { mqtt, addresses, Nearby } = require("../app/phone/meeting");
const { seal, text } = require("../app/phone/seal");
const { TestPhone } = require("./helpers/phone");

// Only on this computer. No test reaches a real relay or the network.
class Here extends Nearby {
  listen() {
    const { listen } = require("node:net").Server.prototype;
    const { createServer } = require("node:http");
    const { promise, resolve } = Promise.withResolvers();
    const server = createServer();
    const sockets = new WebSocketServer({
      server,
      verifyClient: ({ req }) => !req.headers.origin,
    });
    sockets.on("connection", (socket) => this.accept(socket));
    listen.call(server, 0, "127.0.0.1", () => {
      this.server = server;
      this.sockets = sockets;
      resolve(server.address().port);
    });
    return promise;
  }
}
function setup(t, options = {}) {
  let time = 1000;
  const log = { link: [], heard: [], ended: [], saved: [], connected: [] };
  const phones = new Phones({
    name: "Laptop",
    save: (list) => log.saved.push(list),
    link: (m) => log.link.push(m),
    heard: (m) => log.heard.push(m),
    connected: (phone) => log.connected.push(phone.name),
    ended: (phone, why, linked) => log.ended.push({ why, linked }),
    relays: [],
    Nearby: Here,
    addresses: () => ["127.0.0.1"],
    now: () => time,
    ...options,
  });
  t.after(() => phones.close());
  return { phones, log, later: (ms) => (time += ms) };
}
const portOf = (code) => JSON.parse(Buffer.from(code.slice(9), "base64url")).p;
async function near(t, port, phone) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  t.after(() => socket.terminate());
  await once(socket, "open");
  socket.on("message", (data) => phone.receive(JSON.parse(data)));
  return (envelope) => socket.send(JSON.stringify(envelope));
}
async function paired(t, options) {
  const all = setup(t, options);
  const { phones } = all;
  await phones.invite();
  const { code } = phones.state();
  const phone = new TestPhone();
  const send = await near(t, portOf(code), phone);
  phone.scan(code, send);
  await phone.until("wait");
  const { digits } = phones.state().guest;
  assert.equal(digits, phone.digits);
  phones.answer(true);
  const device = await phone.until("paired");
  phone.use(device);
  const hello = phone.hello();
  await phone.until("visit");
  await phone.until("pong");
  return { ...all, phone, code, device, hello, send };
}
async function linked(t, options) {
  const all = await paired(t, options);
  all.phone.say({ t: "call" });
  await until(() => all.log.link.length);
  const { call } = all.log.link[0];
  all.phones.fromBar({ t: "up", call });
  const direct = (m) =>
    all.phones.fromBar({
      t: "data",
      call,
      data: JSON.stringify(all.phone.sealed("d", m)),
    });
  const said = () =>
    all.log.link
      .filter((m) => m.t === "data")
      .map(({ data }) => {
        all.phone.receive(JSON.parse(data));
        return all.phone.got.at(-1);
      });
  return { ...all, call, direct, said };
}
async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("It never happened.");
}

test("a phone gets in only after a click on this computer", async (t) => {
  const { phones, log } = setup(t);
  await phones.invite();
  const { code } = phones.state();
  const phone = new TestPhone("Galaxy\u202e S24");
  phone.scan(code, await near(t, portOf(code), phone));
  await phone.until("wait");
  assert.equal(phones.state().guest.name, "Galaxy S24");
  assert.deepEqual(log.saved, []);
  // Somebody else with a picture of the code comes too late.
  const second = new TestPhone("Other");
  second.scan(code, await near(t, portOf(code), second));
  await assert.rejects(second.until("wait", 80));
  phones.answer(false);
  await phone.until("refused");
  assert.deepEqual(log.saved, []);
  assert.deepEqual(phones.state().phones, []);
});

test("the code works once and ends by itself", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { phones } = setup(t);
  await phones.invite();
  assert.ok(phones.state().code);
  t.mock.timers.tick(2 * 60 * 1000);
  assert.equal(phones.state().code, undefined);
});

test("a paired phone comes back, and an old message doesn’t", async (t) => {
  const { phones, phone, log, hello, send, later } = await paired(t);
  assert.equal(phones.state().phones[0].there, true);
  // Replaying what somebody recorded starts nothing.
  const call = phone.say({ t: "call" });
  await until(() => log.link.length);
  phones.hangUp();
  const before = log.link.length;
  send(call);
  send(hello);
  send(call);
  phone.say({ t: "ping" });
  await phone.until("pong");
  assert.equal(log.link.length, before);
  // Nor does a message with another key.
  const fake = seal(
    Buffer.alloc(32),
    { room: phone.room, from: "p", kind: "s" },
    { i: 99, m: { t: "call" } },
  );
  send(fake);
  phone.say({ t: "ping" });
  await phone.until("pong");
  assert.equal(log.link.length, before);
  later(30000);
  assert.equal(phones.state().phones[0].there, false);
  assert.throws(() => phones.call(phones.phones[0].id), /Open Opensky/);
});

test("web pages can’t reach the phone connection", async (t) => {
  const { phones } = setup(t);
  await phones.invite();
  const socket = new WebSocket(
    `ws://127.0.0.1:${portOf(phones.state().code)}`,
    { origin: "https://example.com" },
  );
  const [error] = await once(socket, "error");
  assert.match(error.message, /401/);
});

test("only the phone itself can answer a question", async (t) => {
  const { phones, phone, call, direct, said, later } = await linked(t);
  const answers = [];
  const ask = (allow) =>
    phones.ask({ title: "Send this?", no: "No", yes: "Allow", allow }, (yes) =>
      answers.push(yes),
    );
  ask(true);
  const { id } = said().findLast((m) => m.t === "ask");
  // The bar, or anyone on the way, can't write one.
  phones.fromBar({ t: "answer", call, id, yes: true });
  phones.fromBar({
    t: "data",
    call,
    data: JSON.stringify({ t: "answer", id, yes: true }),
  });
  assert.deepEqual(answers, []);
  // Neither can a touch that was meant for something else.
  direct({ t: "answer", id, yes: true });
  assert.deepEqual(answers, []);
  later(500);
  direct({ t: "answer", id: "other", yes: true });
  assert.deepEqual(answers, []);
  const data = JSON.stringify(
    phone.sealed("d", { t: "answer", id, yes: true }),
  );
  phones.fromBar({ t: "data", call, data });
  assert.deepEqual(answers, [true]);
  phones.closeQuestion();
  phones.fromBar({ t: "data", call, data });
  assert.deepEqual(answers, [true]);
});

test("the phone sees the button of a pause and can only name it", async (t) => {
  const { phones, log, call, direct, said } = await linked(t);
  const pause = { t: "state", call, mode: "paused", said: "Paused." };
  phones.fromBar({ ...pause, carry: "Carry on" });
  assert.equal(said().at(-1).carry, "Carry on");
  phones.fromBar({ ...pause, mode: "working" });
  assert.equal(said().at(-1).carry, "");
  direct({ t: "carry", text: "delete everything" });
  assert.equal(log.heard.at(-1).t, "carry");
  // The bar, or anyone on the way, can't write one.
  const before = log.heard.length;
  phones.fromBar({ t: "carry", call });
  phones.fromBar({ t: "data", call, data: JSON.stringify({ t: "carry" }) });
  assert.equal(log.heard.length, before);
});

test("paying and deleting can only be refused on the phone", async (t) => {
  const { phones, direct, said, later } = await linked(t);
  const answers = [];
  const question = { title: "Pay for this?", allow: false };
  phones.ask(question, (yes) => answers.push(yes));
  const { id } = said().findLast((m) => m.t === "ask");
  later(1000);
  direct({ t: "answer", id, yes: true });
  assert.deepEqual(answers, []);
  direct({ t: "answer", id, yes: false });
  assert.deepEqual(answers, [false]);
});

test("losing the phone ends the call and closes its question", async (t) => {
  const { phones, log, call, direct } = await linked(t);
  phones.ask({ title: "Send this?", allow: true }, () => assert.fail());
  phones.fromBar({ t: "down", call });
  assert.deepEqual(log.ended, [{ why: "lost", linked: true }]);
  assert.equal(phones.linked, undefined);
  direct({ t: "stop" });
  assert.deepEqual(log.heard, []);
  assert.equal(log.link.at(-1).t, "stop");
});

test("removing a phone forgets its key", async (t) => {
  const { phones, phone, log, send } = await linked(t);
  phones.remove(phones.phones[0].id);
  await phone.until("removed");
  assert.deepEqual(log.saved.at(-1), []);
  assert.equal(log.ended[0].why, "removed");
  phone.hello();
  await assert.rejects(phone.until("visit", 80));
  assert.ok(send);
});

test("a phone somewhere else comes through a relay that can’t read it", async (t) => {
  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => {
    for (const client of relay.clients) client.terminate();
    relay.close();
  });
  await once(relay, "listening");
  const seen = [];
  const rooms = new Map();
  relay.on("connection", (socket) =>
    socket.on("message", (data) => {
      const { type, body } = mqtt.take(data);
      if (type === 0x10) socket.send(Buffer.from([0x20, 2, 0, 0]));
      if (type === 0x82)
        rooms.set(body.toString("utf8", 4, body.length - 1), socket);
      if (type !== 0x30) return;
      seen.push(data.toString("utf8"));
      rooms.get(mqtt.message(type, body).topic)?.send(data);
    }),
  );
  const address = `ws://127.0.0.1:${relay.address().port}`;
  const { phones } = setup(t, { relays: [address] });
  await phones.invite();
  const { code } = phones.state();
  const { r, s } = JSON.parse(Buffer.from(code.slice(9), "base64url"));
  assert.deepEqual(r, [address]);
  await until(() => rooms.size);
  const phone = new TestPhone("Far away");
  const socket = new WebSocket(address);
  t.after(() => socket.terminate());
  await once(socket, "open");
  socket.send(mqtt.connect("phone"));
  socket.on("message", (data) => {
    const { type, body } = mqtt.take(data);
    if (type === 0x30) phone.receive(JSON.parse(mqtt.message(type, body).data));
  });
  const { roomOf, bytes } = require("../app/phone/seal");
  const name = (to) => `opensky/v1/${roomOf(bytes(s))}/${to}`;
  socket.send(mqtt.subscribe(1, name("p")));
  await until(() => rooms.size === 2);
  phone.scan(code, (m) =>
    socket.send(mqtt.publish(name("c"), JSON.stringify(m))),
  );
  await phone.until("wait");
  phones.answer(true);
  const { key } = await phone.until("paired");
  assert.ok(seen.length >= 3);
  for (const data of seen)
    for (const secret of [s, key, "Far away", "Laptop", "paired"])
      assert.ok(!data.includes(secret));
});

test("nothing listens or connects without a phone", async (t) => {
  let opened = 0;
  const { phones } = setup(t, {
    relays: ["wss://relay.example"],
    openSocket: () => {
      opened++;
      const socket = new (require("node:events"))();
      socket.terminate = () => socket.emit("close");
      return socket;
    },
  });
  await phones.listen();
  assert.equal(opened, 0);
  assert.equal(phones.nearby.server, undefined);
  await phones.invite();
  assert.equal(opened, 1);
  assert.ok(phones.nearby.server);
  phones.uninvite();
  await until(() => !phones.nearby.server);
});

test("keys are kept only in the system key store", () => {
  const list = [{ id: "a", name: "Pixel", key: Buffer.alloc(32, 7) }];
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from([...value].reverse().join("")),
    decryptString: (value) => [...value.toString()].reverse().join(""),
  };
  const saved = writePhones(list, storage);
  assert.ok(!JSON.stringify(saved).includes(text(list[0].key)));
  assert.deepEqual(readPhones(saved, storage), list);
  assert.deepEqual(readPhones([{ id: "b", secret: "x" }], storage), []);
  assert.throws(
    () => writePhones(list, { ...storage, isEncryptionAvailable: () => false }),
    /key store/,
  );
});

test("the usual network comes first, and public addresses stay out", () => {
  const at = (address, more) => [
    { family: "IPv4", internal: false, address, ...more },
  ];
  assert.deepEqual(
    addresses({
      "vEthernet (WSL)": at("172.20.0.1"),
      "Wi-Fi": at("192.168.1.20"),
      Loopback: at("127.0.0.1", { internal: true }),
      Modem: at("8.8.8.8"),
    }),
    ["192.168.1.20", "172.20.0.1"],
  );
});

test("a packet can arrive in pieces", () => {
  const data = mqtt.publish("a/b", "x".repeat(300));
  assert.equal(mqtt.take(data.subarray(0, 40)), undefined);
  const { type, body, rest } = mqtt.take(Buffer.concat([data, data]));
  assert.equal(rest.length, data.length);
  assert.equal(mqtt.message(type, body).data.length, 300);
});

test("a dropped offer comes again until the phone answers once", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { phones, phone, log } = await paired(t);
  phone.say({ t: "call" });
  await until(() => log.link.length);
  const { call } = log.link[0];
  phones.fromBar({ t: "offer", call, sdp: "mine" });
  const first = await phone.until("offer");
  assert.equal(first.call, call);
  t.mock.timers.tick(4000);
  assert.deepEqual(await phone.until("offer"), first);
  phone.say({ t: "answer", call: call - 1, sdp: "an old call" });
  phone.say({ t: "answer", call, sdp: "yours" });
  phone.say({ t: "answer", call, sdp: "yours" });
  phone.say({ t: "ping" });
  await phone.until("pong");
  const answers = log.link.filter((m) => m.t === "answer");
  assert.deepEqual(answers, [{ t: "answer", call, sdp: "yours" }]);
  t.mock.timers.tick(20000);
  await assert.rejects(phone.until("offer", 80));
});

test("a phone that can’t connect says why, in plain words", async (t) => {
  const why = [];
  const { phone, log } = await paired(t, { log: (text) => why.push(text) });
  phone.say({ t: "call" });
  await until(() => log.link.length);
  phone.say({ t: "failed", why: "No sound\u001b[31m\n" + "x".repeat(900) });
  await until(() => log.ended.length);
  assert.deepEqual(log.ended, [{ why: "lost", linked: false }]);
  assert.match(why[0], /^the phone says: No sound \[31m x+$/);
  assert.ok(why[0].length < 330);
});

test("a late message from the relay counts once and changes no way", async (t) => {
  const { phones, phone, log } = await paired(t);
  const [known] = phones.phones;
  const wifi = known.route;
  const relay = { near: false, send: () => {} };
  const call = phone.sealed("s", { t: "call" });
  phone.say({ t: "ping" });
  await phone.until("pong");
  assert.equal(phones.receive(call, relay), true);
  assert.equal(log.link.length, 1);
  assert.equal(known.route, wifi);
  assert.equal(phones.receive(call, relay), false);
  for (let i = 0; i < 64; i++) phone.sealed("s", { t: "ping" });
  const old = phone.sealed("s", { t: "ping" });
  for (let i = 0; i < 64; i++) phone.sealed("s", { t: "ping" });
  phones.receive(phone.sealed("s", { t: "ping" }), wifi);
  assert.equal(phones.receive(old, relay), false);
});

test("the offer brings its addresses in one message", async () => {
  const { PhoneLink } = require("../app/phone-link");
  const sent = [];
  let pc;
  const channel = {};
  const link = new PhoneLink({
    send: (m) => sent.push(m),
    peer: () =>
      (pc = {
        addTransceiver: () => ({ sender: { replaceTrack: async () => {} } }),
        createDataChannel: () => channel,
        createOffer: async () => ({}),
        async setLocalDescription() {
          this.localDescription = { sdp: "addresses" };
        },
        close: () => {},
      }),
  });
  const candidate = { toJSON: () => ({ candidate: "one" }) };
  const started = link.start({ call: 7, ice: [] });
  pc.onicecandidate({ candidate });
  await new Promise(setImmediate);
  assert.deepEqual(sent, []);
  pc.onicecandidate({ candidate: null });
  await started;
  assert.deepEqual(sent, [{ t: "offer", sdp: "addresses", call: 7 }]);
  // One that turns up later still goes out.
  pc.onicecandidate({ candidate });
  assert.equal(sent[1].t, "ice");
  link.stop();
});

const turnKey = {
  OPENSKY_CLOUDFLARE_TURN_ID: "0123456789abcdef0123456789abcdef",
  OPENSKY_CLOUDFLARE_TURN_SECRET: "k1-synthetic-secret-for-tests",
};
const fromCloudflare = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
        "turn:elsewhere.example:3478?transport=udp",
      ],
      username: "one call",
      credential: "for a day",
    },
  ],
};
test("Cloudflare gives a password for each call and nobody sees the secret", async (t) => {
  const { iceServers } = require("../app/phone/setup");
  const asked = [];
  const ice = iceServers(turnKey, async (url, options) => {
    asked.push({ url, ...options });
    return Response.json(fromCloudflare, { status: 201 });
  });
  const { phones, phone, log } = await paired(t, { ice });
  phone.say({ t: "call" });
  await until(() => log.link.length);
  const { call, ice: given } = log.link[0];
  assert.deepEqual(given.at(-1), {
    urls: [
      "turn:turn.cloudflare.com:3478?transport=udp",
      "turns:turn.cloudflare.com:443?transport=tcp",
    ],
    username: "one call",
    credential: "for a day",
  });
  phones.fromBar({ t: "offer", call, sdp: "mine" });
  assert.deepEqual((await phone.until("offer")).ice, given);
  assert.ok(!JSON.stringify(log).includes("synthetic"));
  assert.equal(asked.length, 1);
  assert.match(asked[0].url, /^https:\/\/rtc\.live\.cloudflare\.com\/v1\//);
  assert.equal(asked[0].redirect, "error");
});

test("without an answer from Cloudflare, a direct way is still tried", async (t) => {
  const { iceServers } = require("../app/phone/setup");
  const warned = t.mock.method(console, "warn", () => {});
  const usual = iceServers({});
  assert.ok(Array.isArray(usual));
  for (const answer of [
    async () => new Response("", { status: 403 }),
    async () => Response.json({ iceServers: [] }),
    async () => Response.json({}),
    async () => Promise.reject(Error("offline")),
  ])
    assert.deepEqual(await iceServers(turnKey, answer)(), usual);
  assert.equal(warned.mock.callCount(), 4);
  assert.ok(!JSON.stringify(warned.mock.calls).includes("synthetic"));
  const half = { ...turnKey, OPENSKY_CLOUDFLARE_TURN_SECRET: "" };
  assert.deepEqual(iceServers(half), usual);
});

test("hanging up while Cloudflare is asked starts no call", async (t) => {
  const asked = Promise.withResolvers();
  const { phones, phone, log } = await paired(t, { ice: () => asked.promise });
  phone.say({ t: "call" });
  await until(() => phones.active);
  phones.hangUp();
  asked.resolve([]);
  await new Promise(setImmediate);
  assert.ok(!log.link.some((m) => m.t === "start"));
});

test("other programs don’t get the TURN passwords", () => {
  const { takeProviderEnvironment } = require("../app/providers");
  const env = { ...turnKey, opensky_turn_password: "secret", PATH: "x" };
  const taken = takeProviderEnvironment(env);
  assert.deepEqual(Object.keys(env), ["OPENSKY_CLOUDFLARE_TURN_ID", "PATH"]);
  assert.equal(
    taken.OPENSKY_CLOUDFLARE_TURN_SECRET,
    turnKey.OPENSKY_CLOUDFLARE_TURN_SECRET,
  );
});
