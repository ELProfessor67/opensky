// Hears what this computer plays, for one request. It opens the sound only when
// asked and closes it again, and nothing is kept or written down.
class ComputerSound {
  constructor({
    share = (want) => navigator.mediaDevices.getDisplayMedia(want),
    open = () => new AudioContext({ sampleRate: 16000 }),
    node = (context) =>
      new AudioWorkletNode(context, "pcm", {
        channelCount: 1,
        channelCountMode: "explicit",
      }),
  } = {}) {
    Object.assign(this, { share, open, node });
  }
  // The sound as 16-bit samples, or null if nothing was playing.
  async hear(seconds) {
    this.stop();
    const turn = (this.turn = { ...Promise.withResolvers(), blocks: [] });
    turn.promise.catch(() => {});
    this.start(turn, seconds).catch(() => turn.reject(Error(unheardSound)));
    try {
      return await turn.promise;
    } finally {
      closeTurn(turn);
      if (this.turn === turn) this.turn = undefined;
    }
  }
  async start(turn, seconds) {
    // Chromium only shares sound next to a picture. The main process answers
    // with Opensky's own bar, and that ends before a frame is read.
    const stream = await this.share({
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    turn.stream = stream;
    stream.getVideoTracks().forEach((track) => track.stop());
    if (turn.closed) return closeTurn(turn);
    const [track] = stream.getAudioTracks();
    if (!track) throw Error(unheardSound);
    const failed = () => turn.reject(Error(unheardSound));
    track.onended = failed;
    turn.timer = setTimeout(failed, (seconds + 5) * 1000);
    const context = (turn.context = this.open());
    await context.audioWorklet.addModule("audio.js");
    if (turn.closed) return;
    const processor = this.node(context);
    let sound = 0,
      quiet = 0;
    processor.onprocessorerror = failed;
    processor.port.onmessage = ({ data }) => {
      if (turn.closed) return;
      const block = new Int16Array(data);
      turn.blocks.push(block);
      const loud = block.some((sample) => Math.abs(sample) > faint);
      quiet = loud ? 0 : quiet + 1;
      if (loud) sound++;
      const { length } = turn.blocks;
      if (!sound) {
        if (length >= Math.min(5, seconds) * 50) turn.resolve(null);
        return;
      }
      // It's over. Waiting for the rest helps nobody.
      if (length >= seconds * 50 || quiet >= 4 * 50)
        turn.resolve(joined(turn.blocks));
    };
    context
      .createMediaStreamSource(stream)
      .connect(processor)
      .connect(context.destination);
    await context.resume();
  }
  stop() {
    const { turn } = this;
    this.turn = undefined;
    if (!turn) return;
    closeTurn(turn);
    turn.reject(Error("Cancelled"));
  }
}
const unheardSound = "Opensky couldn’t hear this computer.";
// Below this, a sample is the hiss of an open output.
const faint = 100;
function closeTurn(turn) {
  turn.closed = true;
  turn.blocks = [];
  clearTimeout(turn.timer);
  turn.stream?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
  const { context } = turn;
  if (context && context.state !== "closed") context.close().catch(() => {});
}
function joined(blocks) {
  const all = new Int16Array(blocks.reduce((sum, b) => sum + b.length, 0));
  let at = 0;
  for (const block of blocks) {
    all.set(block, at);
    at += block.length;
  }
  return all.buffer;
}
if (typeof module !== "undefined") module.exports = { ComputerSound };
