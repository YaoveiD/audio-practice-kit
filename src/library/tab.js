// A tab repeats in eighth or sixteenth notes. Null holds the previous note.
const guitarStrings = ['e', 'B', 'G', 'D', 'A', 'E'];
const openPitches = [64, 59, 55, 50, 45, 40];
const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const barTime = () => 240 / song().bpm;
let tabEnabled = false, tabClips = [], lesson, firstBar;
function setupTab() {
  tabClips = isFull()
    ? Object.values(song().clips).filter((c) => c.tab).sort((a, b) => a.start - b.start)
    : [];
  lesson = null;
  $('showTab').hidden = !tabClips.length;
  $('lesson').hidden = !tabEnabled || !tabClips.length;
  press($('showTab'), !$('lesson').hidden);
  if (!$('lesson').hidden) followTab(engine?.position ?? position);
}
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
    const a = start + first * barTime();
    const b = Math.min(start + lesson.duration, start + (first + count) * barTime());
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

  const frets = tab.flat().filter(Array.isArray).map(([, fret]) => fret);
  let shift = pitch();
  if (Math.max(...frets) + shift > 24) shift -= 12;
  if (Math.min(...frets) + shift < 0) shift += 12;
  const low = Math.max(0, Math.min(...frets) + shift - 1);
  const high = Math.min(24, Math.max(...frets) + shift + 1);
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
      cell.onclick = () => seek(start + (firstBar + b + i / bar.length) * barTime());
      cell.title = 'Hold';
      if (note === 'rest') {
        cell.dataset.finger = 'rest';
        cell.title = 'Rest';
      } else if (note) {
        const [string, base] = note, fret = base + shift, midi = openPitches[string - 1] + fret;
        const name = noteNames[midi % 12] + (Math.floor(midi / 12) - 1);
        const id = `finger-${string}-${fret}`;
        cell.dataset.finger = id;
        cell.title = `${name} · ${guitarStrings[string - 1]} string · Fret ${fret}`;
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
  const offset = playing ? Math.max(0, t - start) / barTime() : 0;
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
  const page = bar - bar % 2;
  const label = size > 2
    ? `Bars ${first + page + 1}–${first + Math.min(page + 2, size)} of ${bars}`
    : `Pass ${first / size + 1} of ${bars / size}`;
  if ($('tabBars').textContent !== label) {
    $('tabBars').textContent = label;
    [...$('notation').children].forEach((el, i) => { el.hidden = i < page || i >= page + 2; });
  }
  $('lesson').querySelectorAll('[aria-current=true]').forEach((el) => el.removeAttribute('aria-current'));
  if (!playing) {
    $('playingNote').textContent = 'Tab starts at ' + roundedTime(start);
    return;
  }
  cell.setAttribute('aria-current', 'true');
  let note = cell;
  while (!note.dataset.finger) note = note.previousElementSibling;
  if (note.dataset.finger !== 'rest') $(note.dataset.finger).setAttribute('aria-current', 'true');
  $('playingNote').textContent = note.title;
}
function updateTabLoop() {
  for (const b of $('tabLoops').children)
    press(b, repeat && markA === +b.dataset.start && markB === +b.dataset.end);
}
