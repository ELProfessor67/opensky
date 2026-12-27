// A phone made of the same steps as the Android app, for tests.
const crypto = require("node:crypto");
const {
  digits,
  roomOf,
  seal,
  text,
  unseal,
  bytes,
} = require("../../app/phone/seal");

const derive = (secret, salt, use) =>
  Buffer.from(crypto.hkdfSync("sha256", secret, salt, "opensky " + use, 32));

class TestPhone {
  constructor(name = "Test phone") {
    this.name = name;
    this.got = [];
    this.waiting = [];
  }
  // `send(envelope)` carries a message to the computer.
  scan(code, send) {
    const { s, k } = JSON.parse(bytes(code.slice("OPENSKY1:".length)));
    const exchange = crypto.createECDH("prime256v1");
    const pub = text(exchange.generateKeys());
    const secret = bytes(s, 32);
    this.key = derive(
      Buffer.concat([exchange.computeSecret(bytes(k, 65)), secret]),
      Buffer.alloc(32),
      "pair",
    );
    this.digits = digits(this.key);
    this.room = roomOf(secret);
    this.send = send;
    const about = { room: this.room, from: "p", kind: "pair" };
    send({ ...seal(this.key, about, { name: this.name }), pub });
  }
  use({ key }, send = this.send) {
    this.key = bytes(key, 32);
    this.room = roomOf(this.key);
    this.send = send;
  }
  hello() {
    this.a = text(crypto.randomBytes(16));
    this.session = undefined;
    const about = { room: this.room, from: "p", kind: "hello" };
    const envelope = seal(this.key, about, { a: this.a });
    this.send(envelope);
    return envelope;
  }
  sealed(kind, m) {
    const about = { room: this.room, from: "p", kind };
    return seal(this.session, about, { i: ++this.count[kind], m });
  }
  say(m) {
    const envelope = this.sealed("s", m);
    this.send(envelope);
    return envelope;
  }
  receive(envelope) {
    if (envelope.room !== this.room || envelope.from !== "c") return;
    const { kind } = envelope;
    let message;
    if (kind === "hello") {
      const { a, b } = unseal(this.key, envelope);
      // Somebody can repeat our “hello”. Only the first answer counts.
      if (a !== this.a || this.session) return;
      const salt = Buffer.concat([bytes(a, 16), bytes(b, 16)]);
      this.session = derive(this.key, salt, "session");
      this.count = { s: 0, d: 0 };
      message = { t: "visit" };
      this.say({ t: "ping" });
    } else if (kind === "pair") message = unseal(this.key, envelope);
    else message = unseal(this.session, envelope).m;
    this.got.push(message);
    this.waiting = this.waiting.filter((wait) => !wait(message));
  }
  // The next message of a kind, or one that already came.
  until(t, ms = 5000) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const at = this.got.findIndex((m) => m.t === t);
    if (at >= 0) return Promise.resolve(this.got.splice(at, 1)[0]);
    const late = setTimeout(() => reject(Error("No " + t)), ms);
    this.waiting.push((m) => {
      if (m.t !== t) return false;
      clearTimeout(late);
      this.got.splice(this.got.indexOf(m), 1);
      resolve(m);
      return true;
    });
    return promise;
  }
}
module.exports = { TestPhone };
