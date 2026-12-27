// Plays the sound files that say a reply. A file that arrives while another one
// plays follows it without a gap, and stop() ends them all at once.
class Speaker {
  constructor(
    open = () => new AudioContext(),
    output = (context) => context.destination,
  ) {
    this.open = open;
    this.output = output;
  }
  // True once it was heard to the end, false if it couldn't be played, and
  // undefined if it was stopped.
  async play(sound) {
    clearTimeout(this.idle);
    const turn = (this.turn ??= { until: 0, waiting: new Set() });
    let done, late;
    turn.waiting.add((done = Promise.withResolvers()));
    // Files are read in the order they came.
    const before = turn.reading;
    const start = async () => {
      await before;
      if (turn !== this.turn) return;
      const context = (turn.context ??= this.open());
      turn.output ??= this.output(context);
      const buffer = await context.decodeAudioData(
        Uint8Array.from(sound).buffer,
      );
      if (turn !== this.turn) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(turn.output);
      source.onended = () => done.resolve(true);
      const at = Math.max(context.currentTime, turn.until);
      turn.until = at + buffer.duration;
      // Without a working output the sound never ends.
      late = setTimeout(
        () => done.resolve(false),
        (turn.until - context.currentTime) * 1000 + 5000,
      );
      source.start(at);
      context.resume();
    };
    turn.reading = start().catch(() => done.resolve(false));
    const heard = await done.promise;
    clearTimeout(late);
    turn.waiting.delete(done);
    if (turn !== this.turn) return;
    // The next piece can be a moment late. Opening the output again would cut
    // into its first word.
    if (!heard) this.stop();
    else if (!turn.waiting.size)
      this.idle = setTimeout(() => this.stop(), 3000);
    return heard;
  }
  stop() {
    clearTimeout(this.idle);
    const { turn } = this;
    this.turn = undefined;
    if (!turn) return;
    const { context } = turn;
    if (context && context.state !== "closed") context.close().catch(() => {});
    for (const { resolve } of turn.waiting) resolve();
  }
}
if (typeof module !== "undefined") module.exports = { Speaker };
