const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const script = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const src = (name) => script('src/library/' + name + '.js');
const sampleRate = 44100;

test('subtract before stretching, change estimates and wrap a marked range', () => {
  const context = { sampleRate };
  const Reader = vm.runInNewContext(src('filter') + '\n' + src('mixer') + '\nMixReader', context);
  const reader = new Reader();
  const tracks = [1, 2, 3, 4, 5, 6].map((n) => Float32Array.from({ length: 16 }, (_, i) => n * (i + 1)));
  const map = { loopStart: 2 / sampleRate, loopEnd: 6 / sampleRate, semitones: 0, rate: 0.5 };
  const out = [new Float32Array(4), new Float32Array(4)];
  reader.set({ original: 1, part: -1, index: 2 });
  assert.equal(reader.fill(tracks, out, map, 8 / sampleRate, 0), 0.5);
  assert.deepEqual([...out[0]], [-10, -12, -6, -8]);
  reader.set({ original: 0, part: 1, index: 4 });
  reader.fill(tracks, out, map, 8 / sampleRate, 0);
  assert.deepEqual([...out[1]], [30, 36, 18, 24]);
  reader.set({ original: 1, part: 0, index: 0 });
  reader.fill(tracks, out, map, 9 / sampleRate, 0);
  assert.deepEqual([...out[0]], [6, 3, 4, 5]);
  assert.equal(reader.fill(tracks, out, { ...map, semitones: 12 }, 8 / sampleRate, 0), 0.25);
  assert.ok(out.every((ch) => ch.every(Number.isFinite)));
});

test('offline rendering follows the requested length and preserves a sustained note', async () => {
  const context = {
    console,
    setTimeout,
    clearTimeout,
    performance,
    TextDecoder,
    TextEncoder,
    atob,
    URL,
    crypto: webcrypto,
    postMessage() {},
  };
  context.self = context;
  vm.createContext(context);
  vm.runInContext(
    [src('worker-pre'), script('vendor/SignalsmithStretch.js'), src('filter'), src('worker-post')].join(
      '\n'
    ),
    context
  );
  const tone = Float32Array.from(
    { length: sampleRate * 3 },
    (_, i) => 0.38 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)
  );
  for (const [speed, pitch] of [
    [1, 0],
    [0.5, 0],
    [0.25, 0],
    [0.5, 1],
    [0.75, -3],
  ]) {
    const [left, right] = await context.render([tone.slice(), tone.slice()], speed, pitch, false);
    assert.equal(left.length, Math.round(tone.length / speed));
    assert.equal(left.length, right.length);
    let crossings = 0,
      first = 0,
      last = 0;
    for (let i = sampleRate / 2; i < left.length - sampleRate / 2; i++) {
      if (left[i] < 0 && left[i + 1] >= 0) {
        last = i - left[i] / (left[i + 1] - left[i]);
        if (!first) first = last;
        crossings++;
      }
    }
    const hz = ((crossings - 1) * sampleRate) / (last - first);
    const cents = 1200 * Math.log2(hz / (220 * 2 ** (pitch / 12)));
    assert.ok(Math.abs(cents) < 4, 'Pitch error in cents: ' + cents);
  }
});
