// Normalized, Blackman-windowed polyphase sinc for independent pitch.
function filterBank(factor) {
  const phases = 1024,
    taps = 32,
    cutoff = Math.min(1, 1 / factor) * 0.975;
  const k = new Float32Array((phases + 1) * taps);
  for (let p = 0; p <= phases; p++) {
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      const t = j - 15 - p / phases;
      const sinc = Math.abs(t) < 1e-8 ? cutoff : Math.sin(Math.PI * t * cutoff) / (Math.PI * t);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * t) / 16) + 0.08 * Math.cos((2 * Math.PI * t) / 16);
      sum += k[p * taps + j] = sinc * w;
    }
    for (let j = 0; j < taps; j++) k[p * taps + j] /= sum;
  }
  return k;
}
