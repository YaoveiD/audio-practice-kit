// Worklet helper. Read the original and guitar estimate on the same sample
// clock. Mix first so a slow stretch never puts the two parts out of phase.
class MixReader {
  constructor() {
    this.left = new Float32Array(16384);
    this.right = new Float32Array(16384);
    this.end = -Infinity;
    this.sumL = new Float32Array(32768);
    this.sumR = new Float32Array(32768);
    this.sumEnd = -Infinity;
    this.config = { original: 1, part: 0, index: 2 };
  }
  set(config) {
    this.config = config;
    this.active = config.gains
      ?.map((v, i) => ({ index: i * 2, gain: v / 32768 }))
      .filter((e) => e.gain !== 0);
    this.sumEnd = -Infinity;
    this.end = -Infinity;
  }
  // Sum the active stems once on the source sample clock. Pitch conversion then
  // reads one stereo signal, even with a dozen independent faders.
  sum(ch, lo, hi, first, last) {
    const l = this.sumL,
      r = this.sumR,
      mask = l.length - 1,
      n = ch[0].length;
    const width = last - first,
      wrap = width > 0;
    const from = this.sumEnd < lo || this.sumEnd > hi ? lo : this.sumEnd;
    for (let s = from; s < hi; s++) {
      let j = s;
      if (wrap && (j < first || j >= last)) j = first + ((((j - first) % width) + width) % width);
      let x = 0,
        y = 0;
      if (j >= 0 && j < n) {
        for (let k = 0; k < this.active.length; k++) {
          const { index, gain } = this.active[k];
          x += ch[index][j] * gain;
          y += ch[index + 1][j] * gain;
        }
      }
      l[s & mask] = x;
      r[s & mask] = y;
    }
    this.sumEnd = hi;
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
      this.sumEnd = -Infinity;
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
    const multitrack = !!this.active,
      sm = this.sumL.length - 1;
    if (multitrack)
      this.sum(ch, Math.floor(from * pitch) - 15, Math.ceil(end * pitch) + 17, first, last);
    for (let s = from; s < end; s++) {
      const pos = s * pitch,
        base = Math.floor(pos),
        out = s & mask;
      let x = 0,
        y = 0;
      if (multitrack) {
        if (!bank) {
          x = this.sumL[base & sm];
          y = this.sumR[base & sm];
        } else {
          const offset = Math.round((pos - base) * 1024) * 32;
          for (let k = 0; k < 32; k++) {
            const j = (base - 15 + k) & sm,
              w = bank[offset + k];
            x += this.sumL[j] * w;
            y += this.sumR[j] * w;
          }
        }
      } else if (!bank) {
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
