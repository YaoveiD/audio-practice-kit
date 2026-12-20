'use strict';

// The playhead, four pitch shifters and click all share one AudioContext clock.
function beatIndex(grid, seconds) {
  let lo = 0, hi = grid.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid] <= seconds + 1e-7) lo = mid;
    else hi = mid;
  }
  return lo;
}
function songTime(state, when) {
  let t = state.input + Math.max(0, when - state.at) * state.rate;
  const width = state.end - state.start;
  if (width > 0 && t >= state.end) t = state.start + (t - state.start) % width;
  return t;
}

// This function is serialized and runs on the rendering thread. No JS timers
// are needed for clicks, including during background playback and short loops.
function installClick() {
  class Click extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.grid = options.processorOptions.grid;
      this.level = 0;
      this.beat = 0;
      this.port.onmessage = ({ data }) => {
        if ('level' in data) {
          this.level = data.level;
          this.on = data.on;
          this.beat = data.beat || 0;
        } else {
          this.next = data;
        }
      };
    }
    process(inputs, outputs) {
      const out = outputs[0][0];
      if (this.next && currentTime + out.length / sampleRate > this.next.from) {
        this.state = this.next;
        this.next = null;
      }
      const s = this.state;
      if (!s?.playing || !this.level || (!this.on && currentTime >= s.at)) return true;
      const g = this.grid;
      let beat = beatIndex(g, songTime(s, currentTime));
      for (let i = 0; i < out.length; i++) {
        const now = currentTime + i / sampleRate;
        if (now < s.from) continue;
        let age, index;
        if (now < s.at) {
          if (!s.count) continue;
          const elapsed = (now - s.from) / s.interval;
          const tick = Math.floor(elapsed);
          if (tick >= s.count) continue;
          age = (elapsed - tick) * s.interval;
          index = tick + s.firstBeat;
        } else {
          if (!this.on) continue;
          const pos = songTime(s, now);
          if (pos >= s.duration) continue;
          if (pos < g[beat] - 1e-7) beat = beatIndex(g, pos);
          while (beat + 1 < g.length && g[beat + 1] <= pos) beat++;
          age = (pos - g[beat]) / s.rate;
          index = beat;
        }
        if (this.beat && index % 4 !== this.beat - 1) continue;
        if (age < 0 || age > .052) continue;
        const high = index % 4 === 0;
        const phase = 2 * Math.PI * (high ? 1650 : 1120) * age;
        out[i] = this.level * (high ? .62 : .46) * Math.exp(-110 * age)
               * (Math.sin(phase) + .24 * Math.sin(phase * 1.48));
      }
      return true;
    }
  }
  registerProcessor('practice-click', Click);
}

class PracticeEngine {
  constructor(song) {
    this.song = song;
    this.nodes = {};
    this.offset = 0;
    this.playing = false;
    this.rate = 1;
    this.pitch = 1;
    this.start = this.end = 0;
    this.lead = .12;
  }
  async init(progress) {
    clearTimeout(this.idle);
    if (this.loaded) return this.ctx.resume();
    const ctx = this.ctx = new AudioContext({sampleRate: 44100, latencyHint: 'interactive'});
    await ctx.resume();
    if (!ctx.audioWorklet) throw Error('Open the file in a recent version of Chrome, or use HTTPS or localhost.');
    this.master = ctx.createGain();
    this.music = ctx.createGain();
    this.musicMaster = ctx.createGain();
    this.music.connect(this.musicMaster).connect(this.master);
    const limit = ctx.createDynamicsCompressor();
    Object.assign(limit.threshold, {value: -2});
    limit.knee.value = 2;
    limit.ratio.value = 16;
    limit.attack.value = .002;
    limit.release.value = .12;
    this.master.connect(limit).connect(ctx.destination);
    const code = [beatIndex.toString(), songTime.toString(), '(' + installClick + ')()'].join('\n');
    // Chromium treats a file's blob: URL as a different opaque origin.
    await ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(code));
    this.click = new AudioWorkletNode(ctx, 'practice-click', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: {grid: this.song.grid}
    });
    this.click.connect(this.master);
    await this.loadAudio(progress);
    this.loaded = true;
  }
  async loadAudio(progress) {
    const ctx = this.ctx;
    const files = Object.entries(this.song.audio);
    for (let i = 0; i < files.length; i++) {
      const [id, file] = files[i];
      progress?.(i, files.length);
      let data;
      if (typeof file === 'string') {
        if (Uint8Array.fromBase64) data = Uint8Array.fromBase64(file).buffer;
        else {
          const str = atob(file), bytes = new Uint8Array(str.length);
          for (let j=0; j<str.length; j++) bytes[j] = str.charCodeAt(j);
          data = bytes.buffer;
        }
      } else data = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(data);
      const channels = Array.from({length: Math.min(2, decoded.numberOfChannels)},
        (_, c) => decoded.getChannelData(c).slice());
      const node = await SignalsmithStretch(ctx);
      await node.configure({blockMs: 96, intervalMs: 24, splitComputation:true});
      const loaded = await node.addBuffers(channels, channels.map(c => c.buffer));
      this.lead = Math.max(this.lead, await node.latency() + .025);
      const gain = ctx.createGain();
      node.connect(gain).connect(this.music);
      this.nodes[id] = {node, gain, loaded};
    }
  }
  volume(id, level) {
    const target = id === 'master' ? this.master :
      id === 'backing' ? this.musicMaster : this.nodes[id]?.gain;
    if (target) target.gain.setTargetAtTime(level, this.ctx.currentTime, .008);
  }
  metronome(on, level, beat = 0) {
    this.click?.port.postMessage({level, on, beat});
  }
  get position() {
    if (!this.playing) return this.offset;
    return Math.min(this.song.duration, songTime(this.state, this.ctx.currentTime));
  }
  get remaining() {
    if (!this.playing || !this.state.count) return 0;
    const s = this.state;
    return Math.max(0, Math.min(s.count, Math.ceil((s.at-this.ctx.currentTime)/s.interval)));
  }
  schedule(input, bars = 0, continuous = false) {
    const now = this.ctx.currentTime, from = now + this.lead;
    const count = bars * 4, interval = 60 / this.song.bpm / this.rate;
    const at = from + count * interval;
    if (continuous && this.playing && !this.remaining) input = songTime(this.state, at);
    if (this.end > this.start && (input < this.start || input >= this.end)) input = this.start;
    if (count) input = this.song.grid[beatIndex(this.song.grid, input)];
    if (input >= this.song.duration - .001) input = 0;
    this.state = {playing: true, from, at, input, count, interval, rate: this.rate,
      firstBeat: beatIndex(this.song.grid, input) % 4,
      start: this.start, end: this.end, duration: this.song.duration};
    if (!continuous || !this.playing) {
      this.music.gain.cancelScheduledValues(now);
      this.music.gain.setTargetAtTime(0, now, .004);
      this.music.gain.setTargetAtTime(1, at - .009, .002);
    }
    for (const {node} of Object.values(this.nodes)) {
      node.schedule({active:true, output:at, input, rate:this.rate, semitones:this.pitch,
        loopStart:this.start, loopEnd:this.end});
    }
    this.click.port.postMessage(this.state);
    this.playing = true;
  }
  sync() {
    if (this.playing) this.schedule(this.position, this.remaining ? this.state.count/4 : 0, !this.remaining);
  }
  seek(t) {
    this.offset = Math.max(0, Math.min(t, this.song.duration));
    if (this.playing) this.schedule(this.offset);
  }
  pause() {
    if (!this.playing) return;
    this.offset = this.position;
    this.playing = false;
    const now = this.ctx.currentTime;
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setTargetAtTime(0, now, .004);
    for (const {node} of Object.values(this.nodes)) node.stop(now);
    this.click.port.postMessage({playing: false, from: now});
    // Let the fade complete, then stop the four DSP processors while paused.
    this.idle = setTimeout(() => {
      if (!this.playing && this.ctx?.state === 'running') this.ctx.suspend();
    }, 200);
  }
  async dispose() {
    this.pause();
    clearTimeout(this.idle);
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close();
    this.nodes = {};
    this.ctx = this.click = this.master = this.musicMaster = null;
    this.loaded = false;
  }
}
if (typeof module !== 'undefined') module.exports = {beatIndex, songTime, PracticeEngine};
