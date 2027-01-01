export class VoiceTurns {
  private waiting: string[] = [];

  get hasWaiting() {
    return this.waiting.length > 0;
  }

  // A VAD edge can interrupt playback, never the active lesson request.
  barge(playing: boolean, stopPlayback: () => void) {
    if (playing) stopPlayback();
  }

  submit(text: string, busy: boolean, pause: boolean, ask: (text: string) => void) {
    if (pause) return ask(text);
    this.waiting.push(text);
    if (!busy) ask(this.waiting.shift()!);
  }

  drain(busy: () => boolean, ask: (text: string) => void) {
    while (this.hasWaiting && !busy()) ask(this.waiting.shift()!);
  }

  stop(reason: "cancel" | "retry") {
    if (reason === "cancel") this.waiting.length = 0;
  }
}
