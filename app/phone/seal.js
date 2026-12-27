// What a phone and this computer say to each other is sealed here. The words
// can pass through a public relay, so whoever carries them learns nothing and
// can't change, repeat or make up a message.
const crypto = require("node:crypto");

const text = (bytes) => Buffer.from(bytes).toString("base64url");
const bytes = (value, length) => {
  if (typeof value !== "string" || value.length > 200000)
    throw Error("Unreadable message.");
  const out = Buffer.from(value, "base64url");
  if (length && out.length !== length) throw Error("Unreadable message.");
  return out;
};
const random = (length) => crypto.randomBytes(length);
const derive = (secret, salt, use) =>
  Buffer.from(crypto.hkdfSync("sha256", secret, salt, "opensky " + use, 32));
const mac = (key, use) => crypto.createHmac("sha256", key).update(use).digest();
// Both sides find each other under this name. It says nothing about the key.
const roomOf = (key) => text(mac(key, "room").subarray(0, 16));

// `from` is “c” for the computer and “p” for the phone, and `kind` names the
// step. Both are checked, so no message can be sent back or used elsewhere.
const about = (room, from, kind) =>
  Buffer.from(["opensky1", room, from, kind].join("|"));
function seal(key, { room, from, kind }, body) {
  const nonce = random(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(about(room, from, kind));
  const sealed = Buffer.concat([
    cipher.update(JSON.stringify(body), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { v: 1, room, from, kind, n: text(nonce), b: text(sealed) };
}
function unseal(key, { room, from, kind, n, b }) {
  const sealed = bytes(b);
  if (sealed.length < 17) throw Error("Unreadable message.");
  const cipher = crypto.createDecipheriv("aes-256-gcm", key, bytes(n, 12));
  cipher.setAAD(about(room, from, kind));
  cipher.setAuthTag(sealed.subarray(-16));
  const body = JSON.parse(
    Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]),
  );
  if (!body || typeof body !== "object") throw Error("Unreadable message.");
  return body;
}

// The code on screen carries a secret and half of a key exchange. A picture of
// it doesn't open what was said, because the exchange itself is never shown.
class Pairing {
  constructor() {
    this.secret = random(32);
    this.exchange = crypto.createECDH("prime256v1");
    this.publicKey = this.exchange.generateKeys();
    this.room = roomOf(this.secret);
  }
  key(theirs) {
    const shared = this.exchange.computeSecret(bytes(theirs, 65));
    return derive(
      Buffer.concat([shared, this.secret]),
      Buffer.alloc(32),
      "pair",
    );
  }
}
// The same four digits on both screens mean that nobody else is in between.
const digits = (key) =>
  String(mac(key, "code").readUInt32BE(0) % 10000).padStart(4, "0");

// One visit of a phone. Every message has its number, so none works twice.
// “s” travels through the relay and “d” directly, and each has its own count.
class Session {
  constructor(key, room, theirs, ours = random(16)) {
    this.room = room;
    this.ours = ours;
    this.key = derive(key, Buffer.concat([bytes(theirs, 16), ours]), "session");
    this.sent = { s: 0, d: 0 };
    this.seen = { s: new Seen(), d: new Seen() };
  }
  seal(kind, message) {
    const i = ++this.sent[kind];
    return seal(
      this.key,
      { room: this.room, from: "c", kind },
      { i, m: message },
    );
  }
  open(envelope) {
    const { kind } = envelope;
    const { i, m } = unseal(this.key, { ...envelope, from: "p" });
    if (!Number.isSafeInteger(i) || !m || !this.seen[kind].first(i))
      throw Error("An old message.");
    return m;
  }
  // Whether nothing later came before the last message.
  newest(kind) {
    return this.seen[kind].last === this.seen[kind].top;
  }
}
// Going from the relay to Wi-Fi, a message can overtake an earlier one. Each
// still counts once, and anything far behind is refused.
class Seen {
  top = 0;
  recent = new Set();
  first(i) {
    if (i <= this.top - 64 || i < 1 || this.recent.has(i)) return false;
    this.recent.add(i);
    this.last = i;
    this.top = Math.max(this.top, i);
    for (const old of this.recent)
      if (old <= this.top - 64) this.recent.delete(old);
    return true;
  }
}
module.exports = {
  bytes,
  digits,
  Pairing,
  random,
  roomOf,
  seal,
  Session,
  text,
  unseal,
};
