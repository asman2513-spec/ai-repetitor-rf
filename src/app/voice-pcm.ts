// Average each source interval before decimation (including fractional boundaries at 44.1 kHz).
export function speechPcm(frames: Float32Array[], rate: number): ArrayBuffer {
  const input = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let offset = 0;
  for (const frame of frames) { input.set(frame, offset); offset += frame.length; }
  const ratio = rate / 16000;
  const length = Math.min(480000, Math.floor(input.length / ratio));
  const samples = new Float32Array(length);
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const end = Math.min(input.length, (i + 1) * ratio);
    let sum = 0;
    for (let pos = i * ratio; pos < end;) {
      const next = Math.min(end, Math.floor(pos) + 1);
      sum += input[Math.floor(pos)] * (next - pos);
      pos = next;
    }
    samples[i] = sum / ratio;
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  const gain = Math.min(8, 0.9 / (peak || 1));
  const pcm = new DataView(new ArrayBuffer(length * 2));
  samples.forEach((value, i) => pcm.setInt16(i * 2, Math.round(value * gain * 32767), true));
  return pcm.buffer;
}
