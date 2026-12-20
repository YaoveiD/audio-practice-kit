'use strict';
const $ = (id) => document.getElementById(id);
const icons = {
  queue:
    '<path d="M3 5h18M3 11h12M3 17h9"/><path fill="currentColor" stroke="none" d="M16 13v9l7-4.5z"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  metro: '<path d="M3 21 9 3h6l6 18ZM11 17 20 5M8 17h8"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h10M18 18h2"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  ear: '<path d="M4 11a8 8 0 1 1 13.6 5.7C15.7 18 15 22 11 22c-2 0-3.5-1-4-3M8 11a4 4 0 1 1 7.2 2.4l-2.5 2.8M8 11c.2 1.3 2.2 1.5 2 3"/>',
  volume:
    '<path d="m4 9 4 0 5-4v14l-5-4H4z" fill="currentColor"/><path d="M16.5 9a4.7 4.7 0 0 1 0 6M19 6a8.7 8.7 0 0 1 0 12"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/><path d="m16 10 5 5m0-5-5 5"/>',
  repeat: '<path d="M4 11V9a3 3 0 0 1 3-3h13m-3-3 3 3-3 3m3 4v2a3 3 0 0 1-3 3H4m3 3-3-3 3-3"/>',
  shuffle:
    '<path d="M3 6h3c5 0 6 12 12 12h3m-3-3 3 3-3 3M3 18h3c2 0 3.3-1.8 4.2-3.4M14 9c1.1-2 2.1-3 4-3h3m-3-3 3 3-3 3"/>',
  close: '<path d="M5 5l14 14M5 19 19 5"/>',
  prev: '<path fill="currentColor" stroke="none" d="M6 5h2v14H6zm2.4 7L19 5v14z"/>',
  next: '<path fill="currentColor" stroke="none" d="M16 5h2v14h-2zM5 5l10.6 7L5 19z"/>',
  play: '<path fill="currentColor" stroke="none" d="M6 3.8v16.4L20 12z"/>',
  pause: '<path fill="currentColor" stroke="none" d="M5.5 4h4.8v16H5.5zm8.2 0h4.8v16h-4.8z"/>',
};
function svg(name) {
  return (
    '<svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    icons[name] +
    '</svg>'
  );
}
document
  .querySelectorAll('[data-icon]')
  .forEach((el) => el.insertAdjacentHTML('afterbegin', svg(el.dataset.icon)));
const ids = Object.keys(SONGS);
let methods = {},
  markA = null,
  markB = null;
let current = ids[0],
  part = 'full',
  mode = 'back',
  method = '',
  chosen = '';
let setId = Object.keys(SONGS[current].sets || {})[0] || '';
const bank = () => song().sets?.[setId];
const detailed = () => isFull() && !!bank();
let rate = 1,
  clickOn = false,
  clickVolume = 0.52,
  clickBeat = 0,
  backingMuted = false,
  repeat = false,
  shuffle = false,
  shuffled = [],
  historyIds = [];
let pitchBySong = Object.fromEntries(ids.map((k) => [k, SONGS[k].pitch || 0]));
let engine = null,
  ready = null,
  loading = false,
  wantsPlay = false,
  position = 0,
  volume = 0.85;
let exporting = false,
  toastTimer,
  scrubbing = false,
  lastPlayhead = -1;
const song = () => SONGS[current];
const isFull = () => part === 'full';
const pitch = () => pitchBySong[current];
const passage = () => (isFull() ? song() : song().clips[part]);
const duration = () => passage().duration;
const selection = () => markA !== null && markB !== null;
const hasStems = () => Object.keys(methods).length > 0;
const roundedTime = (t) => time(Math.round(t));
const time = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
const press = (node, on) => node.setAttribute('aria-pressed', String(on));
function paint(el) {
  const n = ((el.value - el.min) / (Number(el.max) - el.min)) * 100;
  el.style.setProperty('--pct', n + '%');
}
function notice(str, ms = 2500) {
  clearTimeout(toastTimer);
  $('status').textContent = str;
  $('status').hidden = !str;
  if (ms) toastTimer = setTimeout(() => ($('status').hidden = true), ms);
}
let clockFrame = 0;
function frameClock() {
  clockFrame = 0;
  if (!engine?.playing || document.hidden) return;
  tick();
  if (engine?.playing && !clockFrame) clockFrame = requestAnimationFrame(frameClock);
}
function updatePlay() {
  const playing = !!engine?.playing;
  if (playing && !clockFrame) clockFrame = requestAnimationFrame(frameClock);
  document.body.classList.toggle('running', playing);
  const icon = loading && wantsPlay ? 'busy' : playing ? 'pause' : 'play';
  if ($('toggle').dataset.state !== icon) {
    $('toggle').dataset.state = icon;
    $('toggle').innerHTML = icon === 'busy' ? '<span class="spinner"></span>' : svg(icon);
    $('toggle').setAttribute(
      'aria-label',
      icon === 'busy' ? 'Cancel playback' : playing ? 'Pause' : 'Play'
    );
  }
  document.title = (playing ? '▶ ' : '') + song().title + ' · Soundcheck';
}
function updateClock(value, force = false) {
  if (scrubbing && !force) return;
  const t = Math.max(0, Math.min(duration(), value));
  const ratio = Math.round((t / duration()) * 10000);
  // The tab can advance on a finer time grid than the seek slider.
  if (!$('lesson').hidden) followTab(t);
  if (!force && lastPlayhead === ratio) return;
  lastPlayhead = ratio;
  if (isFull()) drawPosition(t);
  $('seek').value = ratio;
  paint($('seek'));
  // Match the ruler and cue points at every playback speed.
  $('at').textContent = time(t);
  $('duration').textContent = roundedTime(duration());
  $('seek').setAttribute('aria-valuetext', $('at').textContent + ' of ' + $('duration').textContent);
}
function updateControls() {
  $('speed').value = Math.round(rate * 100);
  $('rateText').textContent = $('speed').value + '%';
  $('amountText').textContent = $('amount').value + '%';
  $('amount').disabled = mode !== 'back';
  const tip = mode === 'mix' ? 'Original bypasses separation. Choose Backing or Removed part to compare.'
    : mode === 'back' && +$('amount').value === 0 ? 'Raise Guitar removal to hear the difference.'
    : 'Switch tools with the number keys. The playhead and loop stay in place.';
  if ($('compareTip').textContent !== tip) $('compareTip').textContent = tip;
  $('pitch').textContent =
    song().keyNames?.[pitch()] ??
    (pitch() === 0 ? 'Original' : (pitch() > 0 ? '+' : '') + pitch() + ' st');
  $('pitch').setAttribute('aria-label', 'Transpose ' + pitch() + ' semitones. Reset to original key');
  $('down').disabled = pitch() <= -12;
  $('up').disabled = pitch() >= 12;
  $('bpm').textContent = Number((song().bpm * rate).toFixed(1)) + ' BPM';
  for (const el of document.querySelectorAll('#modes button')) press(el, el.dataset.mode === mode);
  for (const el of document.querySelectorAll('#presets button'))
    press(el, Number(el.value) === Math.round(rate * 100));
  press($('metro'), clickOn);
  for (const el of document.querySelectorAll('#clickBeat button'))
    press(el, Number(el.dataset.beat) === clickBeat);
  $('clickVolume').value = Math.round(clickVolume * 100);
  $('clickValue').textContent = $('clickVolume').value + '%';
  paint($('clickVolume'));
  press($('backingMute'), backingMuted);
  $('backingMute').textContent = 'M';
  $('backingMute').setAttribute('aria-label', backingMuted ? 'Unmute all backing tracks' : 'Mute all backing tracks');
  $('backingMute').title = backingMuted ? 'Unmute all backing tracks' : 'Mute all backing tracks';
  press($('loop'), repeat);
  press($('shuffle'), shuffle);
  for (const button of $('method').children) press(button, button.dataset.method === method);
  $('clock').title = 'Source time · ' + roundedTime(duration() / rate) + ' at current speed';
  $('ab').hidden = !isFull();
  if (detailed()) drawLoop();
  if (!$('lesson').hidden) updateTabLoop();
  $('ab').textContent = markA === null ? 'A–B' : markB === null ? 'A…' : 'A–B';
  press($('ab'), selection());
  $('ab').title =
    markA === null ? 'Set loop start ([)' : markB === null ? 'Set loop end (])' : 'Clear loop (Esc)';
  $('markers').hidden = markA === null;
  $('markers').style.left = (markA / duration()) * 100 + '%';
  $('markers').style.width = (((markB ?? markA) - markA) / duration()) * 100 + '%';
  $('markers').classList.toggle('single', markB === null);
  $('where').textContent = selection()
    ? 'Loop  ·  ' +
      time(markA) +
      ' – ' +
      roundedTime(markB) +
      '  ·  ' +
      roundedTime((markB - markA) / rate) +
      ' at current speed'
    : isFull()
    ? roundedTime(duration()) + '  ·  ' + song().bpm + ' BPM  ·  Full song'
    : time(passage().start) +
      ' – ' +
      roundedTime(passage().start + duration()) +
      '  ·  ' +
      (passage().bars ? passage().bars + ' bars' : 'Excerpt');

  paint($('speed'));
  paint($('amount'));
  paint($('volume'));
  updateClock(engine?.position ?? position, true);
}
function normalize(s) {
  return s.trim().toLowerCase().replace(/[’'‘]/g, '').replace(/\s+/g, ' ');
}
function visibleSongs() {
  const q = normalize($('search').value);
  return ids.filter((k) => normalize(SONGS[k].title + ' ' + SONGS[k].artist).includes(q));
}
function drawQueue() {
  const rows = visibleSongs(),
    list = $('queue');
  list.replaceChildren();
  $('nSongs').textContent =
    rows.length +
    (rows.length === 1 ? ' song' : ' songs') +
    '  ·  ' +
    time(rows.reduce((n, k) => n + SONGS[k].duration, 0));
  for (const id of rows) {
    const s = SONGS[id],
      el = document.createElement('button');
    el.className = 'track';
    el.dataset.song = id;
    el.setAttribute('aria-current', String(current === id));
    el.innerHTML =
      '<span class="thumb"><img alt=""><span class="playing" aria-hidden="true">' +
      (current === id ? '<i></i><i></i><i></i>' : svg('play')) +
      '</span></span><span class="text"><strong></strong><small></small></span><time></time>';
    el.querySelector('img').src = s.cover;
    el.querySelector('strong').textContent = s.title;
    el.querySelector('small').textContent = s.artist;
    el.querySelector('time').textContent = roundedTime(s.duration);
    el.onclick = () => choose(id);
    list.append(el);
  }
  if (!rows.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No songs found. Try a different title or artist.';
    list.append(p);
  }
  const active = list.querySelector('[aria-current=true]');
  if (active && list.clientHeight && active.offsetTop + active.offsetHeight > list.clientHeight)
    list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
}
function drawSong() {
  const s = song();
  $('title').textContent = $('nowTitle').textContent = s.title;
  $('artist').textContent = $('nowArtist').textContent = s.artist;
  $('art').src = $('mini').src = s.cover;
  $('art').alt = s.title + ' artwork';

  $('credit').href = s.url || '#';
  $('credit').textContent = s.source || 'Audio source';
  $('credit').hidden = !s.url;
  $('artCredit').href = s.artSource || '#';
  $('artCredit').hidden = !s.artSource;
  $('creditSep').hidden = !s.url || !s.artSource;
  $('credits').hidden = !s.url && !s.artSource;
  $('technique').textContent =
    s.notes ||
    'Select a separation method in Guitar mix when the song offers more than one. Use the number keys to compare them during playback.';
  methods = passage().methods;
  const options = Object.keys(methods);
  method = (options.includes(chosen) ? chosen : passage().preferred) || options[0] || '';
  if (!hasStems() || (mode === 'mix' && !detailed() && options.length > 1)) mode = 'back';
  $('method').replaceChildren();
  for (const [i, key] of options.entries()) {
    const b = document.createElement('button');
    b.dataset.method = key;
    if (i < 9) {
      const shortcut = document.createElement('kbd');
      shortcut.textContent = i + 1;
      b.setAttribute('aria-keyshortcuts', String(i + 1));
      b.append(shortcut);
    }
    b.append(methods[key]);
    b.onclick = () => setMethod(key);
    $('method').append(b);
  }
  $('method').hidden = options.length < 2;
  $('modes').hidden = $('amountRow').hidden = !hasStems();
  $('mixHeading').textContent = options.length > 1 ? 'Separation' : 'Guitar mix';
  $('compareTip').hidden = options.length < 2;

  $('hint').textContent =
    passage().hint ||
    'Set the speed and key you want to play in. Export WAV uses those settings and leaves out the metronome.';
  displaySession();
  setupTab();
  drawQueue();
  updateControls();
  updatePlay();
}
const requests = new Map();
window.acceptTrack = (key, tracks) => requests.get(key)?.resolve(tracks);
function loadFile(key) {
  if (requests.has(key)) return requests.get(key).promise;
  const script = document.createElement('script'),
    task = {};
  script.src = 'audio/' + key + '.js';
  task.promise = new Promise((resolve, reject) => {
    task.resolve = resolve;
    script.onerror = () =>
      reject(Error('Could not load ' + key + '. Keep the audio folder beside Soundcheck.html.'));
    script.onload = () => reject(Error('Invalid audio file for ' + key + '.'));
  }).finally(() => {
    script.remove();
    requests.delete(key);
  });
  requests.set(key, task);
  document.head.append(script);
  return task.promise;
}
function from64(s) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s).buffer;
  const b = atob(s),
    a = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
  return a.buffer;
}
class LibraryEngine extends PracticeEngine {
  async loadAudio() {
    return initializeAudio(this);
  }
}
async function initializeAudio(e) {
  if (e.song.bank) return initializeStems(e);
  const data = await loadFile(e.song.key);
  if (engine !== e) throw Error('Song changed');
  const keys = Object.keys(data);
  if (
    keys[0] !== 'mix' ||
    keys.length !== Object.keys(methods).length + 1 ||
    Object.keys(methods).some((key) => !keys.includes(key))
  )
    throw Error('Invalid stem data');
  e.keys = keys;
  e.pcm = {};
  const channels = [];
  for (const tag of keys) {
    const decoded = await e.ctx.decodeAudioData(from64(data[tag]));
    if (engine !== e) throw Error('Song changed');
    if (
      decoded.numberOfChannels !== 2 ||
      decoded.sampleRate !== 44100 ||
      Math.abs(decoded.duration - e.song.duration) > 0.001
    )
      throw Error('Incorrect stem length or format');
    e.pcm[tag] = [decoded.getChannelData(0), decoded.getChannelData(1)];
    channels.push(...e.pcm[tag].map((c) => c.slice()));
  }
  const node = await SignalsmithStretch(e.ctx);
  await node.configure({ blockMs: 96, intervalMs: 24, splitComputation: true });
  const loaded = await node.addBuffers(
    channels,
    channels.map((c) => c.buffer)
  );
  e.lead = Math.max(e.lead, (await node.latency()) + 0.025);
  const gain = e.ctx.createGain();
  node.connect(gain).connect(e.music);
  e.nodes.mix = { node, gain, loaded };
}
function description() {
  const s = song(),
    len = duration();
  const grid = passage().grid?.slice() ?? [];
  if (!grid.length) for (let t = passage().origin || 0; t < len; t += 60 / s.bpm) grid.push(t);
  return {
    key: passage().audioKey || current + '-' + part,
    bpm: s.bpm,
    duration: len,
    grid,
    bank: detailed() ? bank() : null,
  };
}
function coefficients() {
  if (!hasStems()) return { original: 1, part: 0 };
  return {
    original: mode === 'cut' ? 0 : 1,
    part: mode === 'cut' ? 1 : mode === 'back' ? -$('amount').value / 100 : 0,
  };
}
function applyMix() {
  if (!engine?.loaded) return;
  const config = detailed()
    ? { gains: mixGains() }
    : { ...coefficients(), index: hasStems() ? engine.keys.indexOf(method) * 2 : 0 };
  engine.mixConfig = config;
  engine.nodes.mix.node.selectMix(config);
}
function applyTime() {
  if (!engine) return;
  engine.pitch = pitch();
  engine.rate = rate;
  engine.start = repeat && selection() ? markA : 0;
  engine.end = repeat ? (selection() ? markB : duration()) : 0;
  engine.sync();
}
function applyVolume() {
  engine?.volume('master', volume);
  $('mute').innerHTML = svg(volume ? 'volume' : 'muted');
  $('mute').setAttribute('aria-label', volume ? 'Mute player output' : 'Unmute player output');
  $('mute').title = volume ? 'Mute player output' : 'Unmute player output';
}
function applyBacking() {
  engine?.volume('backing', backingMuted ? 0 : 1);
}
function applyClick() {
  engine?.metronome(clickOn, clickVolume, clickBeat);
}
function dispose(e, done) {
  if (!e) return;
  e.pause();
  // Leave a pending decoder alive until it releases its audio thread.
  Promise.resolve(done)
    .catch(() => {})
    .then(() => {
      e.pcm = null;
      return e.dispose();
    })
    .catch(() => {});
}
function ensureReady() {
  if (engine?.loaded) {
    const e = engine;
    return e.init().then(() => e);
  }
  if (ready) return ready;
  const e = (engine = new LibraryEngine(description()));
  loading = true;
  updatePlay();
  ready = (async () => {
    try {
      await e.init();
      if (engine !== e) return null;
      e.offset = position;
      applyTime();
      applyMix();
      applyVolume();
      applyBacking();
      applyClick();
      return e;
    } catch (error) {
      if (engine === e) {
        engine = null;
        ready = null;
        wantsPlay = false;
        loading = false;
        notice(error.message || 'Could not open this song.', 7500);
        updatePlay();
        console.error(error);
        e.dispose().catch(() => {});
      }
      return null;
    } finally {
      if (engine === e) {
        loading = false;
        updatePlay();
        if (!wantsPlay && !exporting) e.ctx.suspend().catch(() => {});
      }
    }
  })();
  return ready;
}
async function play() {
  wantsPlay = true;
  const task = ensureReady(),
    selected = engine;
  updatePlay();
  const e = await task;
  if (!e || engine !== selected || e !== selected || !wantsPlay || e.playing) return;
  e.schedule(e.offset);
  updatePlay();
}
function pause() {
  wantsPlay = false;
  if (loading && $('status').textContent.startsWith('Loading tracks')) notice('');
  if (engine?.playing) {
    engine.pause();
    position = engine.position;
  }
  updatePlay();
  updateClock(position, true);
}
function toggle() {
  if (wantsPlay || engine?.playing) pause();
  else play();
}
function select(id, key, autoplay, nextSet, preserve = false) {
  const lastPos = engine?.loaded ? engine.position : position,
    lastRange = [markA, markB, repeat];
  const previous = engine,
    pending = ready;
  engine = null;
  ready = null;
  loading = false;
  wantsPlay = false;
  position = 0;
  scrubbing = false;
  dispose(previous, pending);
  current = id;
  part = key;
  setId = nextSet ?? (isFull() ? Object.keys(song().sets || {})[0] || '' : '');
  repeat = !isFull();
  markA = markB = null;
  if (preserve) {
    position = lastPos;
    [markA, markB, repeat] = lastRange;
  }
  $('presets').hidden = true;
  if (!exporting) notice('');
  drawSong();
  if (autoplay) play();
}
function playSong(id) {
  const comparing = isFull() && !detailed() && Object.keys(methods).length > 1;
  const canCompare = Object.keys(SONGS[id].methods).length > 1;
  select(id, 'full', true, comparing && canCompare ? '' : undefined);
}
function choose(id) {
  $('search').value = '';
  $('search').blur();
  showQueue(false);
  if (id === current && isFull()) {
    drawQueue();
    toggle();
  } else {
    historyIds.push(current);
    shuffled = [];
    playSong(id);
  }
  if (innerWidth <= 1100) window.scrollTo({ top: 0, behavior: 'smooth' });
}
function advance(dir, auto = false) {
  if (auto && !isFull()) {
    pause();
    seek(0);
    return;
  }
  let next;
  if (shuffle && dir < 0 && historyIds.length) {
    next = historyIds.pop();
  } else if (shuffle && dir > 0) {
    if (!shuffled.length) {
      shuffled = ids.filter((id) => id !== current);
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
    }
    next = shuffled.pop() ?? current;
  } else {
    const i = ids.indexOf(current) + dir;
    if (auto && i === ids.length) {
      pause();
      seek(0);
      return;
    }
    next = ids[(i + ids.length) % ids.length];
  }
  if (dir > 0) historyIds.push(current);
  $('search').value = '';
  showQueue(false);
  playSong(next);
}
function seek(t) {
  position = Math.max(0, Math.min(t, duration() - 0.002));
  if (!$('lesson').hidden && selection() && (position < markA || position >= markB)) {
    markA = markB = null;
    repeat = false;
    applyTime();
    updateControls();
  }
  if (engine?.loaded) engine.seek(position);
  else if (engine) engine.offset = position;
  updateClock(position, true);
}
function setRate(value) {
  rate = Math.max(0.25, Math.min(1.25, Number(value) / 100));
  applyTime();
  updateControls();
}
function transpose(value) {
  pitchBySong[current] = Math.max(-12, Math.min(12, value));
  if (!$('lesson').hidden) drawLesson();
  applyTime();
  updateControls();
}
function setMode(value) {
  if (detailed()) return applyPreset(value);
  if (!hasStems()) return;
  mode = value;
  applyMix();
  updateControls();
}
function setMethod(key) {
  if (detailed()) return;
  if (!Object.hasOwn(methods, key)) return;
  method = chosen = key;
  applyMix();
  updateControls();
}
function showQueue(open) {
  if (!open && $('search').value) {
    $('search').value = '';
    drawQueue();
  }
  document.body.classList.toggle('queue-open', open);
  $('drawer').hidden = $('scrim').hidden = !open;
  $('queueToggle').setAttribute('aria-expanded', String(open));
  press($('queueToggle'), open);
  $('queueToggle').setAttribute('aria-label', open ? 'Close songs' : 'Show songs');
  if (innerWidth <= 1100) window.scrollTo(0, 0);
}
function rangeMark(action) {
  if (!isFull()) return;
  const pos = engine?.loaded ? engine.position : position;
  if (action === 'clear' || (action === 'cycle' && selection())) {
    markA = markB = null;
    repeat = false;
    notice('Loop cleared');
  } else if (action === 'start' || markA === null) {
    markA = pos;
    markB = null;
    repeat = false;
    notice('Start at ' + time(markA) + '. Press A–B again to set the end.', 4000);
  } else {
    if (pos < markA + 0.25) {
      notice('Choose an end at least 0.25 seconds after the start.');
      return;
    }
    markB = pos;
    repeat = true;
    position = markA;
    if (engine?.loaded) engine.offset = markA;
    notice('Loop set. Export WAV will save this range.');
  }
  applyTime();
  updateControls();
}
$('ab').onclick = () => rangeMark('cycle');
$('queueToggle').onclick = () => showQueue(!document.body.classList.contains('queue-open'));
$('closeQueue').onclick = () => {
  $('search').value = '';
  showQueue(false);
  drawQueue();
};
function tick() {
  if (engine?.playing) {
    const t = engine.position;
    updateClock(t);
    if (!repeat && t >= duration() - 0.001) advance(1, true);
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updatePlay();
});
// Keep auto-advance working when a browser suspends animation frames.
setInterval(() => { if (document.hidden) tick(); }, 200);
$('prev').onclick = () => advance(-1);
$('toggle').onclick = toggle;
$('next').onclick = () => advance(1);
$('search').oninput = () => {
  if ($('drawer').hidden) showQueue(true);
  drawQueue();
};
$('search').onkeydown = (e) => {
  if (e.key === 'Enter' && visibleSongs().length) choose(visibleSongs()[0]);
  if (e.key === 'Escape') {
    $('search').value = '';
    $('search').blur();
    showQueue(false);
    drawQueue();
  }
};
$('help').onclick = () => $('info').showModal();
$('info').onclick = (e) => {
  if (e.target === $('info') && !$('info').matches(':hover')) $('info').close();
};
$('modes').onclick = (e) => {
  const b = e.target.closest('[data-mode]');
  if (b) setMode(b.dataset.mode);
};
$('amount').oninput = () => {
  applyMix();
  updateControls();
};
$('speed').oninput = (e) => setRate(e.target.value);
$('up').onclick = () => transpose(pitch() + 1);
$('down').onclick = () => transpose(pitch() - 1);
$('pitch').onclick = () => transpose(0);
$('metro').onclick = () => {
  clickOn = !clickOn;
  applyClick();
  updateControls();
};
function showClickSettings(open) {
  $('clickSettings').hidden = !open;
  $('metroSettings').setAttribute('aria-expanded', String(open));
}
$('metroSettings').onclick = (e) => {
  e.stopPropagation();
  showClickSettings($('clickSettings').hidden);
};
$('clickSettings').onclick = (e) => e.stopPropagation();
document.addEventListener('click', (e) => {
  if (!e.target.closest('#metroControl')) showClickSettings(false);
});
$('clickVolume').oninput = (e) => {
  clickVolume = Number(e.target.value) / 100;
  applyClick();
  updateControls();
};
for (const button of document.querySelectorAll('#clickBeat button')) {
  button.onclick = () => {
    clickBeat = Number(button.dataset.beat);
    applyClick();
    updateControls();
  };
}
$('backingMute').onclick = () => {
  backingMuted = !backingMuted;
  applyBacking();
  updateControls();
};
$('loop').onclick = () => {
  repeat = !repeat;
  applyTime();
  updateControls();
};
$('shuffle').onclick = () => {
  shuffle = !shuffle;
  shuffled = [];
  historyIds = [];
  updateControls();
};
$('volume').oninput = (e) => {
  volume = Number(e.target.value) / 100;
  applyVolume();
  paint($('volume'));
};
let lastVolume = 0.85;
$('mute').onclick = () => {
  if (volume) {
    lastVolume = volume;
    volume = 0;
  } else volume = lastVolume;
  $('volume').value = Math.round(volume * 100);
  applyVolume();
  paint($('volume'));
};
$('seek').oninput = (e) => {
  scrubbing = true;
  updateClock((e.target.value * duration()) / 10000, true);
};
$('seek').onchange = (e) => {
  scrubbing = false;
  seek((e.target.value * duration()) / 10000);
};
$('seek').onpointercancel = () => {
  scrubbing = false;
};
for (const v of [25, 50, 75, 90, 100, 110, 125]) {
  const b = document.createElement('button');
  b.value = v;
  b.textContent = v + '%';
  b.onclick = () => {
    setRate(v);
    $('presets').hidden = true;
  };
  $('presets').append(b);
}
$('rateText').onclick = () => {
  const pop = $('presets'),
    r = $('rateText').getBoundingClientRect();
  pop.hidden = !pop.hidden;
  if (pop.hidden) return;
  pop.style.left = Math.min(innerWidth - pop.offsetWidth - 12, r.right - pop.offsetWidth) + 'px';
  pop.style.top =
    Math.max(8, Math.min(innerHeight - pop.offsetHeight - 10, r.bottom - pop.offsetHeight / 2)) + 'px';
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('#presets,#rateText')) $('presets').hidden = true;
});
for (const ev of ['resize', 'scroll']) window.addEventListener(ev, () => ($('presets').hidden = true));
document.addEventListener('keydown', (e) => {
  if (
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    $('info').open ||
    e.target.matches('input[type=search],select')
  )
    return;
  if (e.target.matches('input[type=range]') && e.key.startsWith('Arrow')) return;
  if (e.key === ' ' && e.target.matches('button:focus-visible') && e.target !== $('toggle')) return;
  const tasks = {
    ' ': toggle,
    '/': () => {
      showQueue(true);
      $('search').focus();
    },
    arrowleft: () => seek((engine?.position ?? position) - 5 * rate),
    arrowright: () => seek((engine?.position ?? position) + 5 * rate),
    b: () => setMode('back'),
    g: () => setMode('cut'),
    o: () => setMode('mix'),
    l: () => $('loop').click(),
    m: () => $('metro').click(),
    escape: () => {
      if (!$('presets').hidden) $('presets').hidden = true;
      else if (document.body.classList.contains('queue-open')) showQueue(false);
      else if (markA !== null) rangeMark('clear');
    },
    '[': () => rangeMark('start'),
    ']': () => rangeMark('end'),

    '-': () => setRate(rate * 100 - 5),
    '=': () => setRate(rate * 100 + 5),
    '+': () => setRate(rate * 100 + 5),
  };
  if (!detailed() && /^[1-9]$/.test(e.key)) {
    const key = Object.keys(methods)[Number(e.key) - 1];
    if (key) {
      e.preventDefault();
      setMethod(key);
    }
    return;
  }
  const fn = tasks[e.key.toLowerCase()];
  if (fn) {
    e.preventDefault();
    if (e.key !== ' ' || !e.repeat) fn();
  }
});
// Serialize interleaved, signed 24-bit PCM in chunks, including for 25% songs.
function wavBlob(channels) {
  const frames = channels[0].length,
    header = new ArrayBuffer(44),
    h = new DataView(header);
  function ascii(offset, value) {
    for (let j = 0; j < value.length; j++) h.setUint8(offset + j, value.charCodeAt(j));
  }
  ascii(0, 'RIFF');
  h.setUint32(4, 36 + frames * 6, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true);
  h.setUint16(22, 2, true);
  h.setUint32(24, 44100, true);
  h.setUint32(28, 44100 * 6, true);
  h.setUint16(32, 6, true);
  h.setUint16(34, 24, true);
  ascii(36, 'data');
  h.setUint32(40, frames * 6, true);
  const blocks = [header],
    step = 262144;
  for (let offset = 0; offset < frames; offset += step) {
    const stop = Math.min(frames, offset + step),
      block = new Uint8Array((stop - offset) * 6);
    let p = 0;
    for (let i = offset; i < stop; i++)
      for (let c = 0; c < 2; c++) {
        const v = Math.round(Math.min(1, Math.max(-1, channels[c][i])) * 8388607);
        block[p++] = v;
        block[p++] = v >> 8;
        block[p++] = v >> 16;
      }
    blocks.push(block);
  }
  return new Blob(blocks, { type: 'audio/wav' });
}
function renderAudio(channels, tempo, shift, wrap) {
  return new Promise((resolve, reject) => {
    const source = new Blob([$('processor').textContent], { type: 'text/javascript' });
    const url = URL.createObjectURL(source);
    const worker = new Worker(url);
    function close() {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
    worker.onerror = (e) => {
      close();
      reject(Error(e.message || 'Could not start the audio renderer.'));
    };
    worker.onmessage = ({ data }) => {
      if ('progress' in data) {
        notice('Rendering WAV · ' + data.progress + '%', 0);
        return;
      }
      close();
      if (data.error) reject(Error(data.error));
      else resolve(data.channels);
    };
    worker.postMessage(
      { channels, tempo, shift, wrap },
      channels.map((c) => c.buffer)
    );
  });
}
async function saveWav() {
  if (exporting) return;
  const cfg = {
    ...coefficients(),
    length: Math.round(duration() * 44100),
    bank: detailed() ? bank() : null,
    gains: detailed() ? mixGains() : null,
    rate,
    shift: pitch(),
    method,
    label: methods[method],
    mode,
    wrap: !isFull() || selection(),
    start: selection() ? Math.round(markA * 44100) : 0,
    end: selection() ? Math.round(markB * 44100) : Math.round(duration() * 44100),
    title: song().title,
    section: selection()
      ? 'Loop ' + markA.toFixed(2) + '-' + markB.toFixed(2)
      : isFull()
      ? 'Full song'
      : passage().title,
  };
  exporting = true;
  $('save').disabled = true;
  try {
    notice('Preparing audio…', 0);
    const tag = cfg.method;
    let channels;
    if (cfg.bank) {
      channels = await renderTracks(cfg);
    } else {
      const init = ensureReady(),
        selected = engine;
      const e = await init;
      if (!e || e !== selected || e !== engine) {
        if (selected !== engine && $('status').textContent === 'Preparing audio…')
          notice('Song changed before the export started.');
        return;
      }
      channels = e.pcm.mix.map((m, c) => {
        const g = e.pcm[tag || 'mix'][c],
          out = new Float32Array(cfg.end - cfg.start);
        for (let j = 0; j < out.length; j++)
          out[j] = m[j + cfg.start] * cfg.original + g[j + cfg.start] * cfg.part;
        return out;
      });
    }
    notice('Rendering WAV…', 0);
    const output = await renderAudio(channels, cfg.rate, cfg.shift, cfg.wrap);
    const blob = wavBlob(output),
      url = URL.createObjectURL(blob);
    const name = cfg.bank
      ? mixName(cfg)
      : !tag
      ? 'Backing'
      : cfg.mode === 'mix'
      ? 'Original'
      : cfg.label + (cfg.mode === 'cut'
        ? ' - Removed part'
        : ' - Backing ' + Math.round(-100 * cfg.part) + '%');
    const link = document.createElement('a');
    link.download =
      [
        cfg.title,
        cfg.section,
        name,
        Math.round(100 * cfg.rate) + '%',
        (cfg.shift > 0 ? '+' : '') + cfg.shift + 'st',
      ]
        .join(' - ')
        .replace(/[\\/:*?"<>|]/g, '-') + '.wav';
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    notice('WAV ready · ' + cfg.title, 3500);
  } catch (error) {
    console.error(error);
    notice('Export failed. ' + error.message, 7000);
  } finally {
    exporting = false;
    $('save').disabled = detailed() && !mixGains().some(Boolean);
    if (engine?.loaded && !engine.playing && !wantsPlay) engine.ctx.suspend().catch(() => {});
  }
}
$('save').onclick = saveWav;
