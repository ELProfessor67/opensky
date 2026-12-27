// The direct connection to a phone: its microphone comes in, and Opensky's
// voice and the screen go out. Browsers encrypt all three. What the phone asks
// for passes through here sealed, so nothing in this window can write it.
class PhoneLink {
  constructor({
    send,
    share = (want) => navigator.mediaDevices.getDisplayMedia(want),
    peer = (options) => new RTCPeerConnection(options),
    Stream = globalThis.MediaStream,
    lost = () => {},
  }) {
    Object.assign(this, { send, share, peer, Stream, lost });
  }
  get up() {
    return !!this.now?.up;
  }
  async start({ call, ice }) {
    this.stop();
    const pc = this.peer({ iceServers: ice, bundlePolicy: "max-bundle" });
    const now = (this.now = { call, pc, up: false, early: [] });
    const tell = (message) =>
      this.now === now && this.send({ ...message, call });
    const down = (why) => {
      if (this.now !== now) return;
      tell({ t: "down", why });
      this.stop();
    };
    now.voice = pc.addTransceiver("audio", { direction: "sendrecv" });
    now.screen = pc.addTransceiver("video", {
      direction: "sendonly",
      sendEncodings: [{ maxBitrate: 8000000, maxFramerate: 30 }],
    });
    fastVideo(now.screen);
    now.data = pc.createDataChannel("opensky");
    now.data.onopen = () => {
      now.up = true;
      tell({ t: "up" });
    };
    now.data.onclose = () => down("the channel closed");
    now.data.onmessage = ({ data }) =>
      typeof data === "string" && tell({ t: "data", data });
    // Relays drop messages that come in a burst, so the offer waits a moment
    // and brings the addresses along.
    const found = Promise.withResolvers();
    // A TURN server takes longer to give its address.
    const turn = ice.some((server) => server.credential);
    const enough = setTimeout(found.resolve, turn ? 2500 : 1500);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) found.resolve();
      else if (now.offered) tell({ t: "ice", c: candidate.toJSON() });
    };
    pc.ontrack = ({ track }) => {
      if (track.kind !== "audio") return;
      now.mic = track;
      // Chromium only delivers this sound while something plays it.
      now.keep = new Audio();
      now.keep.muted = true;
      now.keep.srcObject = new this.Stream([track]);
      now.keep.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(now.late);
      if (["failed", "closed"].includes(pc.connectionState))
        down("no direct way was found");
      // Changing from Wi-Fi to mobile data takes a moment.
      else if (pc.connectionState === "disconnected")
        now.late = setTimeout(() => down("the connection broke"), 8000);
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await found.promise;
      if (this.now !== now) return;
      now.offered = true;
      tell({ t: "offer", sdp: pc.localDescription.sdp });
    } catch (error) {
      down("no offer: " + error.message);
    } finally {
      clearTimeout(enough);
    }
  }
  async take(message) {
    const { now } = this;
    if (message.t === "start") return this.start(message);
    if (!now || message.call !== now.call) return;
    try {
      if (message.t === "stop") this.stop();
      else if (message.t === "data") {
        if (now.data.readyState === "open") now.data.send(message.data);
      } else if (message.t === "answer") {
        await now.pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
        now.ready = true;
        for (const c of now.early.splice(0))
          await now.pc.addIceCandidate(c).catch(() => {});
      } else if (message.t === "ice") {
        if (now.ready) await now.pc.addIceCandidate(message.c);
        else now.early.push(message.c);
      } else if (message.t === "screen")
        await (message.on ? this.watch() : this.unwatch());
    } catch (error) {
      console.warn("Phone: " + error.message);
    }
  }
  // Stopping a session stops its tracks. The phone's own has to stay.
  microphone() {
    const { mic } = this.now ?? {};
    if (!this.up || !mic) throw Error("The phone isn’t connected any more.");
    return new this.Stream([mic.clone()]);
  }
  // Where Opensky's voice goes. Without a phone, that's this computer.
  output(context) {
    if (!this.up) return context.destination;
    const out = context.createMediaStreamDestination();
    const [track] = out.stream.getAudioTracks();
    this.now.voice.sender.replaceTrack(track).catch(() => {});
    return out;
  }
  async watch() {
    const { now } = this;
    this.unwatch(false);
    const mine = (now.picture = {});
    let stream;
    try {
      stream = await this.share({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
      if (this.now !== now || now.picture !== mine)
        return stream.getTracks().forEach((track) => track.stop());
      mine.stream = stream;
      const [track] = stream.getVideoTracks();
      // Keep it moving. On a slow network it gets less sharp instead.
      track.contentHint = "motion";
      track.onended = () => now.picture === mine && this.unwatch();
      await now.screen.sender.replaceTrack(track);
      const parameters = now.screen.sender.getParameters();
      parameters.degradationPreference = "maintain-framerate";
      await now.screen.sender.setParameters(parameters).catch(() => {});
      this.watching(now, true);
    } catch {
      if (now.picture === mine) this.unwatch();
    }
  }
  unwatch(tell = true) {
    const { now } = this;
    const { picture } = now ?? {};
    if (!now) return;
    now.picture = undefined;
    picture?.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    now.screen.sender.replaceTrack(null).catch(() => {});
    if (tell) this.watching(now, false);
  }
  watching(now, on) {
    if (this.now === now) this.send({ t: "watching", on, call: now.call });
  }
  stop() {
    const { now } = this;
    if (!now) return;
    this.unwatch(false);
    this.now = undefined;
    clearTimeout(now.late);
    now.up = false;
    if (now.keep) now.keep.srcObject = null;
    now.data.onclose = now.pc.onconnectionstatechange = null;
    now.pc.close();
    this.lost();
  }
}
// Most phones and computers have a chip for H.264, so a moving screen costs
// little. Anything else is still allowed.
function fastVideo(transceiver) {
  const codecs = globalThis.RTCRtpSender?.getCapabilities?.("video")?.codecs;
  if (!codecs || !transceiver.setCodecPreferences) return;
  const first = (c) =>
    /h264/i.test(c.mimeType) ? 0 : /vp8/i.test(c.mimeType) ? 1 : 2;
  transceiver.setCodecPreferences(
    [...codecs].sort((a, b) => first(a) - first(b)),
  );
}
if (typeof module !== "undefined") module.exports = { PhoneLink };
