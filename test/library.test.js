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

test('mix stereo faders on the source clock before pitch conversion and looping', () => {
  const Reader = vm.runInNewContext(src('filter') + '\n' + src('mixer') + '\nMixReader', { sampleRate });
  const reader = new Reader(),
    reference = new Reader();
  const tracks = Array.from({ length: 8 }, (_, n) =>
    Int16Array.from({ length: 75000 }, (_, j) => ((j * (n + 1) * 41) % 14253) - 7126)
  );
  const outputs = () => [new Float32Array(4096), new Float32Array(4096)];
  const actual = outputs(),
    expected = outputs();
  for (const gains of [
    [0, 1, 0.5, 0.75],
    [1, 0, 0, 0],
    [0, 0, 0, 0],
  ]) {
    const mix = [0, 1].map((c) =>
      Float32Array.from(tracks[c], (_, j) =>
        gains.reduce((sum, g, i) => sum + (g * tracks[2 * i + c][j]) / 32768, 0)
      )
    );
    reader.set({ gains });
    reference.set({ original: 1, part: 0, index: 0 });
    for (const semitones of [0, 1, -7, 12]) {
      for (const loop of [false, true]) {
        const map = { loopStart: loop ? 0.2 : 0, loopEnd: loop ? 1.1 : 0, semitones, rate: 0.5 };
        for (const time of [0, 0.25, 0.251, 0.8, 1.09, 1.11, 0.21, 1.8]) {
          const rate = reader.fill(tracks, actual, map, time, 0.025);
          assert.equal(rate, reference.fill(mix, expected, map, time, 0.025));
          for (const c of [0, 1]) {
            assert.ok(actual[c].every((v, i) => Math.abs(v - expected[c][i]) < 1e-6));
          }
        }
      }
    }
  }
});

test('solo overrides a mute temporarily and rhythm practice keeps melodic parts', () => {
  const state = [
    { mute: true, db: 0, solo: false },
    { mute: true, db: -6, solo: false },
    { mute: false, db: 0, solo: false },
  ];
  const roles = ['rhythm', 'lead', 'keys'];
  const context = {
    bank: () => ({ tracks: roles.map((role) => ({ role, muted: role !== 'keys' })) }),
    detailed: () => true,
    current: 'song',
    setId: 'session',
  };
  const code = src('console').split('function refreshFaders')[0];
  const api = vm.runInNewContext(
    code + '\nfunction refreshFaders(){};({mixGains,faders,applyPreset})',
    context
  );
  state.forEach((f, i) => Object.assign(api.faders()[i], f));
  assert.deepEqual([...api.mixGains()], [0, 0, 1]);
  api.faders()[1].solo = true;
  assert.deepEqual([...api.mixGains()], [0, 10 ** (-6 / 20), 0]);
  api.applyPreset('rhythm');
  assert.deepEqual([...api.mixGains()], [0, 10 ** (-6 / 20), 1]);
  api.applyPreset('reset');
  assert.deepEqual([...api.mixGains()], [0, 0, 1]);
  api.applyPreset('cut');
  assert.deepEqual([...api.mixGains()], [1, 1, 0]);
});

function tabHelpers() {
  const context = {
    $: () => ({}),
    beatIndex: require('../src/engine.js').beatIndex,
    song: () => ({ bpm: 120 }),
  };
  return vm.runInNewContext(src('tab') + '\n({tabTime, tabOffset, tabFingering, tabNotes})', context);
}

test('loops and cursor interpolate the same irregular beats down to sixteenths', () => {
  const { tabTime, tabOffset } = tabHelpers();
  const clip = { start: 8, tabBeats: [8, 8.46, 9.04, 9.51, 10.01] };
  assert.equal(tabTime(clip, 4), 10.01);
  assert.ok(Math.abs(tabTime(clip, 1.25) - 8.605) < 1e-8);
  for (let i = 0; i <= 16; i++) {
    const beat = i / 4;
    assert.ok(Math.abs(tabOffset(clip, tabTime(clip, beat)) - beat) < 1e-7);
  }
  assert.equal(tabTime({ start: 1 }, 3), 2.5);
  assert.equal(tabOffset({ start: 1 }, 2.5), 3);
});

test('chord shapes, muted strokes, open strings and rests stay in range', () => {
  const { tabFingering, tabNotes } = tabHelpers();
  const chord = [[5, 2], [4, 4], [3, 4]];
  const tab = [['rest', chord, null, 'mute', [6, 0], null, [1, 24], null]];
  assert.equal(tabNotes(chord).length, 3);
  assert.equal(tabNotes('rest').length, 0);
  assert.equal(tabNotes('mute').length, 0);
  for (let shift = -24; shift <= 24; shift++) {
    const { low, high, at } = tabFingering(tab, shift);
    assert.ok(low >= 0 && high <= 24);
    for (const fret of [0, 2, 4, 24]) {
      assert.ok(at(fret) >= low && at(fret) <= high);
      assert.equal(Math.abs(at(fret) - fret - shift) % 12, 0);
    }
  }
  assert.equal(tabFingering([[[4, 0]]], -1).folded, true);
  assert.equal(tabFingering([[chord]], 1).at(2), 3);
  assert.ok(Number.isFinite(tabFingering([['mute', 'rest']], 0).high));
});

function scoreHelpers() {
  const context = { $: () => ({}), current: 'demo', song: () => ({
    tabParts: { left: { label: 'Rhythm' }, right: { label: 'Lead' } }
  }) };
  return vm.runInNewContext(src('score') + '\n' + src('tab') +
    '\n({scoreXML, attackInfo, scoreParts, activePart, shownParts, partChoices, stackedSongs,' +
    ' tabFingering, use: clip => { lesson = clip; }})', context);
}

test('stacking scores and changing the focal part leaves source patterns alone', () => {
  const a = scoreHelpers();
  const clip = { focus: 'right', tabs: {
    right: { tab: [[[1, 9], ...Array(15).fill(null)]] },
    left: { tab: [[{ note: [[5, 1], [4, 3]], mark: 'down' }, ...Array(7).fill(null)]] },
  } };
  const original = JSON.stringify(clip);
  a.use(clip);
  assert.equal(a.shownParts()[0].label, 'Lead');
  a.partChoices.set('demo', 'left');
  assert.equal(a.shownParts()[0].label, 'Rhythm');
  a.stackedSongs.add('demo');
  assert.deepEqual(Array.from(a.shownParts(), (s) => s.tab[0].length), [8, 16]);
  assert.equal(a.activePart(a.shownParts()).label, 'Rhythm');
  assert.equal(JSON.stringify(clip), original);
  assert.equal(a.scoreParts({ tab: clip.tabs.left.tab })[0].label, 'Guitar');
});

test('technique links span holds and score time includes silence and dead strokes', () => {
  const a = scoreHelpers();
  const bar = [[2, 5], null, { note: [2, 7], link: 'slide' }, null, 'rest', null, 'mute', null];
  const attacks = a.attackInfo(bar);
  assert.equal(attacks[0].startLink, 'slide');
  assert.equal(attacks[1].distance, 2);
  assert.equal(attacks[1].from, 5);
  assert.deepEqual(Array.from(attacks, (n) => n.duration), [4, 4, 4, 4]);
  const shape = a.tabFingering([bar], -6);
  assert.equal(shape.at(5), 11);
  assert.equal(shape.at(7), 13);
  assert.equal(shape.folded, true);
});

test('MusicXML repeats both parts with technique pairs, pitch and valid note lengths', () => {
  const a = scoreHelpers();
  const lead = [[2, 3], { note: [2, 5], link: 'hammer' }, { note: [2, 3], link: 'pull' },
    { note: [2, 7], link: 'slide' }, { note: [2, 9], bend: 2, release: true }, null, 'rest', null];
  const rhythm = [{ note: [[5, 2], [4, 4]], mark: 'pm' }, ...Array(7).fill(null),
    'mute', ...Array(7).fill(null)];
  const xml = a.scoreXML('A < B & C', 85, 2, [
    { label: 'R & L', tab: [rhythm] }, { label: 'Lead', tab: [lead] }
  ], 1);
  assert.match(xml, /A &lt; B &amp; C/);
  assert.match(xml, /R &amp; L/);
  assert.match(xml, /<sound tempo="85"/);
  assert.match(xml, /<string>5<\/string><fret>3<\/fret>/);
  assert.equal((xml.match(/<score-part id=/g) || []).length, 2);
  assert.equal((xml.match(/<measure number=/g) || []).length, 4);
  for (const tag of ['slide', 'hammer-on', 'pull-off'])
    for (const side of ['start', 'stop'])
      assert.equal(xml.split('<' + tag + ' type="' + side + '"').length - 1, 2);
  assert.equal(xml.split('<bend-alter>2</bend-alter>').length - 1, 4);
  assert.equal(xml.split('<release/>').length - 1, 2);
  assert.equal(xml.split('<notehead>x</notehead>').length - 1, 2);
  for (const [, bar] of xml.matchAll(/<measure [^>]+>(.*?)<\/measure>/g)) {
    const beats = [...bar.matchAll(/<note>(.*?)<\/note>/g)]
      .filter(([, note]) => !note.includes('<chord/>'))
      .reduce((t, [, note]) => t + Number(note.match(/<duration>(\d+)</)[1]), 0);
    assert.equal(beats, 16);
  }
});
