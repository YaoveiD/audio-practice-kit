// Each track set keeps its own faders when the user changes songs or compares sources.
const memories = new Map();
const guitarRoles = new Set(['rhythm', 'lead', 'guitar']);
function faders() {
  const key = current + '-' + setId;
  if (!memories.has(key))
    memories.set(
      key,
      bank().tracks.map((t) => ({ mute: t.muted, solo: false, db: 0 }))
    );
  return memories.get(key);
}
function mixGains() {
  const state = faders(),
    solo = state.some((t) => t.solo);
  return state.map((t) => ((solo ? !t.solo : t.mute) || t.db <= -60 ? 0 : 10 ** (t.db / 20)));
}
function mixName(cfg) {
  const names = cfg.bank.tracks.filter((t, i) => cfg.gains[i] > 0).map((t) => t.label);
  return names.length === 1 ? names[0] : cfg.bank.label + ' - Custom mix';
}
function expectedMute(track, kind) {
  if (kind === 'back') return guitarRoles.has(track.role);
  if (kind === 'rhythm') return track.role === 'rhythm';
  if (kind === 'cut') return !guitarRoles.has(track.role);
  return false;
}
function applyPreset(kind) {
  if (!detailed()) return;
  faders().forEach((f, i) => {
    f.solo = false;
    f.mute = kind === 'reset' ? bank().tracks[i].muted : expectedMute(bank().tracks[i], kind);
    if (kind === 'reset') f.db = 0;
  });
  refreshFaders();
}
function refreshFaders() {
  const gains = mixGains(),
    state = faders();
  [...$('lanes').children].forEach((row, i) => {
    const f = state[i],
      slider = row.querySelector('input');
    press(row.querySelector('.m'), f.mute);
    press(row.querySelector('.s'), f.solo);
    row.classList.toggle('silent', !gains[i]);
    slider.value = f.db;
    paint(slider);
    const value = f.db <= -60 ? '−∞' : (f.db > 0 ? '+' : '') + f.db.toFixed(1);
    row.querySelector('output').textContent = value;
    slider.setAttribute('aria-valuetext', value + ' dB');
  });
  const items = bank().tracks;
  for (const b of $('mixPresets').children) {
    b.hidden =
      b.dataset.preset === 'rhythm' &&
      (!items.some((t) => t.role === 'rhythm') || !items.some((t) => t.role === 'lead'));
    press(
      b,
      state.every((f, i) => !f.solo && f.mute === expectedMute(items[i], b.dataset.preset))
    );
  }
  $('save').disabled = exporting || !gains.some(Boolean);
  updatePartSolo();
  applyMix();
}
function drawPosition(t) {
  $('playhead').style.left = Math.min(100, (t / duration()) * 100) + '%';
  const sections = $('sections').children;
  for (let i = 0; i < sections.length; i++) {
    const on =
      t >= +sections[i].dataset.start && (!sections[i + 1] || t < +sections[i + 1].dataset.start);
    if ((sections[i].getAttribute('aria-current') === 'true') !== on)
      sections[i].setAttribute('aria-current', String(on));
  }
}
function drawLoop(a = markA, b = markB) {
  const fill = $('rangeFill');
  fill.hidden = a === null;
  fill.style.left = ((a || 0) / duration()) * 100 + '%';
  fill.style.width = ((b === null ? 0 : b - a) / duration()) * 100 + '%';
}
function bindTimeline(el) {
  let start = null,
    buttonX = null;
  const at = (e) => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * duration();
  };
  const cursor = $('cursor');
  const showTime = (t) => {
    cursor.hidden = false;
    cursor.style.left = (100 * t) / duration() + '%';
    const tenths = Math.floor(t * 10);
    cursor.firstElementChild.textContent = time(t) + '.' + (tenths % 10);
  };
  el.onpointerleave = () => {
    if (start === null) cursor.hidden = true;
  };
  el.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    el.setPointerCapture(e.pointerId);
    start = at(e);
    showTime(start);
    buttonX = e.clientX;
  };
  el.onpointermove = (e) => {
    const t = at(e);
    showTime(t);
    if (start === null) return;
    if (Math.abs(e.clientX - buttonX) >= 4) drawLoop(Math.min(start, t), Math.max(start, t));
  };
  el.onpointerup = (e) => {
    if (start === null) return;
    const t = at(e);
    if (Math.abs(e.clientX - buttonX) >= 4 && Math.abs(start - t) >= 0.25) {
      markA = Math.min(start, t);
      markB = Math.max(start, t);
      repeat = true;
      applyTime();
      seek(markA);
      updateControls();
    } else {
      if (selection() && (t < markA || t >= markB)) {
        markA = markB = null;
        repeat = false;
        applyTime();
      }
      seek(t);
      updateControls();
    }
    start = null;
    cursor.hidden = true;
    drawLoop();
  };
  el.onpointercancel = () => {
    start = null;
    cursor.hidden = true;
    drawLoop();
  };
}
function paintWaves() {
  if (!detailed()) return;
  const width = $('ruler').clientWidth;
  if (!width) return;
  const count = width > 610 ? 8 : width > 370 ? 6 : width > 210 ? 4 : 2;
  const step = duration() / count;
  $('timeline').style.setProperty('--ticks', 100 / count + '%');
  $('ruler').replaceChildren();
  for (let i = 0; i <= count; i++) {
    const item = document.createElement('span');
    item.textContent = roundedTime(i * step);
    item.style.left = (100 * i) / count + '%';
    $('ruler').append(item);
  }
  for (const [j, canvas] of [...$('lanes').querySelectorAll('canvas')].entries()) {
    const values = bank().tracks[j].peaks;
    const ratio = Math.min(devicePixelRatio || 1, 2),
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) continue;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('--accent');
    const spacing = w > 420 ? 2.2 : 1.7,
      n = Math.min(values.length, Math.floor(w / spacing));
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (
        let k = Math.floor((i * values.length) / n);
        k < Math.floor(((i + 1) * values.length) / n);
        k++
      )
        peak = Math.max(peak, values[k]);
      if (peak < 3) continue;
      const bar = Math.max(1.2, (h * 0.74 * peak) / 255);
      ctx.fillRect((i * w) / n, (h - bar) / 2, Math.max(1, w / n - 0.72), bar);
    }
  }
}
function drawFaders() {
  $('cursor').hidden = true;
  $('lanes').replaceChildren();
  $('trackCount').textContent = bank().tracks.length;
  const state = faders();
  for (const [i, t] of bank().tracks.entries()) {
    const row = document.createElement('div');
    row.className = 'lane trackGrid';
    row.dataset.role = t.role;
    row.dataset.id = t.id;
    row.innerHTML =
      '<div class="labelCell"><div class="identity"><i class="stripe"></i><span class="name"></span></div><div class="buttons"><button class="m">M</button><button class="s">S</button></div></div><div class="wave"><canvas aria-hidden="true"></canvas></div><div class="levelBox"><input type="range" min="-60" max="6" step=".5"><output></output></div>';
    const title = row.querySelector('.name');
    title.textContent = t.label;
    title.title = t.detail || t.label;
    const mute = row.querySelector('.m'),
      solo = row.querySelector('.s'),
      gain = row.querySelector('input');
    mute.title = 'Mute ' + t.label;
    solo.title = 'Solo ' + t.label + ' · Shift-click to add to solo';
    mute.setAttribute('aria-label', 'Mute ' + t.label);
    solo.setAttribute('aria-label', 'Solo ' + t.label);
    gain.setAttribute('aria-label', t.label + ' level');
    gain.title = 'Double-click to reset to 0 dB';
    mute.onclick = () => {
      const f = state[i];
      if (f.solo) {
        f.solo = false;
        f.mute = true;
      } else f.mute = !f.mute;
      refreshFaders();
    };
    solo.onclick = (e) => {
      const next = !state[i].solo;
      if (!e.shiftKey) state.forEach((f) => (f.solo = false));
      state[i].solo = next;
      refreshFaders();
    };
    gain.oninput = () => {
      state[i].db = +gain.value;
      refreshFaders();
    };
    gain.ondblclick = () => {
      state[i].db = 0;
      refreshFaders();
    };
    const wave = row.querySelector('.wave');
    wave.setAttribute('aria-label', t.label + ' waveform. Click to seek or drag to loop.');
    bindTimeline(wave);
    $('lanes').append(row);
  }
  bindTimeline($('ruler'));
  refreshFaders();
  requestAnimationFrame(paintWaves);
}
function drawSections() {
  $('sections').replaceChildren();
  for (const section of isFull() ? song().sections : []) {
    const b = document.createElement('button');
    b.textContent = section.label;
    b.dataset.start = section.start;
    b.title = time(section.start);
    b.onclick = () => {
      if (selection() || markA !== null) {
        markA = markB = null;
        repeat = false;
        applyTime();
      }
      seek(section.start);
      updateControls();
    };
    $('sections').append(b);
  }
  $('sections').hidden = !$('sections').children.length;
}
function displaySession() {
  const s = song(),
    list = $('sourceSelect');
  list.replaceChildren();
  $('songCount').textContent = ids.length;
  for (const [id, src] of Object.entries(s.sets || {})) list.add(new Option(src.label, 'set:' + id));
  const compare = Object.keys(s.methods).length > 1;
  $('compareTools').hidden = !detailed() || !compare;
  $('backToTracks').hidden = detailed() || !Object.keys(s.sets || {}).length;
  const base = compare ? 'Compare tools' : Object.keys(s.methods).length ? 'Guitar mix' : 'Original mix';
  list.add(new Option(list.length ? base : 'Full song', 'base'));
  for (const [id, clip] of Object.entries(s.clips))
    if (!hasTab(clip)) list.add(new Option('Compare · ' + clip.title, 'clip:' + id));
  list.value = detailed() ? 'set:' + setId : isFull() ? 'base' : 'clip:' + part;
  list.hidden = list.options.length < 2;
  $('mixTop').hidden = $('timeline').hidden = !detailed();
  drawSections();
  $('classic').hidden = detailed() || !hasStems();
  $('save').disabled = exporting;
  if (detailed()) {
    $('hint').textContent =
      bank().hint || s.hint || 'Click a waveform to seek. Drag across it to make a loop.';
    $('credit').href = bank().url || s.url || '#';
    $('credit').textContent = bank().source || s.source || 'Source';
    $('credit').hidden = !(bank().url || s.url);
    $('creditSep').hidden = $('credit').hidden || !s.artSource;
    $('credits').hidden = $('credit').hidden && !s.artSource;
    drawFaders();
  }
}
const lastBank = new Map();
$('compareTools').onclick = () => {
  lastBank.set(current, setId);
  mode = 'back';
  select(current, 'full', wantsPlay || !!engine?.playing, '', true);
};
$('backToTracks').onclick = () => {
  select(current, 'full', wantsPlay || !!engine?.playing, lastBank.get(current), isFull());
};
$('sourceSelect').onchange = (e) => {
  if (detailed()) lastBank.set(current, setId);
  const [kind, id] = e.target.value.split(':');
  const keep = isFull() && kind !== 'clip';
  select(
    current,
    kind === 'clip' ? id : 'full',
    wantsPlay || !!engine?.playing,
    kind === 'set' ? id : '',
    keep
  );
  $('sourceSelect').blur();
};
$('scrim').onclick = () => showQueue(false);
$('mixPresets').onclick = (e) => {
  const kind = e.target.closest('button')?.dataset.preset;
  if (kind) applyPreset(kind);
};
$('resetMix').onclick = () => applyPreset('reset');
new ResizeObserver(() => paintWaves()).observe($('timeline'));
// Stems are stored as 16-bit PCM in the worklet to keep full songs within a
// practical memory budget. Re-read the active files for an independent export.
async function decodeStem(ctx, t, length) {
  const data = await loadFile(t.file);
  const decoded = await ctx.decodeAudioData(from64(data.stem));
  if (decoded.numberOfChannels !== 2 || decoded.sampleRate !== 44100 || decoded.length !== length)
    throw Error('Incorrect length or channel count for ' + t.label);
  return decoded;
}
function quantize(data) {
  const pcm = new Int16Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const n = Math.round(data[i] * 32768);
    pcm[i] = n > 32767 ? 32767 : n < -32768 ? -32768 : n;
  }
  return pcm;
}
async function initializeStems(e) {
  const channels = [],
    tracks = e.song.bank.tracks,
    n = Math.round(e.song.duration * 44100);
  e.keys = tracks.map((t) => t.id);
  for (let i = 0; i < tracks.length; i++) {
    if (engine !== e) throw Error('Song changed');
    if (wantsPlay && !exporting) notice('Loading tracks · ' + (i + 1) + ' / ' + tracks.length, 0);
    const decoded = await decodeStem(e.ctx, tracks[i], n);
    if (engine !== e) throw Error('Song changed');
    for (let c = 0; c < 2; c++) channels.push(quantize(decoded.getChannelData(c)));
  }
  const node = await SignalsmithStretch(e.ctx);
  await node.configure({ blockMs: 96, intervalMs: 24, splitComputation: true });
  const loaded = await node.addBuffers(
    channels,
    channels.map((a) => a.buffer)
  );
  e.lead = Math.max(e.lead, (await node.latency()) + 0.025);
  const gain = e.ctx.createGain();
  node.connect(gain).connect(e.music);
  e.nodes.mix = { node, gain, loaded };
  if (engine === e && !exporting && $('status').textContent.startsWith('Loading tracks')) notice('');
}
async function renderTracks(cfg) {
  const offline = new OfflineAudioContext(2, 1, 44100);
  const output = [new Float32Array(cfg.end - cfg.start), new Float32Array(cfg.end - cfg.start)];
  const active = cfg.bank.tracks.map((t, i) => ({ t, gain: cfg.gains[i] })).filter((x) => x.gain !== 0);
  if (!active.length) throw Error('Unmute at least one track.');
  for (const [i, { t, gain }] of active.entries()) {
    notice('Mixing tracks · ' + (i + 1) + ' / ' + active.length, 0);
    const decoded = await decodeStem(offline, t, cfg.length);
    for (let c = 0; c < 2; c++) {
      const x = quantize(decoded.getChannelData(c).subarray(cfg.start, cfg.end));
      const dest = output[c];
      for (let j = 0; j < dest.length; j++) dest[j] += (x[j] * gain) / 32768;
    }
  }
  return output;
}
const params = new URLSearchParams(location.search);
const initialSong = ids.includes(params.get('song')) ? params.get('song') : current;
const initialClip = params.get('clip');
const linkedClip = initialClip && Object.hasOwn(SONGS[initialSong].clips, initialClip)
  ? SONGS[initialSong].clips[initialClip]
  : null;
tabEnabled = hasTab(linkedClip);
const linkedPart = params.get('part');
if (Object.hasOwn(SONGS[initialSong].tabParts || {}, linkedPart))
  partChoices.set(initialSong, linkedPart);
if (params.get('stack') === '1') stackedSongs.add(initialSong);
const compareLink = params.get('view') === 'compare' && Object.keys(SONGS[initialSong].methods).length > 1;
select(initialSong, linkedClip && !tabEnabled ? initialClip : 'full', false, compareLink ? '' : undefined);
if (tabEnabled) seek(linkedClip.start);
