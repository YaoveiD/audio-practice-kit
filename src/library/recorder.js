'use strict';

// The live engine and the offline renderer both use 44.1 kHz.
const takeRate = 44100;
const maxTakeSeconds = 600;

function waveFile(blocks, frames, channels) {
  const header = new DataView(new ArrayBuffer(44)), stride = channels * 3;
  function ascii(offset, value) {
    for (let j = 0; j < value.length; j++) header.setUint8(offset + j, value.charCodeAt(j));
  }
  ascii(0, 'RIFF');
  header.setUint32(4, 36 + frames * stride, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, takeRate, true);
  header.setUint32(28, takeRate * stride, true);
  header.setUint16(32, stride, true);
  header.setUint16(34, 24, true);
  ascii(36, 'data');
  header.setUint32(40, frames * stride, true);
  return new Blob([header, ...blocks], { type: 'audio/wav' });
}

// Keep the original WAV export bounded even for long, slow renders.
function pcm24(channels, start, end, gain = 1) {
  const block = new Uint8Array((end - start) * channels.length * 3);
  let p = 0;
  for (let i = start; i < end; i++) {
    for (let c = 0; c < channels.length; c++) {
      const v = Math.round(Math.min(1, Math.max(-1, channels[c][i] * gain)) * 8388607);
      block[p++] = v;
      block[p++] = v >> 8;
      block[p++] = v >> 16;
    }
  }
  return block;
}
function wavBlob(channels) {
  const frames = channels[0].length, blocks = [], step = 262144;
  for (let i = 0; i < frames; i += step)
    blocks.push(pcm24(channels, i, Math.min(frames, i + step)));
  return waveFile(blocks, frames, channels.length);
}

// Serialized into the AudioWorklet. Sample both inputs in the same render quantum.
// This is a sink. Guitar samples are never sent to the speakers.
function installCapture() {
  class Capture extends AudioWorkletProcessor {
    constructor() {
      super();
      this.pool = [];
      this.allocate();
      this.port.onmessage = ({ data }) => {
        if (data.recycle) this.pool.push(data.recycle);
        else if (data.stop) this.finish();
        else {
          this.start = data.start;
          this.remaining = data.frames;
        }
      };
    }
    allocate() {
      this.block = this.pool.pop() ||
        [new Float32Array(4096), new Float32Array(4096), new Float32Array(4096)];
      this.used = 0;
    }
    flush() {
      if (this.used) this.port.postMessage({ block: this.block, count: this.used },
        this.block.map((channel) => channel.buffer));
    }
    finish() {
      if (this.done) return;
      this.done = true;
      this.flush();
      this.port.postMessage({ done: true });
    }
    process([input, backing], outputs) {
      if (this.done) return false;
      if (!this.remaining) return true;
      const size = outputs[0][0].length;
      const left = backing[0], right = backing[1] || left, guitar = input[0];
      for (let i = Math.max(0, this.start - currentFrame); i < size; i++) {
        this.block[0][this.used] = guitar?.[i] || 0;
        this.block[1][this.used] = left?.[i] || 0;
        this.block[2][this.used] = right?.[i] || 0;
        this.used++;
        if (!--this.remaining) {
          this.finish();
          return false;
        }
        if (this.used === this.block[0].length) {
          this.flush();
          this.allocate();
        }
      }
      return true;
    }
  }
  registerProcessor('take-recorder', Capture);
}

// Keep a single full-precision copy until the take-wide peaks are known.
// Seal small batches into Blobs so the JS heap need not grow with the session.
class TakeBuffer {
  constructor() {
    this.frames = 0;
    this.parts = [];
    this.pending = new Float32Array(32 * 3 * 4096);
    this.used = 0;
    this.inputPeak = this.backingPeak = 0;
  }
  append([guitar, left, right], count) {
    let peak = 0;
    for (let i = 0; i < count; i++) {
      peak = Math.max(peak, Math.abs(guitar[i]));
      this.backingPeak = Math.max(this.backingPeak, Math.abs(left[i]), Math.abs(right[i]));
    }
    this.inputPeak = Math.max(peak, this.inputPeak);
    for (const track of [guitar, left, right]) {
      this.pending.set(track, this.used);
      this.used += 4096;
    }
    this.frames += count;
    if (this.used === this.pending.length) this.seal();
    return peak;
  }
  seal() {
    if (this.used) this.parts.push(new Blob([this.pending.subarray(0, this.used)]));
    this.used = 0;
  }
  files() {
    this.seal();
    const script = [waveFile, pcm24, encodeTake, 'const takeRate = ' + takeRate + ';',
      'onmessage = ({data}) => encodeTake(data).then(postMessage.bind(self), () => postMessage(null));'].join('\n');
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    return new Promise((resolve, reject) => {
      const worker = new Worker(url);
      worker.onmessage = ({ data }) => {
        worker.terminate();
        if (data) resolve(data);
        else reject(Error('Could not encode the take.'));
      };
      worker.onerror = () => { worker.terminate(); reject(Error('Could not save the recording.')); };
      worker.postMessage({ parts: this.parts, frames: this.frames, backingPeak: this.backingPeak });
    }).catch(() => encodeTake(this)).finally(() => URL.revokeObjectURL(url));
  }
}

// Serialize in a worker. Apply one gain to the whole backing, preserving
// dynamics across blocks and the stereo image even when faders sum above 0 dB.
async function encodeTake({ frames, parts, backingPeak }) {
  const backingGain = backingPeak > 1 ? 0.98 / backingPeak : 1;
  const guitar = [], backing = [], mix = [];
  let remaining = frames;
  const l = new Float32Array(4096), r = new Float32Array(4096);
  for (const part of parts) {
    const data = new Float32Array(await part.arrayBuffer());
    const g = [], b = [], m = [];
    for (let p = 0; p < data.length; p += 3 * 4096) {
      const count = Math.min(4096, remaining);
      const input = data.subarray(p, p + 4096);
      const left = data.subarray(p + 4096, p + 8192), right = data.subarray(p + 8192, p + 12288);
      for (let i = 0; i < count; i++) {
        l[i] = 0.61 * input[i] + 0.385 * backingGain * left[i];
        r[i] = 0.61 * input[i] + 0.385 * backingGain * right[i];
      }
      g.push(pcm24([input], 0, count));
      b.push(pcm24([left, right], 0, count, backingGain));
      m.push(pcm24([l, r], 0, count));
      remaining -= count;
    }
    guitar.push(new Blob(g));
    backing.push(new Blob(b));
    mix.push(new Blob(m));
  }
  return {
    Guitar: waveFile(guitar, frames, 1),
    Backing: waveFile(backing, frames, 2),
    Mix: waveFile(mix, frames, 2),
  };
}

async function captureNode(player, stream) {
  const ctx = player.ctx;
  if (!player.hasCapture) {
    const script = '(' + installCapture + ')()';
    await ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(script));
    player.hasCapture = true;
  }
  const mic = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'take-recorder', {
    numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
  });
  // Tap after stem gains and backing mute, before the click and listening volume.
  mic.connect(node, 0, 0);
  player.musicMaster.connect(node, 0, 1);
  node.connect(ctx.destination); // Silent output keeps the sink pulled.
  return {
    node,
    disconnect() {
      mic.disconnect();
      player.musicMaster.disconnect(node);
      node.disconnect();
      node.port.close();
    },
  };
}
