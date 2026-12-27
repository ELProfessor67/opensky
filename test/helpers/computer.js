// The computer's side for the tests of the Android app. It only listens on this
// computer. `far` leaves its address out, so the phone needs the relay.
const { once } = require("node:events");
const readline = require("node:readline");
const { WebSocketServer } = require("ws");
const { Phones } = require("../../app/phone/phones");
const { mqtt, Nearby } = require("../../app/phone/meeting");
const { qrRows } = require("../../app/phone/setup");

// “late” begins without this network, so the phone comes through the relay.
let held;
class Here extends Nearby {
  async listen() {
    if (process.argv[2] === "late" && !held) {
      const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
      await once(server, "listening");
      held = server.address().port;
      await new Promise((resolve) => server.close(resolve));
      return held;
    }
    if (held) {
      this.sockets = new WebSocketServer({ port: held, host: "127.0.0.1" });
      this.sockets.on("connection", (socket) => this.accept(socket));
      return held;
    }
    this.sockets = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    this.sockets.on("connection", (socket) => this.accept(socket));
    await once(this.sockets, "listening");
    return this.sockets.address().port;
  }
}
// As much of a relay as both sides use.
async function relay() {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const rooms = new Map();
  server.on("connection", (socket) =>
    socket.on("message", (data) => {
      const { type, body } = mqtt.take(data);
      if (type === 0x10) socket.send(Buffer.from([0x20, 2, 0, 0]));
      if (type === 0x82) {
        rooms.set(body.toString("utf8", 4, body.length - 1), socket);
        socket.send(Buffer.from([0x90, 3, body[0], body[1], 0]));
      }
      if (type === 0x30) rooms.get(mqtt.message(type, body).topic)?.send(data);
    }),
  );
  await once(server, "listening");
  return `ws://127.0.0.1:${server.address().port}`;
}
async function start(far) {
  const say = (word, value = "") => console.log(word + " " + value);
  const phones = new Phones({
    name: "Laptop",
    save: () => {},
    relays: [await relay()],
    Nearby: Here,
    addresses: () => (far ? [] : ["127.0.0.1"]),
    link: (m) => {
      if (m.t === "start")
        phones.fromBar({ t: "offer", call: m.call, sdp: "computer’s" });
      if (m.t === "answer") {
        say("answer", m.sdp);
        phones.fromBar({ t: "up", call: m.call });
      }
      if (m.t === "data") say("data", m.data);
    },
    connected: (phone) => say("connected", phone.name),
    heard: (m) => say("heard", m.t),
    ended: (_, why) => say("ended", why),
  });
  const { receive } = phones;
  phones.receive = (envelope, route) => {
    say("way", route.near ? "near" : "far");
    return receive.call(phones, envelope, route);
  };
  await phones.invite();
  const { code } = phones.state();
  say("code", code);
  say("rows", qrRows(code).join());
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const at = line.indexOf(" ");
    const [word, value] = [line.slice(0, at), line.slice(at + 1)];
    if (word === "digits") {
      const same = phones.state().guest?.digits === value;
      phones.answer(same);
    } else if (word === "lan") phones.nearby.listen();
    else if (word === "data")
      phones.fromBar({ t: "data", call: phones.active?.call, data: value });
    else if (word === "ask")
      phones.ask({ title: value, allow: false }, (yes) =>
        say("answered", String(yes)),
      );
  }
  process.exit();
}
start(process.argv[2] === "far");
