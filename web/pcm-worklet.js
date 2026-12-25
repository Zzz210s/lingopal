// Captures microphone audio as 16-bit PCM mono at the AudioContext sample rate (24000 Hz)
// and posts 20 ms chunks (480 frames) to the main thread as transferable ArrayBuffers.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(480);
    this.len = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      let s = ch[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      this.buf[this.len++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      if (this.len === this.buf.length) {
        const out = this.buf.slice(0);
        this.port.postMessage(out.buffer, [out.buffer]);
        this.len = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm-capture", PcmCaptureProcessor);
