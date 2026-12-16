// A tab repeats in eighth or sixteenth notes. Null holds the previous note.
const guitarStrings = ['e', 'B', 'G', 'D', 'A', 'E'];
const openPitches = [64, 59, 55, 50, 45, 40];
const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
// Use the metronome's measured beat boundaries for loops, seeks and highlighting.
function tabTime(clip, beats) {
  const grid = clip.tabBeats;
  if (!grid) return clip.start + beats * 60 / song().bpm;
  const i = Math.min(Math.floor(beats), grid.length - 2);
  return grid[i] + (grid[i + 1] - grid[i]) * (beats - i);
}
function tabOffset(clip, time) {
  const grid = clip.tabBeats;
  if (!grid) return (time - clip.start) * song().bpm / 60;
  const i = Math.min(beatIndex(grid, time), grid.length - 2);
  return i + (time - grid[i]) / (grid[i + 1] - grid[i]);
}
function tabNotes(slot) {
  if (slot?.note) slot = slot.note;
  if (!Array.isArray(slot)) return [];
  return Array.isArray(slot[0]) ? slot : [slot];
}
function tabFingering(tab, shift) {
  const frets = tab.flat().flatMap(tabNotes).map(([, fret]) => fret);
  const min = frets.length ? Math.min(...frets) : 0;
  const max = frets.length ? Math.max(...frets) : 0;
  // Move a shape together where possible. A large span may need individual octave folds.
  let offset = shift;
  while (min + offset < 0) offset += 12;
  while (max + offset > 24) offset -= 12;
  const at = (n) => {
    let fret = n + offset;
    while (fret < 0) fret += 12;
    return fret;
  };
  const shown = frets.length ? frets.map(at) : [0, 3];
  return {
    at, folded: frets.some((fret) => at(fret) !== fret + shift),
    low: Math.max(0, Math.min(...shown) - 1),
    high: Math.min(24, Math.max(...shown) + 1),
  };
}
const hasTab = (clip) => !!(clip?.tab || clip?.tabs);
const partChoices = new Map(), stackedSongs = new Set();
let tabEnabled = false, tabClips = [], lesson, firstBar, rows = [], lastStep;
function scoreParts(clip) {
  if (clip.tab) return [{ id: '', label: 'Guitar', tab: clip.tab }];
  return Object.entries(song().tabParts)
    .filter(([id]) => Object.hasOwn(clip.tabs, id))
    .map(([id, part]) => ({ ...part, ...clip.tabs[id], id }));
}
function activePart(parts) {
  const id = partChoices.get(current) ?? lesson.focus;
  return parts.find((item) => item.id === id) || parts.find((item) => item.id === lesson.focus) || parts[0];
}
function shownParts() {
  const parts = scoreParts(lesson);
  return stackedSongs.has(current) ? parts : [activePart(parts)];
}
function partTrack() {
  if (!detailed() || !lesson || $('lesson').hidden) return -1;
  const mapped = activePart(scoreParts(lesson))?.tracks?.[setId];
  return bank().tracks.findIndex((t) => t.id === mapped);
}
function updatePartSolo() {
  const index = partTrack(), button = $('soloPart');
  button.hidden = index < 0;
  if (index < 0) return;
  const state = faders();
  const on = state[index].solo && state.filter((f) => f.solo).length === 1;
  press(button, on);
  button.textContent = on ? 'End solo' : 'Solo part';
  button.title = (on ? 'End solo for ' : 'Solo ') + bank().tracks[index].label;
  button.setAttribute('aria-label', button.title);
}
$('soloPart').onclick = () => {
  const index = partTrack();
  if (index < 0) return;
  const enable = $('soloPart').getAttribute('aria-pressed') !== 'true';
  faders().forEach((f, i) => (f.solo = enable && i === index));
  refreshFaders();
};
function redrawScore() {
  drawLesson();
  followTab(engine?.loaded ? engine.position : position);
}
$('stackTabs').onclick = () => {
  if (stackedSongs.has(current)) stackedSongs.delete(current);
  else stackedSongs.add(current);
  redrawScore();
};
$('scoreFile').onclick = () => {
  const title = song().title + ' - ' + lesson.title;
  const xml = scoreXML(title, song().bpm * rate, lesson.bars, shownParts(), pitch() - (lesson.tabPitch || 0));
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }));
  const a = document.createElement('a');
  a.download = (title + ' - ' + shownParts().map((p) => p.label).join(' + ')).replace(/[\\/:*?"<>|]/g, '-') + '.musicxml';
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
function setupTab() {
  tabClips = isFull() ? Object.values(song().clips).filter(hasTab).sort((a, b) => a.start - b.start) : [];
  lesson = null;
  $('showTab').hidden = $('tabGuide').hidden = !tabClips.length;
  $('lesson').hidden = !tabEnabled || !tabClips.length;
  press($('showTab'), !$('lesson').hidden);
  const picker = $('tabPart');
  picker.replaceChildren(new Option('Jump to tab…', ''));
  for (const [i, clip] of tabClips.entries())
    picker.add(new Option(clip.title + ' · ' + time(clip.start), String(i)));
  picker.options[0].disabled = true;
  if (!$('lesson').hidden) followTab(engine?.loaded ? engine.position : position);
}
$('tabPart').onchange = (event) => {
  const clip = tabClips[event.target.value];
  if (!clip) return;
  if (markA !== null) {
    markA = markB = null;
    repeat = false;
    applyTime();
  }
  seek(clip.start);
  updateControls();
  event.target.blur();
};
$('showTab').onclick = () => {
  tabEnabled = !tabEnabled;
  setupTab();
};
function drawRanges(patternBars) {
  const { bars, start } = lesson;
  const loops = $('tabLoops');
  loops.replaceChildren();
  function range(label, first, count) {
    const button = document.createElement('button');
    button.textContent = label;
    const a = tabTime(lesson, first * 4);
    const b = Math.min(start + lesson.duration, tabTime(lesson, (first + count) * 4));
    button.dataset.start = a;
    button.dataset.end = b;
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return rangeMark('clear');
      markA = a;
      markB = b;
      repeat = true;
      applyTime();
      seek(a);
      updateControls();
    };
    loops.append(button);
  }
  range('All ' + bars + ' bars', 0, bars);
  if (patternBars < bars)
    range('Riff', firstBar - firstBar % patternBars, patternBars);
  for (let i = firstBar; i < Math.min(bars, firstBar + 2); i++) range('Bar ' + (i + 1), i, 1);
  updateTabLoop();
}
const stringLabels = () => '<div class="stringLabels">' +
  guitarStrings.map((name) => '<span>' + name + '</span>').join('') + '</div>';
function neckView(part, fingering) {
  const { low, high, at, folded } = fingering;
  $('tabTuning').textContent = folded ? 'Standard · octave adjusted' : 'Standard tuning';
  const neck = $('frets');
  neck.innerHTML = stringLabels();
  for (let fret = low; fret <= high; fret++) {
    const col = document.createElement('div');
    col.className = 'fret';
    col.textContent = fret;
    neck.append(col);
  }
  const marks = new Set();
  for (const slot of part.tab.flat()) {
    if (slot?.note && slot.link) marks.add(slot.link);
    if (slot?.mark) marks.add(slot.mark);
    if (slot?.bend) marks.add('bend');
    for (const [string, base] of tabNotes(slot)) {
      const fret = at(base), id = 'finger-' + string + '-' + fret;
      if ($(id)) continue;
      const dot = document.createElement('b');
      dot.id = id;
      dot.textContent = noteNames[(openPitches[string - 1] + fret) % 12];
      dot.style.gridRow = string + 1;
      neck.children[fret - low + 1].append(dot);
    }
  }
  $('scoreHint').textContent = part.hint || '';
  $('techKey').replaceChildren();
  for (const mark of marks) {
    const key = document.createElement('span');
    const symbol = document.createElement('b');
    symbol.textContent = techniqueSymbols[mark] || '↗';
    key.append(symbol, techniqueNames[mark] || 'Bend');
    $('techKey').append(key);
  }
}
function drawBar(bar, number, at, label) {
  const row = document.createElement('div');
  row.className = 'tabBar';
  row.dataset.bar = number;
  row.innerHTML = stringLabels();
  const counts = bar.length === 16 ? ['', 'e', '&', 'a'] : ['', '&'];
  const attacks = attackInfo(bar);
  let attack = 0, held;
  bar.forEach((slot, i) => {
    const cell = document.createElement('button');
    cell.className = i % counts.length ? 'tabSlot' : 'tabSlot beat';
    const beat = 1 + Math.floor(i / counts.length);
    cell.textContent = counts[i % counts.length] || beat;
    const target = tabTime(lesson, (number + i / bar.length) * 4);
    cell.onclick = () => seek(target);
    if (slot !== null) {
      const info = attacks[attack];
      engrave(cell, info, attacks[attack - 1], attacks[attack + 1], bar.length);
      attack++;
      if (!info.notes.length) {
        cell.dataset.finger = slot;
        cell.title = slot === 'rest' ? 'Rest' : 'Muted stroke';
        const mark = document.createElement('b');
        mark.textContent = slot === 'rest' ? '–' : '×';
        mark.style.gridRow = 5;
        cell.append(mark);
      } else {
        const names = [], ids = [];
        for (const [string, base] of info.notes) {
          const fret = at(base), midi = openPitches[string - 1] + fret;
          names.push(noteNames[midi % 12] + (Math.floor(midi / 12) - 1));
          ids.push('finger-' + string + '-' + fret);
          const number = document.createElement('b');
          number.textContent = fret;
          number.style.gridRow = string + 1;
          cell.append(number);
        }
        cell.dataset.finger = ids.join(' ');
        const [string, base] = info.notes[0];
        const note = names.length > 1 ? names.join(' · ') :
          names[0] + ' · ' + guitarStrings[string - 1] + ' string · Fret ' + at(base);
        cell.title = [note, ...techniques(info.meta)].join(' · ');
      }
      held = cell;
    } else {
      cell.title = 'Hold · ' + held.title;
    }
    cell.setAttribute('aria-label', label + ', bar ' + (number + 1) + ', beat ' +
      (1 + i / counts.length) + ', ' + cell.title);
    row.append(cell);
  });
  return row;
}
function drawLesson() {
  const parts = scoreParts(lesson), focus = activePart(parts);
  const all = stackedSongs.has(current), staff = $('notation');
  const shift = pitch() - (lesson.tabPitch || 0);
  lastStep = null;
  $('tabVoices').replaceChildren();
  $('tabVoices').hidden = $('stackTabs').hidden = parts.length < 2;
  $('stackTabs').textContent = all ? 'One part' : 'Show all';
  press($('stackTabs'), all);
  for (const p of parts) {
    const button = document.createElement('button');
    button.dataset.voice = p.id;
    button.textContent = p.label;
    press(button, p.id === focus.id);
    button.onclick = () => {
      partChoices.set(current, p.id);
      redrawScore();
    };
    $('tabVoices').append(button);
  }
  updatePartSolo();
  drawRanges(focus.tab.length);
  const last = Math.min(lesson.bars, firstBar + 2);
  $('tabBars').textContent = (firstBar + 1 === last ? 'Bar ' + last :
    'Bars ' + (firstBar + 1) + '–' + last) + ' of ' + lesson.bars;
  staff.replaceChildren();
  rows = [];
  const visible = all ? parts : [focus];
  staff.classList.toggle('stacked', visible.length > 1);
  staff.classList.toggle('dense', visible.some((p) => p.tab[0].length === 16));
  for (const p of visible) {
    const active = p.id === focus.id;
    const system = document.createElement('div');
    system.className = 'partScore';
    system.dataset.voice = p.id;
    const fingering = tabFingering(p.tab, shift);
    if (active) neckView(p, fingering);
    if (visible.length > 1) {
      const caption = document.createElement('button');
      caption.className = 'partCaption';
      caption.textContent = p.label;
      press(caption, active);
      caption.onclick = () => {
        partChoices.set(current, p.id);
        redrawScore();
      };
      system.append(caption);
    }
    const line = document.createElement('div');
    line.className = 'staffLine';
    for (let b = firstBar; b < last; b++) {
      const bar = p.tab[b % p.tab.length];
      const row = drawBar(bar, b, fingering.at, p.label);
      rows.push({ row, bar: b, slots: bar.length, active });
      line.append(row);
    }
    system.append(line);
    staff.append(system);
  }
}
function followTab(t) {
  const clip = tabClips.find((c) => t + 1e-7 < c.start + c.duration) ?? tabClips.at(-1);
  const playing = t >= clip.start - 0.001 && t < clip.start + clip.duration;
  const beat = playing ? Math.max(0, tabOffset(clip, t)) : 0;
  const tick = Math.min(clip.bars * 16 - 1, Math.floor(beat * 4 + 1e-6));
  const first = Math.floor(tick / 32) * 2;
  if (lesson !== clip || firstBar !== first) {
    lesson = clip;
    firstBar = first;
    drawLesson();
  }
  const step = playing ? tick : t < clip.start ? -1 : -2;
  if (lastStep === step) return;
  lastStep = step;
  const selected = playing ? String(tabClips.indexOf(clip)) : '';
  if ($('tabPart').value !== selected) $('tabPart').value = selected;
  $('lesson').querySelectorAll('[aria-current=true]').forEach((el) => el.removeAttribute('aria-current'));
  if (!playing) {
    for (const { row, bar } of rows) row.classList.toggle('currentBar', bar === firstBar);
    $('playingNote').textContent = t < clip.start
      ? 'Next · ' + clip.title + ' at ' + time(clip.start)
      : 'End of tab · ' + clip.title;
    return;
  }
  for (const { row, bar, slots, active } of rows) {
    const isCurrent = bar === Math.floor(tick / 16);
    row.classList.toggle('currentBar', isCurrent);
    if (!isCurrent) continue;
    const cell = row.children[1 + Math.floor((tick % 16) * slots / 16)];
    cell.setAttribute('aria-current', 'true');
    if (!active) continue;
    let note = cell;
    while (!note.dataset.finger) note = note.previousElementSibling;
    if (note.dataset.finger.startsWith('finger-')) {
      const neck = $('frets');
      for (const id of note.dataset.finger.split(' ')) {
        const dot = $(id);
        dot.setAttribute('aria-current', 'true');
        if (neck.scrollWidth <= neck.clientWidth) continue;
        const box = neck.getBoundingClientRect(), x = dot.getBoundingClientRect();
        if (x.left < box.left || x.right > box.right)
          neck.scrollLeft += x.left - box.left - (box.width - x.width) / 2;
      }
    }
    $('playingNote').textContent = note.title;
  }
}
function updateTabLoop() {
  for (const b of $('tabLoops').children)
    press(b, repeat && markA === +b.dataset.start && markB === +b.dataset.end);
}
