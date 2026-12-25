import test from 'node:test';
import assert from 'node:assert/strict';
import { attackInfo, scoreXML, tabFingering, tabNotes } from '../desktop/score.js';

test('chord shapes, muted strokes, open strings and rests stay in range', () => {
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

test('technique links span holds and score time includes silence and dead strokes', () => {
  const bar = [[2, 5], null, { note: [2, 7], link: 'slide' }, null, 'rest', null, 'mute', null];
  const attacks = attackInfo(bar);
  assert.equal(attacks[0].startLink, 'slide');
  assert.equal(attacks[1].distance, 2);
  assert.equal(attacks[1].from, 5);
  assert.deepEqual(Array.from(attacks, (n) => n.duration), [4, 4, 4, 4]);
  const shape = tabFingering([bar], -6);
  assert.equal(shape.at(5), 11);
  assert.equal(shape.at(7), 13);
  assert.equal(shape.folded, true);
});

test('MusicXML repeats both parts with technique pairs, pitch and valid note lengths', () => {
  const lead = [[2, 3], { note: [2, 5], link: 'hammer' }, { note: [2, 3], link: 'pull' },
    { note: [2, 7], link: 'slide' }, { note: [2, 9], bend: 2, release: true }, null, 'rest', null];
  const rhythm = [{ note: [[5, 2], [4, 4]], mark: 'pm' }, ...Array(7).fill(null),
    'mute', ...Array(7).fill(null)];
  const xml = scoreXML('A < B & C', 85, 2, [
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
