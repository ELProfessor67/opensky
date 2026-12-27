// How a phone finds this computer: directly on the same network, or through a
// public relay from anywhere else. Both only carry sealed messages.
const http = require("node:http");
const os = require("node:os");
const { WebSocket, WebSocketServer } = require("ws");

const largest = 64 * 1024;
// Free public message relays. Two, because either can be away for a while.
const relays = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
];
const topic = (room, to) => `opensky/v1/${room}/${to}`;
const validRoom = (room) =>
  typeof room === "string" && /^[\w-]{22}$/.test(room);

// The addresses of this computer that a phone nearby could reach.
function addresses(interfaces = os.networkInterfaces()) {
  const usual = /^(?!.*(vEthernet|WSL|VirtualBox|VMware|docker|Loopback))/i;
  const found = Object.entries(interfaces).flatMap(([name, list]) =>
    list
      .filter(
        ({ family, internal, address }) =>
          family === "IPv4" &&
          !internal &&
          /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.)/.test(address),
      )
      .map(({ address }) => ({ address, usual: usual.test(name) })),
  );
  return found
    .sort((a, b) => b.usual - a.usual)
    .slice(0, 4)
    .map(({ address }) => address);
}

// Listens on this network. It answers only messages that `receive` can open.
class Nearby {
  static host = "0.0.0.0";
  constructor({ receive, port }) {
    this.receive = receive;
    this.wanted = port;
  }
  async open() {
    // Phones remember the port. If something else has it, any other will do.
    this.port = await this.listen(this.wanted || 0).catch(() => this.listen(0));
    return this.port;
  }
  listen(port) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const server = http.createServer((_, response) => {
      response.writeHead(404).end();
    });
    const sockets = new WebSocketServer({
      server,
      maxPayload: largest,
      perMessageDeflate: false,
      // Web pages always say where they come from. The app doesn't.
      verifyClient: ({ req }) =>
        !req.headers.origin && sockets.clients.size < 12,
    });
    sockets.on("error", reject);
    sockets.on("connection", (socket) => this.accept(socket));
    server.listen(port, Nearby.host, () => {
      this.server = server;
      this.sockets = sockets;
      resolve(server.address().port);
    });
    return promise;
  }
  accept(socket) {
    // Somebody who says nothing we can open doesn't keep a place.
    const late = setTimeout(() => socket.terminate(), 10000);
    const route = {
      near: true,
      send: (envelope) =>
        socket.readyState === WebSocket.OPEN &&
        socket.send(JSON.stringify(envelope)),
    };
    socket.on("error", () => {});
    socket.on("close", () => clearTimeout(late));
    socket.on("message", (data) => {
      if (read(data, this.receive, route)) clearTimeout(late);
    });
  }
  close() {
    for (const socket of this.sockets?.clients ?? []) socket.terminate();
    this.sockets?.close();
    this.server?.close();
    this.server = this.sockets = undefined;
  }
}
function read(data, receive, route) {
  try {
    const envelope = JSON.parse(data.toString());
    if (envelope?.v !== 1 || !validRoom(envelope.room)) return false;
    return receive(envelope, route) === true;
  } catch {
    return false;
  }
}

// The few parts of MQTT 3.1.1 that this needs, over a secure web socket.
function packet(type, ...parts) {
  const body = Buffer.concat(parts);
  const length = [];
  let left = body.length;
  do {
    length.push((left % 128) | (left > 127 ? 128 : 0));
    left = Math.floor(left / 128);
  } while (left);
  return Buffer.concat([Buffer.from([type, ...length]), body]);
}
const word = (value) => Buffer.from([value >> 8, value & 255]);
const string = (value) => {
  const data = Buffer.from(value);
  return Buffer.concat([word(data.length), data]);
};
const mqtt = {
  connect: (id) =>
    packet(0x10, string("MQTT"), Buffer.from([4, 2]), word(60), string(id)),
  subscribe: (id, name) =>
    packet(0x82, word(id), string(name), Buffer.from([0])),
  unsubscribe: (id, name) => packet(0xa2, word(id), string(name)),
  publish: (name, data) => packet(0x30, string(name), Buffer.from(data)),
  ping: () => packet(0xc0),
  // One packet from the start of the data, or nothing if more has to come.
  take(data) {
    let length = 0;
    for (let i = 1; i <= 4; i++) {
      if (data.length <= i) return;
      length += (data[i] & 127) * 128 ** (i - 1);
      if (data[i] & 128) continue;
      if (length > largest * 2) throw Error("Too long.");
      if (data.length < i + 1 + length) return;
      return {
        type: data[0],
        body: data.subarray(i + 1, i + 1 + length),
        rest: data.subarray(i + 1 + length),
      };
    }
    throw Error("Unreadable packet.");
  },
  message(type, body) {
    const at = 2 + body.readUInt16BE(0);
    return {
      topic: body.toString("utf8", 2, at),
      data: body.subarray(type & 6 ? at + 2 : at),
    };
  },
};

class Relay {
  constructor(address, { receive, open }) {
    Object.assign(this, { address, receive, open, rooms: new Set() });
    this.tries = 0;
    this.packets = 0;
    this.route = {
      near: false,
      send: (envelope) =>
        this.write(
          mqtt.publish(topic(envelope.room, "p"), JSON.stringify(envelope)),
        ),
    };
  }
  start() {
    if (this.socket || this.closed) return;
    let left = Buffer.alloc(0),
      alive = true;
    const socket = (this.socket = this.open(this.address));
    socket.on("open", () =>
      socket.send(mqtt.connect("o" + Math.random().toString(36).slice(2, 14))),
    );
    socket.on("message", (data) => {
      alive = true;
      try {
        left = Buffer.concat([left, data]);
        for (let next; (next = mqtt.take(left));) {
          left = next.rest;
          this.took(next, socket);
        }
      } catch {
        socket.terminate();
      }
    });
    const beat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      this.write(mqtt.ping());
    }, 25000);
    socket.on("error", () => {});
    socket.on("close", () => {
      clearInterval(beat);
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.ready = false;
      if (this.closed) return;
      const wait = Math.min(60000, 1000 * 2 ** this.tries++);
      this.timer = setTimeout(() => this.start(), wait);
    });
  }
  took({ type, body }, socket) {
    if (type >> 4 === 2) {
      if (body[1] !== 0) return socket.terminate();
      this.ready = true;
      this.tries = 0;
      for (const room of this.rooms) this.join(room);
    } else if (type >> 4 === 3) {
      const { topic: name, data } = mqtt.message(type, body);
      const [, , room, to] = name.split("/");
      if (to !== "c" || !this.rooms.has(room)) return;
      read(
        data,
        (envelope, route) =>
          envelope.room === room && this.receive(envelope, route),
        this.route,
      );
    }
  }
  write(data) {
    if (this.ready && this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(data);
  }
  join(room) {
    this.write(mqtt.subscribe(this.count(), topic(room, "c")));
  }
  count() {
    return (this.packets = (this.packets % 65535) + 1);
  }
  // Exactly these rooms, and no connection without any.
  listen(rooms) {
    const next = new Set(rooms);
    const gone = [...this.rooms].filter((room) => !next.has(room));
    const added = rooms.filter((room) => !this.rooms.has(room));
    this.rooms = next;
    if (!next.size) return this.pause();
    this.closed = false;
    for (const room of gone)
      this.write(mqtt.unsubscribe(this.count(), topic(room, "c")));
    if (this.ready) added.forEach((room) => this.join(room));
    else if (!this.socket) {
      clearTimeout(this.timer);
      this.start();
    }
  }
  pause() {
    clearTimeout(this.timer);
    const { socket } = this;
    this.socket = undefined;
    this.ready = false;
    socket?.terminate();
  }
  close() {
    this.closed = true;
    this.pause();
  }
}
const openSocket = (address, options) =>
  new WebSocket(address, "mqtt", {
    handshakeTimeout: 15000,
    maxPayload: largest * 2,
    followRedirects: false,
    ...options,
  });

module.exports = {
  addresses,
  mqtt,
  Nearby,
  openSocket,
  Relay,
  relays,
  topic,
  validRoom,
};
