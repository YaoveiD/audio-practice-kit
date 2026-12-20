const test = require('node:test');
const assert = require('node:assert/strict');
const {songTime, beatIndex, PracticeEngine} = require('../src/engine.js');

const grid = [0, .49, 1.002, 1.499, 2.001, 2.50, 3, 3.499, 4];
const song = {grid, duration:4, bpm:120};

test('beat lookup follows the measured grid and accepts exact downbeats', () => {
  assert.equal(beatIndex(grid, -.1), 0);
  assert.equal(beatIndex(grid, .49), 1);
  assert.equal(beatIndex(grid, 1), 1);
  assert.equal(beatIndex(grid, 1.002), 2);
  assert.equal(beatIndex(grid, 10), 8);
});

test('count-in holds the playhead and speed is independent of transposition', () => {
  const s = {at: 4, input: 2, rate: .75, start:0, end:0, pitch:1};
  assert.equal(songTime(s, 2), 2);
  assert.equal(songTime(s, 4), 2);
  assert.equal(songTime(s, 6), 3.5);
  assert.equal(songTime({...s, pitch:0}, 6), 3.5);
});

test('an A–B loop wraps exactly at B and after many cycles', () => {
  const s = {at: 10, input: 1, rate:1.5, start:1, end:4};
  assert.equal(songTime(s, 12), 1);
  assert.equal(songTime(s, 112.5), 1.75);
});

function stubPlayer() {
  const player = new PracticeEngine(song);
  const calls = [];
  player.ctx = {currentTime:2};
  player.music = {gain:{cancelScheduledValues(){}, setTargetAtTime(){}}};
  player.click = {port:{postMessage(m){ calls.push(m); }}};
  for(const k of ['voice','band','rhythm','solo']) {
    player.nodes[k] = {node:{schedule(m){calls.push(m);},stop(){}}};
  }
  return {player,calls};
}
test('all stems and the click use the same clock, rate and loop', () => {
  const {player,calls} = stubPlayer();
  player.start = .49; player.end = 3;
  player.rate = .5;
  player.schedule(1.21,2);
  const click = calls.pop();
  assert.equal(click.count,8);
  assert.ok(Math.abs(click.at-10.12)<1e-9);
  assert.equal(player.remaining,8);
  assert.equal(calls.length,4);
  for(const stem of calls) {
    assert.equal(stem.output, click.at);
    assert.equal(stem.input, 1.002);
    assert.equal(stem.rate, .5);
    assert.equal(stem.semitones,1);
    assert.deepEqual([stem.loopStart,stem.loopEnd],[click.start,click.end]);
  }
  player.ctx.currentTime = 11.12;
  player.pause();
  assert.ok(Math.abs(player.position-1.502)<1e-6);
  player.ctx.currentTime = 20;
  assert.ok(Math.abs(player.position-1.502)<1e-6);
});

test('changing speed keeps position at the scheduled handover', () => {
  const {player} = stubPlayer();
  player.schedule(.49);
  player.ctx.currentTime = 3;
  const old = player.state;
  player.rate = .25;
  player.sync();
  assert.equal(player.state.input,songTime(old,player.state.at));
  assert.equal(player.state.rate,.25);
});

test('a pickup on beat four also aligns the count-in accent', () => {
  const {player} = stubPlayer();
  player.schedule(grid[3],1);
  assert.equal(player.state.firstBeat,3);
  assert.equal(player.state.count,4);
  assert.equal(player.position,grid[3]);
});

test('metronome can be limited to one beat of each bar', () => {
  const {player,calls} = stubPlayer();
  player.metronome(true, .52, 3);
  assert.deepEqual(calls.pop(), {level:.52, on:true, beat:3});
});

test('backing mute is separate from the click output', () => {
  const {player} = stubPlayer();
  const calls = [];
  player.musicMaster = {gain:{setTargetAtTime(value){calls.push(['backing',value]);}}};
  player.master = {gain:{setTargetAtTime(value){calls.push(['master',value]);}}};
  player.volume('backing',0);
  player.volume('master',.7);
  assert.deepEqual(calls, [['backing',0],['master',.7]]);
});
