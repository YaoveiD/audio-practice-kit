// Resample to set pitch, then stretch the entire selected mix as one signal.
// This keeps the backing phase coherent through slowdowns and WAV exports.
function resample(input, factor, wrap) {
  if (factor === 1) return input;
  const n = input[0].length,
    taps = 32,
    phases = 1024;
  const k = filterBank(factor);
  return input.map((ch) => {
    const len = Math.round(ch.length / factor),
      dst = new Float32Array(len),
      padded = new Float32Array(n + 32);
    padded.set(ch, 15);
    if (wrap) {
      padded.set(ch.subarray(-15), 0);
      padded.set(ch.subarray(0, 17), n + 15);
    }
    for (let i = 0; i < len; i++) {
      const pos = i * factor,
        first = Math.floor(pos),
        phase = Math.round((pos - first) * phases) * taps;
      let x = 0;
      for (let j = 0; j < taps; j++) x += padded[first + j] * k[phase + j];
      dst[i] = x;
    }
    return dst;
  });
}
async function render(channels, tempo, semitones, wrap) {
  const sr = 44100,
    n = Math.round(channels[0].length / tempo);
  if (tempo === 1 && semitones === 0) return channels;
  const pitch = Math.pow(2, semitones / 12),
    raised = resample(channels, pitch, wrap);
  // Keep each stretch pass inside the stable range for sustained notes.
  let value = raised;
  const ratio = raised[0].length / n;
  const passes = ratio < 0.18 ? 3 : ratio < 0.37 ? 2 : 1;
  for (let step = 1; step <= passes; step++) {
    const length = step === passes ? n : Math.round(raised[0].length / ratio ** (step / passes));
    value = await stretch(value, length, wrap, step, passes);
  }
  return value;
}
async function stretch(raised, n, wrap, step, passes) {
  const sr = 44100,
    rate = raised[0].length / n,
    pad = sr;
  const input = raised.map((ch) => {
    const x = new Float32Array(ch.length + pad * 2);
    x.set(ch, pad);
    if (wrap)
      for (let i = 0; i < pad; i++) {
        x[pad - 1 - i] = ch[ch.length - 1 - (i % ch.length)];
        x[pad + ch.length + i] = ch[i % ch.length];
      }
    return x;
  });
  self.currentTime = 0;
  const w = new Processor({ numberOfOutputs: 1, outputChannelCount: [2] });
  for (let q = 0; !w.wasmReady; q++) {
    if (q > 1800) throw Error('Audio processor did not start');
    await new Promise((r) => setTimeout(r, 2));
  }
  function send(key, ...args) {
    w.port.onmessage({ data: [42, key, ...args] });
  }
  send('configure', { blockMs: 96, intervalMs: 24, splitComputation: true });
  send('addBuffers', input);
  const dest = [new Float32Array(n), new Float32Array(n)],
    frame = [new Float32Array(128), new Float32Array(128)];
  const at = 0.22,
    pre = 0.31,
    first = Math.round((at + pre) * sr);
  for (let j = 0; j < first + n; j += 128) {
    self.currentTime = j / sr;
    if (j % 262144 === 0)
      self.postMessage({ progress: Math.floor((100 * (step - 1 + j / (first + n))) / passes) });
    if (j === 1280)
      send('schedule', {
        active: true,
        input: 1 - pre * rate,
        output: at,
        rate,
        semitones: 0,
        loopStart: 0,
        loopEnd: 0,
      });
    w.process([[]], [frame], {});
    for (let ch = 0; ch < 2; ch++) {
      let l = Math.max(first - j, 0),
        r = Math.min(128, first + n - j);
      if (l < r) dest[ch].set(frame[ch].subarray(l, r), j + l - first);
    }
  }
  return dest;
}
self.onmessage = async ({ data }) => {
  try {
    const x = await render(data.channels, data.tempo, data.shift, data.wrap);
    let peak = 0;
    for (const c of x) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
    if (!Number.isFinite(peak)) throw Error('Invalid audio');
    const gain = peak > 0.965 ? 0.965 / peak : 1;
    for (const c of x) {
      for (let i = 0; i < c.length; i++) c[i] *= gain;
      for (let i = 0; i < 96; i++) {
        let w = 0.5 - 0.5 * Math.cos((i * Math.PI) / 96);
        c[i] *= w;
        c[c.length - 1 - i] *= w;
      }
    }
    self.postMessage(
      { channels: x },
      x.map((c) => c.buffer)
    );
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
