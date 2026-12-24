const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../src/library/recorder.js'), 'utf8');
const { installCapture, TakeBuffer, wavBlob, encodeTake } = vm.runInNewContext(
  code + '\n({ installCapture, TakeBuffer, wavBlob, encodeTake })', { Blob }
);

function recorder(start, frames) {
  const messages = [];
  let Processor;
  const scope = {
    currentFrame: 0,
    AudioWorkletProcessor: class {
      port = { postMessage: (m, transfer) => messages.push(structuredClone(m, { transfer })) };
    },
    registerProcessor(name, ctor) {
      assert.equal(name, 'take-recorder');
      Processor = ctor;
    },
  };
  vm.runInNewContext('(' + installCapture + ')()', scope);
  const node = new Processor();
  const send = (data) => node.port.onmessage({ data });
  send({ start, frames });
  function render(guitar, backing) {
    const silence = new Float32Array(128);
    const live = node.process([guitar, backing], [[silence]]);
    assert.ok(!silence.some(Boolean), 'no playback of the input');
    scope.currentFrame += silence.length;
    return live;
  }
  return { render, send, messages };
}

test('punch in on the transport frame and stop exactly, even inside a render quantum', () => {
  const { render, messages, send } = recorder(199, 4096 * 2 + 11);
  const input = Float32Array.from({ length: 128 }, (_, i) => i);
  const left = input.map((n) => n + 200), right = input.map((n) => n + 400);
  let steps = 0;
  while (render([input], [left, right])) assert.ok(steps++ < 100);
  send({ stop: true });
  assert.deepEqual(messages.map((x) => x.count || x.done), [4096, 4096, 11, true]);
  for (const { block, count } of messages.slice(0, -1)) {
    for (let i = 0; i < count; i++) {
      const target = (199 + i) % 128;
      assert.deepEqual(block.map((ch) => ch[i]), [target, target + 200, target + 400]);
    }
  }
});

test('manual stop flushes once and absent inputs stay silent when buffers are recycled', () => {
  const { render, messages, send } = recorder(0, 44100);
  const data = new Float32Array(128).fill(0.375);
  for (let i = 0; i < 32; i++) render([data], [data]);
  assert.equal(messages[0].block[2][0], 0.375);
  send({ recycle: messages[0].block });
  for (let i = 0; i < 33; i++) render([], []);
  send({ stop: true });
  send({ stop: true });
  assert.equal(render([], []), false);
  assert.deepEqual(messages.map((x) => x.count || x.done), [4096, 4096, 128, true]);
  for (const ch of messages[2].block) assert.ok(!ch.subarray(0, 128).some(Boolean));
});

async function parse(file, channels, frames) {
  const b = Buffer.from(await file.arrayBuffer()), bytes = 3 * channels * frames;
  assert.equal(b.toString('ascii', 0, 4), 'RIFF');
  assert.equal(b.length, bytes + 44);
  assert.equal(b.readUInt32LE(4), b.length - 8);
  assert.equal(b.readUInt16LE(20), 1);
  assert.equal(b.readUInt16LE(22), channels);
  assert.equal(b.readUInt32LE(24), 44100);
  assert.equal(b.readUInt32LE(28), 44100 * 3 * channels);
  assert.equal(b.readUInt16LE(32), 3 * channels);
  assert.equal(b.readUInt16LE(34), 24);
  assert.equal(b.readUInt32LE(40), bytes);
  return (i, c = 0) => b.readIntLE(44 + 3 * (i * channels + c), 3) / 8388607;
}

test('independent PCM24 tracks and centered mix stay aligned across chunks and a partial tail', async () => {
  const take = new TakeBuffer();
  const block = [0.375, -0.625, 0.25].map((v) => new Float32Array(4096).fill(v));
  for (let i = 0; i < 32; i++) take.append(block, 4096);
  take.append([[-0.5, 0], [0, 1], [0, -1]], 2);
  const n = 32 * 4096 + 2;
  take.seal();
  const { Guitar, Backing, Mix } = await encodeTake(take);
  const g = await parse(Guitar, 1, n), b = await parse(Backing, 2, n), m = await parse(Mix, 2, n);
  assert.ok(Math.abs(g(n - 3) - 0.375) < 1e-7);
  assert.ok(Math.abs(b(n - 3) + 0.625) < 1e-7);
  assert.ok(Math.abs(b(n - 3, 1) - 0.25) < 1e-7);
  assert.equal(b(n - 2), 0);
  assert.equal(b(n - 2, 1), 0);
  assert.equal(g(n - 1), 0);
  assert.equal(m(n - 2, 1), m(n - 2));
  assert.ok(Math.abs(m(n - 1, 1) + 0.385) < 1e-7);
  assert.equal(take.inputPeak, 0.5);
  assert.equal(take.backingPeak, 1);
});

test('one loud peak reduces the whole backing without clipping or changing the guitar', async () => {
  const take = new TakeBuffer();
  take.append([new Float32Array(4096).fill(0.5), new Float32Array(4096).fill(0.4),
    new Float32Array(4096).fill(-0.2)], 4096);
  take.seal();
  take.append([[0.5], [2], [-1]], 1);
  take.seal();
  const { Guitar, Backing, Mix } = await encodeTake(take);
  const b = await parse(Backing, 2, 4097), g = await parse(Guitar, 1, 4097);
  const m = await parse(Mix, 2, 4097);
  assert.ok(Math.abs(b(0) - 0.196) < 1e-7);
  assert.ok(Math.abs(b(0, 1) + 0.098) < 1e-7);
  assert.ok(Math.abs(b(4096) - 0.98) < 1e-7);
  assert.ok(Math.abs(g(4096) - 0.5) < 1e-7);
  assert.ok(Math.abs(m(4096) - 0.61 * 0.5 - 0.385 * 0.98) < 1e-7);
});

test('existing stereo export still handles signed PCM, clipping and the last short block', async () => {
  const n = 262145;
  const left = new Float32Array(n), right = new Float32Array(n);
  left[n - 1] = -1.5;
  right[n - 1] = 1.5;
  const read = await parse(wavBlob([left, right]), 2, n);
  assert.equal(read(n - 1), -1);
  assert.equal(read(n - 1, 1), 1);
});
