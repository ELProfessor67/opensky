// The phones that may use this computer. One at a time gives requests, hears
// the replies and watches the screen. The bar carries the sound and picture,
// but only this process can open what a phone says.
const { randomInt } = require("node:crypto");
const {
  bytes,
  digits,
  Pairing,
  random,
  roomOf,
  seal,
  Session,
  text,
  unseal,
} = require("./seal");
const meeting = require("./meeting");

const codeLasts = 2 * 60 * 1000;
// The app says that it's there every 8 seconds.
const awayAfter = 26 * 1000;
const mostPhones = 8;
// Free relays drop messages. The phone answers a repeated offer only once.
const offerAgain = 4000;
const cleanName = (name) =>
  String(name ?? "")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .trim()
    .slice(0, 40) || "Phone";

class Phones {
  // `save(list)` keeps the phones, `changed()` redraws Settings, `link(message)`
  // goes to the bar and `heard(message)` is what the connected phone wants.
  constructor({
    name,
    saved = [],
    port,
    save,
    savePort = () => {},
    changed = () => {},
    link = () => {},
    heard = () => {},
    connected = () => {},
    ended = () => {},
    mayWatch = () => true,
    log = () => {},
    ice = [],
    relays = meeting.relays,
    openSocket = meeting.openSocket,
    Nearby = meeting.Nearby,
    addresses = meeting.addresses,
    now = () => performance.now(),
  }) {
    Object.assign(this, {
      name: cleanName(name),
      save,
      savePort,
      changed,
      link,
      heard,
      connected,
      ended,
      mayWatch,
      log,
      ice,
      addresses,
      now,
    });
    this.phones = saved.map(({ id, name, key }) => this.phone(id, name, key));
    const receive = (envelope, route) => this.receive(envelope, route);
    this.nearby = new Nearby({ receive, port });
    this.addresses = addresses;
    this.relayList = relays;
    this.relays = relays.map(
      (address) => new meeting.Relay(address, { receive, open: openSocket }),
    );
  }
  phone(id, name, key) {
    return { id, name: cleanName(name), key, room: roomOf(key) };
  }
  // Nothing listens and nothing connects until there is a phone to wait for.
  async listen() {
    const rooms = this.phones.map(({ room }) => room);
    if (this.pairing) rooms.push(this.pairing.room);
    if (rooms.length && !this.opening && !this.closed) {
      this.opening = this.nearby.open().then(
        (port) => this.savePort(port),
        // Without it, phones still come through the relay.
        () => {},
      );
      this.watch = setInterval(() => this.look(), 5000);
      this.watch.unref?.();
    } else if (!rooms.length && this.opening) {
      const { opening } = this;
      this.opening = undefined;
      clearInterval(this.watch);
      opening.then(() => this.opening || this.nearby.close());
    }
    for (const relay of this.relays) relay.listen(rooms);
    await this.opening;
  }
  close() {
    this.closed = true;
    this.hangUp("closed");
    clearInterval(this.watch);
    clearTimeout(this.codeTimer);
    this.nearby.close();
    this.relays.forEach((relay) => relay.close());
  }
  // A phone that was there and isn't any more changes the list.
  look() {
    const there = this.phones.map((phone) => this.there(phone)).join();
    if (there === this.seen) return;
    this.seen = there;
    this.changed();
  }
  there(phone) {
    return !!phone.session && this.now() - phone.at < awayAfter;
  }
  state() {
    return {
      phones: this.phones.map((phone) => ({
        id: phone.id,
        name: phone.name,
        there: this.there(phone),
        connected: this.active === phone && !!this.active.linked,
        connecting: this.active === phone && !this.active.linked,
      })),
      code: this.pairing && !this.pairing.guest && this.pairing.code,
      guest: this.pairing?.guest && {
        name: this.pairing.guest.name,
        digits: this.pairing.guest.digits,
      },
    };
  }

  // Shows a code for two minutes. The first phone that scans it uses it up.
  async invite() {
    if (this.phones.length >= mostPhones)
      throw Error("Remove a phone first. Opensky keeps up to eight.");
    this.uninvite(false);
    const pairing = (this.pairing = new Pairing());
    await this.listen();
    if (this.pairing !== pairing) return;
    const standard = this.relayList === meeting.relays;
    pairing.code =
      "OPENSKY1:" +
      text(
        JSON.stringify({
          s: text(pairing.secret),
          k: text(pairing.publicKey),
          h: this.addresses(),
          p: this.nearby.port,
          n: this.name,
          ...(!standard && { r: this.relayList }),
        }),
      );
    this.codeTimer = setTimeout(() => this.uninvite(), codeLasts);
    this.codeTimer.unref?.();
    this.changed();
  }
  uninvite(tell = true) {
    clearTimeout(this.codeTimer);
    const { pairing } = this;
    if (!pairing) return;
    this.pairing = undefined;
    if (pairing.guest) this.answerGuest(pairing, { t: "refused" });
    if (!tell) return;
    this.listen();
    this.changed();
  }
  answerGuest({ room, guest }, body) {
    guest.route.send(seal(guest.key, { room, from: "c", kind: "pair" }, body));
  }
  // Only a click in Opensky's own window gets here.
  answer(allowed) {
    const { pairing } = this;
    if (!pairing?.guest) return;
    if (!allowed) return this.uninvite();
    clearTimeout(this.codeTimer);
    const phone = this.phone(text(random(9)), pairing.guest.name, random(32));
    const phones = [...this.phones, phone];
    this.save(phones.map(({ id, name, key }) => ({ id, name, key })));
    this.phones = phones;
    this.answerGuest(pairing, {
      t: "paired",
      id: phone.id,
      key: text(phone.key),
      name: this.name,
      h: this.addresses(),
      p: this.nearby.port,
      r: this.relayList,
    });
    this.pairing = undefined;
    this.listen();
    this.changed();
  }
  remove(id) {
    const phone = this.phones.find((p) => p.id === id);
    if (!phone) return;
    this.tell(phone, { t: "removed" });
    if (this.active === phone) this.hangUp("removed");
    const phones = this.phones.filter((p) => p !== phone);
    this.save(phones.map(({ id, name, key }) => ({ id, name, key })));
    this.phones = phones;
    this.listen();
    this.changed();
  }

  // True once the message could be opened, so its sender is who it should be.
  receive(envelope, route) {
    if (envelope.from !== "p") return false;
    const { room, kind } = envelope;
    if (this.pairing?.room === room && kind === "pair")
      return this.scanned(this.pairing, envelope, route);
    const phone = this.phones.find((p) => p.room === room);
    if (!phone) return false;
    if (kind === "hello") {
      const { a } = unseal(phone.key, envelope);
      const session = new Session(phone.key, room, a);
      // An old “hello” could be repeated by anyone. The visit begins with the
      // first message that only the phone can write.
      phone.next = session;
      route.send(
        seal(
          phone.key,
          { room, from: "c", kind: "hello" },
          { a, b: text(session.ours) },
        ),
      );
      return true;
    }
    if (kind !== "s") return false;
    let message;
    try {
      message = phone.session?.open(envelope);
    } catch {
      // It may belong to the visit that is about to begin.
    }
    if (!message) {
      if (!phone.next) return false;
      message = phone.next.open(envelope);
      phone.session = phone.next;
      phone.next = undefined;
      // The app was opened again, so its old call is over.
      if (this.active === phone) this.hangUp("lost");
    }
    // Something late from the relay doesn't bring the visit back there.
    if (phone.session.newest("s")) phone.route = route;
    phone.at = this.now();
    this.signal(phone, message);
    this.look();
    return true;
  }
  scanned(pairing, envelope, route) {
    if (pairing.guest) {
      // The same phone asks again if it changed its way here.
      if (pairing.guest.pub !== envelope.pub) return false;
      unseal(pairing.guest.key, envelope);
      pairing.guest.route = route;
    } else {
      const key = pairing.key(envelope.pub);
      const { name } = unseal(key, envelope);
      pairing.guest = {
        pub: envelope.pub,
        key,
        route,
        name: cleanName(name),
        digits: digits(key),
      };
      this.changed();
    }
    this.answerGuest(pairing, { t: "wait", name: this.name });
    return true;
  }
  tell(phone, message) {
    if (phone.session) phone.route?.send(phone.session.seal("s", message));
  }

  signal(phone, message) {
    const mine = this.active === phone;
    switch (message.t) {
      case "ping":
        // The address of this computer changes with the network.
        this.tell(phone, {
          t: "pong",
          h: this.addresses(),
          p: this.nearby.port,
          name: this.name,
        });
        break;
      case "call":
        this.call(phone.id);
        break;
      case "bye":
        if (mine) this.hangUp("bye");
        break;
      case "answer":
        if (!mine || phone.answered || typeof message.sdp !== "string") break;
        if (message.call !== undefined && message.call !== phone.call) break;
        phone.answered = true;
        clearInterval(phone.offering);
        this.link({ t: "answer", call: phone.call, sdp: message.sdp });
        break;
      case "failed":
        // Written by the phone, so only plain words go into the log.
        this.log(
          "the phone says: " +
            String(message.why)
              .replace(/[^\x20-\x7e]/g, " ")
              .slice(0, 300),
        );
        if (mine) this.hangUp("lost");
        break;
      case "ice":
        if (mine && message.c && typeof message.c.candidate === "string")
          this.link({
            t: "ice",
            call: this.active.call,
            c: {
              candidate: message.c.candidate,
              sdpMid: String(message.c.sdpMid ?? ""),
              sdpMLineIndex: Number(message.c.sdpMLineIndex) || 0,
            },
          });
    }
  }
  // From a click on either side. The other phone is let go first.
  call(id) {
    const phone = this.phones.find((p) => p.id === id);
    if (!phone) throw Error("That phone isn’t in the list any more.");
    if (!this.there(phone)) throw Error("Open Opensky on the phone first.");
    if (this.active) this.hangUp("bye");
    this.calls = (this.calls ?? randomInt(2 ** 30)) + 1;
    this.active = phone;
    phone.linked = phone.answered = false;
    phone.call = this.calls;
    phone.timer = setTimeout(() => {
      if (this.active !== phone || phone.linked) return;
      this.log(
        phone.answered
          ? "no direct connection within 30 seconds"
          : "no answer from the phone within 30 seconds",
      );
      this.hangUp("lost");
    }, 30000);
    this.begin(phone, phone.call);
    this.changed();
  }
  // A TURN server may first have to give out a password for this call.
  begin(phone, call) {
    const start = (ice) => {
      if (this.active !== phone || phone.call !== call) return;
      phone.ice = ice;
      this.link({ t: "start", call, ice });
    };
    if (typeof this.ice === "function") this.ice().then(start);
    else start(this.ice);
  }
  // What the bar reports about the call. It never sees what a phone wrote.
  fromBar(message) {
    const phone = this.active;
    if (!phone || message?.call !== phone.call) return;
    switch (message.t) {
      case "offer": {
        const offer = {
          t: "offer",
          call: phone.call,
          sdp: String(message.sdp),
          ice: phone.ice,
        };
        clearInterval(phone.offering);
        phone.offering = setInterval(() => this.tell(phone, offer), offerAgain);
        return this.tell(phone, offer);
      }
      case "ice":
        return this.tell(phone, { t: "ice", c: message.c });
      case "up":
        if (phone.linked) return;
        clearTimeout(phone.timer);
        phone.linked = true;
        this.say({ t: "hello", name: this.name, watch: !!this.mayWatch() });
        this.connected(phone);
        return this.changed();
      case "down":
        if (!phone.linked)
          this.log(String(message.why ?? "it ended").slice(0, 300));
        return this.hangUp("lost");
      case "state":
        return this.say({
          t: "state",
          mode: String(message.mode).slice(0, 20),
          said: String(message.said ?? "").slice(0, 500),
          reply: String(message.reply ?? "").slice(0, 6000),
          voice: message.voice === true,
          // The words on the button that goes on with a paused request.
          carry: String(message.carry ?? "").slice(0, 60),
        });
      case "watching":
        phone.watching = message.on === true;
        this.say({ t: "watching", on: phone.watching });
        return this.changed();
      case "data": {
        let request;
        try {
          const envelope = JSON.parse(message.data);
          if (envelope.kind !== "d" || envelope.room !== phone.room) return;
          request = phone.session.open(envelope);
        } catch {
          return;
        }
        if (request.t === "answer") this.answered(request);
        else if (phone.linked) this.heard(request);
      }
    }
  }
  // Straight to the phone. The bar passes it on without being able to read it.
  say(message) {
    const phone = this.active;
    if (!phone?.linked) return;
    this.link({
      t: "data",
      call: phone.call,
      data: JSON.stringify(phone.session.seal("d", message)),
    });
  }
  get linked() {
    return this.active?.linked ? this.active : undefined;
  }
  hangUp(why = "bye") {
    const phone = this.active;
    if (!phone) return;
    clearTimeout(phone.timer);
    clearInterval(phone.offering);
    this.closeQuestion();
    if (why !== "lost" || phone.linked) this.tell(phone, { t: "bye" });
    const { linked } = phone;
    this.active = undefined;
    phone.linked = phone.watching = false;
    this.link({ t: "stop", call: phone.call });
    this.ended(phone, why, linked);
    this.changed();
  }

  // Puts a question on the phone too. `allow` is false if only this computer
  // may say yes. Saying no always works.
  ask({ title, details, no, yes, allow, picture }, reply) {
    if (!this.linked) return;
    const id = text(random(9));
    const mine = (this.question = { id, allow, reply, at: this.now() });
    this.say({ t: "ask", id, title, details, no, yes, allow, picture });
    return {
      close: () => {
        if (this.question === mine) this.closeQuestion();
      },
    };
  }
  closeQuestion() {
    const { question } = this;
    if (!question) return;
    this.question = undefined;
    this.say({ t: "asked", id: question.id });
  }
  answered({ id, yes }) {
    const { question } = this;
    if (!question || question.id !== id) return;
    if (yes !== true) question.reply(false);
    // A touch this early was meant for something else.
    else if (question.allow && this.now() - question.at >= 400)
      question.reply(true);
  }
}
// The keys as the system key store keeps them.
function readPhones(list, storage) {
  if (!Array.isArray(list)) return [];
  return list.flatMap(({ id, name, secret }) => {
    try {
      const key = bytes(
        storage.decryptString(Buffer.from(secret, "base64")),
        32,
      );
      return [{ id: String(id), name, key }];
    } catch {
      return [];
    }
  });
}
function writePhones(list, storage) {
  if (
    !storage.isEncryptionAvailable() ||
    storage.getSelectedStorageBackend?.() === "basic_text"
  )
    throw Error("Unlock the system key store to add a phone.");
  return list.map(({ id, name, key }) => ({
    id,
    name,
    secret: storage.encryptString(text(key)).toString("base64"),
  }));
}
module.exports = { Phones, readPhones, writePhones };
