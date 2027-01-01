// The node never routes microphone samples to the output. Transfer one block
// at a time and stop buffering if the UI cannot consume the audio promptly.
class LessonCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(1024);
    this.used = this.pending = this.energy = 0;
    this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data === "stop") this.active = false;
      if (data === "ack" && this.pending) this.pending--;
    };
  }
  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.samples[this.used++] = sample;
      this.energy += sample * sample;
      if (this.used !== this.samples.length) continue;
      if (this.pending >= 12) {
        this.port.postMessage({ overflow:true });
        this.active = false;
        return false;
      }
      const block = this.samples;
      this.port.postMessage({ block, rms:Math.sqrt(this.energy / this.used) }, [block.buffer]);
      this.pending++;
      this.samples = new Float32Array(1024);
      this.used = this.energy = 0;
    }
    return true;
  }
}
registerProcessor("lesson-capture",LessonCapture);
