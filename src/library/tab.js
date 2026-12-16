// A tab is a repeating phrase of eighth-note slots. Null holds the previous note.
const guitarStrings = ['e', 'B', 'G', 'D', 'A', 'E'];
const openPitches = [64, 59, 55, 50, 45, 40];
const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const barTime = () => 240 / song().bpm;
function phraseBar(t) {
  const { bars, tab } = passage();
  const bar = Math.min(bars - 1, Math.floor(t / barTime() + 1e-7));
  return bar - (bar % tab.length);
}
function practiceLoop(first, count) {
  const start = (phraseBar(engine?.position ?? position) + first) * barTime();
  markA = count ? start : null;
  markB = count ? Math.min(duration(), start + count * barTime()) : null;
  repeat = true;
  applyTime();
  seek(markA ?? 0);
  updateControls();
}
function drawLesson() {
  const { tab, bars } = passage();
  $('lesson').hidden = !tab;
  $('modes').querySelector('[data-mode=cut]').textContent = tab ? 'Guitar' : 'Removed part';
  if (!tab) return;
  $('mixHeading').textContent = methods[method] + ' · Lead guitar';
  const loops = $('tabLoops');
  loops.replaceChildren();
  function range(label, first, count) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => practiceLoop(first, count);
    loops.append(button);
  }
  range('All ' + bars + ' bars', 0, 0);
  range('Riff', 0, tab.length);
  tab.forEach((_, i) => range('Bar ' + (i + 1), i, 1));

  const frets = tab.flat().filter(Boolean).map(([, fret]) => fret);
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
  staff.replaceChildren();
  tab.forEach((bar, b) => {
    const row = document.createElement('div');
    row.className = 'tabBar';
    row.innerHTML = `<div class="stringLabels">${labels}</div>`;
    bar.forEach((note, i) => {
      const cell = document.createElement('button');
      cell.className = 'tabSlot';
      cell.textContent = i % 2 ? '&' : 1 + i / 2;
      cell.onclick = () => seek((phraseBar(engine?.position ?? position) + b + i / 8) * barTime());
      cell.title = 'Hold';
      if (note) {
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
      cell.setAttribute('aria-label', `Bar ${b + 1}, beat ${1 + i / 2}: ${cell.title}`);
      row.append(cell);
    });
    staff.append(row);
  });
}
function followTab(t) {
  const first = phraseBar(t), size = passage().tab.length;
  const step = Math.min(size * 8 - 1, Math.floor((t / barTime() - first) * 8 + 1e-6));
  const row = $('notation').children[Math.floor(step / 8)];
  const cell = row.children[1 + step % 8];
  const label = `Pass ${first / size + 1} of ${passage().bars / size}`;
  if ($('tabBars').textContent !== label) $('tabBars').textContent = label;
  if (cell.matches('[aria-current=true]')) return;
  $('lesson').querySelectorAll('[aria-current=true]').forEach((el) => el.removeAttribute('aria-current'));
  cell.setAttribute('aria-current', 'true');
  let note = cell;
  while (!note.dataset.finger) note = note.previousElementSibling;
  $(note.dataset.finger).setAttribute('aria-current', 'true');
  $('playingNote').textContent = note.title;
}
function updateTabLoop() {
  let active = repeat ? 0 : -1;
  if (selection()) {
    const bar = Math.round(markA / barTime()) % passage().tab.length;
    active = markB - markA > barTime() * 1.5 ? 1 : 2 + bar;
  }
  [...$('tabLoops').children].forEach((button, i) => press(button, i === active));
}
