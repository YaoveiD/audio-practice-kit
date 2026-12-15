// Worklet helper. Read the original and guitar estimate on the same sample
// clock. Mix first so a slow stretch never puts the two parts out of phase.
class MixReader {
  constructor() {
    this.left = new Float32Array(16384);
    this.right = new Float32Array(16384);
    this.end = -Infinity;
    this.config = { original: 1, part: 0, index: 2 };
  }
  set(config) {
    this.config = config;
    this.end = -Infinity;
  }
  fill(ch, outputs, map, time, latency) {
    const { original, part, index } = this.config;
    const size = outputs[0].length;
    const pitch = 2 ** (map.semitones / 12);
    const wrap = map.loopEnd > map.loopStart;
    const first = Math.round(map.loopStart * sampleRate),
      last = Math.round(map.loopEnd * sampleRate);
    const n = ch[0].length;
    if (pitch !== this.pitch || wrap !== this.wrap || first !== this.first || last !== this.last) {
      this.kernel = pitch === 1 ? null : filterBank(pitch);
      this.end = -Infinity;
      this.pitch = pitch;
      this.wrap = wrap;
      this.first = first;
      this.last = last;
    }
    // A rolling cache avoids resampling the entire analysis window every 128 samples.
    const end = Math.round((time / pitch + latency) * sampleRate),
      start = end - size;
    const from = this.end < start || this.end > end ? start : this.end;
    const a = ch[0],
      b = ch[1],
      c = ch[index],
      d = ch[index + 1],
      l = this.left,
      r = this.right;
    const width = last - first,
      mask = l.length - 1,
      bank = this.kernel;
    for (let s = from; s < end; s++) {
      const pos = s * pitch,
        base = Math.floor(pos),
        out = s & mask;
      let x = 0,
        y = 0;
      if (!bank) {
        let j = base;
        if (wrap && (j < first || j >= last)) j = first + ((((j - first) % width) + width) % width);
        if (j >= 0 && j < n) {
          x = a[j] * original + c[j] * part;
          y = b[j] * original + d[j] * part;
        }
      } else {
        const offset = Math.round((pos - base) * 1024) * 32;
        for (let k = 0; k < 32; k++) {
          let j = base - 15 + k;
          if (wrap && (j < first || j >= last)) j = first + ((((j - first) % width) + width) % width);
          if (j < 0 || j >= n) continue;
          const w = bank[offset + k];
          x += (a[j] * original + c[j] * part) * w;
          y += (b[j] * original + d[j] * part) * w;
        }
      }
      l[out] = x;
      r[out] = y;
    }
    this.end = end;
    const left = outputs[0],
      right = outputs[1];
    for (let j = 0; j < size; j++) {
      const k = (start + j) & mask;
      left[j] = l[k];
      right[j] = r[k];
    }
    return map.rate / pitch;
  }
}
