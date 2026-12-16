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
let tabEnabled = false, tabClips = [], lesson, firstBar;
function setupTab() {
  tabClips = isFull()
    ? Object.values(song().clips).filter((c) => c.tab).sort((a, b) => a.start - b.start)
    : [];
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
function drawLesson() {
  const { tab, bars, start } = lesson;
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
  if (tab.length < bars) range('Riff', firstBar, tab.length);
  tab.forEach((_, i) => range('Bar ' + (firstBar + i + 1), firstBar + i, 1));
  updateTabLoop();

  const { low, high, at, folded } = tabFingering(tab, pitch() - (lesson.tabPitch || 0));
  $('tabTuning').textContent = folded ? 'Standard · octave adjusted' : 'Standard tuning';
  const labels = guitarStrings.map((name) => `<span>${name}</span>`).join('');
  const neck = $('frets');
  neck.innerHTML = `<div class="stringLabels">${labels}</div>`;
  for (let fret = low; fret <= high; fret++) {
    const col = document.createElement('div');
    col.className = 'fret';
    col.textContent = fret;
    neck.append(col);
  }
  const staff = $('notation');
  $('tabBars').textContent = '';
  const counts = tab[0].length === 16 ? ['', 'e', '&', 'a'] : ['', '&'];
  staff.replaceChildren();
  tab.forEach((bar, b) => {
    const row = document.createElement('div');
    row.className = 'tabBar';
    row.innerHTML = `<div class="stringLabels">${labels}</div>`;
    bar.forEach((note, i) => {
      const cell = document.createElement('button');
      cell.className = i % counts.length ? 'tabSlot' : 'tabSlot beat';
      const beat = 1 + i / counts.length;
      cell.textContent = counts[i % counts.length] || beat;
      const target = tabTime(lesson, (firstBar + b + i / bar.length) * 4);
      cell.onclick = () => seek(target);
      cell.title = 'Hold';
      if (note === 'rest' || note === 'mute') {
        cell.dataset.finger = note;
        cell.title = note === 'rest' ? 'Rest' : 'Muted stroke';
        const mark = document.createElement('b');
        mark.textContent = note === 'rest' ? '–' : '×';
        mark.style.gridRow = 5;
        cell.append(mark);
      } else if (note) {
        const notes = tabNotes(note);
        const names = [], ids = [];
        for (const [string, base] of notes) {
          const fret = at(base), midi = openPitches[string - 1] + fret;
          const name = noteNames[midi % 12] + (Math.floor(midi / 12) - 1);
          const id = `finger-${string}-${fret}`;
          names.push(name);
          ids.push(id);
          const number = document.createElement('b');
          number.textContent = fret;
          number.style.gridRow = string + 1;
          cell.append(number);
          if (!$(id)) {
            const dot = document.createElement('b');
            dot.id = id;
            dot.textContent = noteNames[midi % 12];
            dot.style.gridRow = string + 1;
            neck.children[fret - low + 1].append(dot);
          }
        }
        cell.dataset.finger = ids.join(' ');
        const [string, base] = notes[0];
        cell.title = names.length > 1
          ? names.join(' · ')
          : `${names[0]} · ${guitarStrings[string - 1]} string · Fret ${at(base)}`;
      }
      cell.setAttribute('aria-label', `Bar ${firstBar + b + 1}, beat ${beat}: ${cell.title}`);
      row.append(cell);
    });
    staff.append(row);
  });
}
function followTab(t) {
  const clip = tabClips.find((c) => t + 1e-7 < c.start + c.duration) ?? tabClips.at(-1);
  const { tab, start, bars } = clip;
  const size = tab.length, slots = tab[0].length;
  const playing = t >= start - 0.001 && t < start + clip.duration;
  const offset = playing ? Math.max(0, tabOffset(clip, t)) / 4 : 0;
  const slot = Math.min(bars * slots - 1, Math.floor(offset * slots + 1e-6));
  const first = Math.floor(slot / (size * slots)) * size;
  if (lesson !== clip || firstBar !== first) {
    lesson = clip;
    firstBar = first;
    drawLesson();
  }
  const step = slot - first * slots;
  const bar = Math.floor(step / slots);
  const row = $('notation').children[bar];
  const cell = row.children[1 + step % slots];
  if (playing && cell.matches('[aria-current=true]')) return;
  const selected = playing ? String(tabClips.indexOf(clip)) : '';
  if ($('tabPart').value !== selected) $('tabPart').value = selected;
  const page = bar - bar % 2;
  const label = size > 2 || (size === bars && size > 1)
    ? `Bars ${first + page + 1}–${first + Math.min(page + 2, size)} of ${bars}`
    : `Pass ${first / size + 1} of ${bars / size}`;
  if ($('tabBars').textContent !== label) {
    $('tabBars').textContent = label;
    [...$('notation').children].forEach((el, i) => { el.hidden = i < page || i >= page + 2; });
  }
  $('lesson').querySelectorAll('[aria-current=true]').forEach((el) => el.removeAttribute('aria-current'));
  if (!playing) {
    $('playingNote').textContent = t < start
      ? 'Next · ' + clip.title + ' at ' + time(start)
      : 'End of tab · ' + clip.title;
    return;
  }
  cell.setAttribute('aria-current', 'true');
  let note = cell;
  while (!note.dataset.finger) note = note.previousElementSibling;
  if (note.dataset.finger.startsWith('finger-')) {
    for (const id of note.dataset.finger.split(' ')) $(id).setAttribute('aria-current', 'true');
  }
  $('playingNote').textContent = note.title;
}
function updateTabLoop() {
  for (const b of $('tabLoops').children)
    press(b, repeat && markA === +b.dataset.start && markB === +b.dataset.end);
}
