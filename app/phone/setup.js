const qrcode = require("qrcode-generator");
const meeting = require("./meeting");

// The code as rows of 0 and 1. Settings draws it, so no picture is made.
let last = {};
function qrRows(value) {
  if (last.value === value) return last.rows;
  const code = qrcode(0, "L");
  code.addData(value, "Byte");
  code.make();
  const size = Array.from({ length: code.getModuleCount() }, (_, i) => i);
  const rows = size.map((y) =>
    size.map((x) => (code.isDark(y, x) ? "1" : "0")).join(""),
  );
  last = { value, rows };
  return rows;
}

// These only tell both sides how they look from outside, to find a direct way.
const outside = [
  "stun:stun.cloudflare.com:3478",
  "stun:stun.l.google.com:19302",
];
const listed = (value, start) =>
  value
    .split(",")
    .map((address) => address.trim())
    .filter((address) => start.test(address));
// Somebody can run their own. An empty value means none, so only the same
// network works then.
function relays({ OPENSKY_PHONE_RELAYS: own }) {
  return own === undefined ? meeting.relays : listed(own, /^wss:\/\//);
}
// Some mobile networks allow no direct way at all. A TURN server can pass on
// the still encrypted sound and picture then. The two find a direct way first.
const cloudflare = "https://rtc.live.cloudflare.com/v1/turn/keys/";
function iceServers(env, request = (...all) => fetch(...all)) {
  const {
    OPENSKY_CLOUDFLARE_TURN_ID: id = "",
    OPENSKY_CLOUDFLARE_TURN_SECRET: secret = "",
  } = env;
  const usual = ownServers(env);
  if (!/^[0-9a-f]{32}$/i.test(id.trim()) || !/^\S{20,}$/.test(secret.trim()))
    return usual;
  // Cloudflare gives out a password for a day, so each call asks for one. The
  // secret itself never leaves this computer for anywhere else.
  return async () => {
    try {
      const response = await request(
        cloudflare + id.trim() + "/credentials/generate-ice-servers",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + secret.trim(),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: 86400 }),
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!response.ok) throw Error("it answered " + response.status);
      const { iceServers: list } = await response.json();
      return [...usual, relayed(list)];
    } catch (error) {
      console.warn("Cloudflare TURN can't be used: " + error.message);
      return usual;
    }
  };
}
// Two of its addresses are enough: the fast one, and one that looks like any
// secure website where a network allows nothing else.
function relayed(list) {
  const { urls, username, credential } = list.find((s) => s.credential) ?? {};
  const found = ["turn:", "turns:"].flatMap((start, secure) =>
    [urls]
      .flat()
      .filter(
        (url) =>
          typeof url === "string" &&
          url.startsWith(start + "turn.cloudflare.com:") &&
          url.includes(secure ? ":443?transport=tcp" : ":3478?transport=udp"),
      )
      .slice(0, 1),
  );
  if (
    !found.length ||
    typeof username !== "string" ||
    typeof credential !== "string"
  )
    throw Error("it gave no password");
  return { urls: found, username, credential };
}
function ownServers({
  OPENSKY_PHONE_STUN: own,
  OPENSKY_TURN_URL: urls,
  OPENSKY_TURN_USERNAME: username,
  OPENSKY_TURN_PASSWORD: credential,
}) {
  const stun = own === undefined ? outside : listed(own, /^stuns?:/);
  const servers = stun.length ? [{ urls: stun }] : [];
  if (/^turns?:/.test(urls ?? "") && username && credential)
    servers.push({ urls: [urls], username, credential });
  return servers;
}
module.exports = { iceServers, qrRows, relays };
