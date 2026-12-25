// Standalone engraving and MusicXML helpers from src/library/{tab,score}.js.
export const openPitches = [64, 59, 55, 50, 45, 40];
export const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export function tabNotes(slot) {
  if (slot?.note) slot = slot.note;
  if (!Array.isArray(slot)) return [];
  return Array.isArray(slot[0]) ? slot : [slot];
}
export function tabFingering(tab, shift) {
  const frets = tab.flat().flatMap(tabNotes).map(([, fret]) => fret);
  const min = frets.length ? Math.min(...frets) : 0;
  const max = frets.length ? Math.max(...frets) : 0;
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

// Durations are in sixteenth notes. The display and the MusicXML writer use
// the same attacks, including rests, links and held notes.
const techniqueNames = {
  slide: 'Slide', hammer: 'Hammer-on', pull: 'Pull-off', vibrato: 'Vibrato',
  pm: 'Palm mute', down: 'Downstroke', up: 'Upstroke', accent: 'Accent',
  staccato: 'Staccato', ring: 'Let ring', tap: 'Tap',
};
const techniqueSymbols = {
  slide: '╱', hammer: 'H', pull: 'P', vibrato: '∿', pm: 'P.M.', down: '⊓',
  up: 'V', accent: '>', staccato: '•', ring: 'l.r.', tap: 'T',
};
const bendSize = ['', '1/2', 'full', '1½', '2'];
function attackInfo(bar) {
  const attacks = [];
  bar.forEach((value, i) => {
    if (value === null) return;
    const previous = attacks.at(-1);
    const meta = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const info = { i, value, meta, notes: tabNotes(value), span: bar.length - i };
    if (previous) {
      previous.span = i - previous.i;
      if (meta.link) {
        previous.startLink = meta.link;
        info.distance = previous.span;
        info.from = previous.notes[0][1];
      }
    }
    attacks.push(info);
  });
  for (const a of attacks) a.duration = (a.span * 16) / bar.length;
  return attacks;
}
function techniques(meta) {
  const names = [meta.link, meta.mark].filter(Boolean).map((key) => techniqueNames[key]);
  if (meta.bend)
    names.push('Bend ' + bendSize[meta.bend] + ' tone' + (meta.release ? ' and release' : ''));
  return names;
}
function scoreIcon(cell, kind, path, width = 1) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('class', kind);
  el.setAttribute('viewBox', '0 0 100 24');
  el.setAttribute('preserveAspectRatio', 'none');
  el.setAttribute('aria-hidden', 'true');
  if (kind !== 'rhythmRest') el.style.width = width * 100 + '%';
  // Paths come only from the fixed engraving symbols below.
  el.innerHTML = '<path vector-effect="non-scaling-stroke" d="' + path + '"/>';
  cell.append(el);
  return el;
}
function scoreLabel(cell, label, style) {
  const el = document.createElement('span');
  el.className = style;
  el.textContent = label;
  el.setAttribute('aria-hidden', 'true');
  cell.append(el);
  return el;
}
function engrave(cell, a, before, after, slots) {
  const { notes, value, meta, span, duration } = a;
  if (meta.link) {
    const rising = notes[0][1] > a.from;
    const slide = meta.link === 'slide';
    const link = scoreIcon(cell, 'join ' + (slide ? 'gliss' : 'legato'),
      slide ? (rising ? 'M22 17 L78 7' : 'M22 7 L78 17') : 'M2 20 Q50 -2 98 20', a.distance);
    link.style.setProperty('--line', notes[0][0]);
    if (!slide) {
      const letter = scoreLabel(cell, techniqueSymbols[meta.link], 'joinName');
      letter.style.setProperty('--line', notes[0][0]);
      letter.style.left = (0.5 - a.distance / 2) * 100 + '%';
    }
  }
  if (meta.bend) {
    const path = meta.release ? 'M0 22 Q24 22 42 5 M32 10 L42 5 L45 12 M46 5 Q64 22 90 22 L80 16 M90 22 L79 23'
      : 'M0 22 Q60 23 87 4 L74 9 M87 4 L86 13';
    const width = Math.max(0.5, Math.min(3, span - 0.5));
    scoreIcon(cell, 'bendArrow', path, width);
    const size = scoreLabel(cell, bendSize[meta.bend], 'bendSize');
    size.style.left = (0.45 + width * (meta.release ? 0.42 : 0.8)) * 100 + '%';
  }
  if (meta.mark === 'vibrato') {
    scoreIcon(cell, 'vibrato', 'M0 13 Q6 -2 12 13 T24 13 T36 13 T48 13 T60 13 T72 13 T84 13 T96 13',
      Math.min(2.4, span - 0.14));
  } else if (meta.mark) scoreLabel(cell, techniqueSymbols[meta.mark], 'playingMark');
  if (value === 'rest') {
    // Many browser fonts omit the musical-symbols block.
    const path = duration >= 8 ? 'M18 10 H82 V14 H18 Z'
      : duration >= 4 ? 'M28 2 L66 8 L34 13 L68 17 Q10 13 38 22'
      : duration >= 2 ? 'M22 6 Q20 0 37 4 Q48 10 75 4 L43 21'
      : 'M31 4 Q35 0 48 4 Q58 8 79 3 L45 21 M19 11 Q15 7 31 9 Q45 14 67 9';
    scoreIcon(cell, 'rhythmRest', path);
    return;
  }
  if (duration >= 16) return;
  const n = duration < 2 ? 2 : duration < 4 ? 1 : 0;
  const beat = (attack) => Math.floor((attack.i * 4) / slots);
  const join = (other, level) => other && other.value !== 'rest' &&
    other.duration < 4 / level && beat(other) === beat(a);
  const stem = scoreLabel(cell, '', 'rhythmStem');
  if (duration >= 8) stem.classList.add('halfNote');
  if ([3, 6, 12].includes(duration)) stem.classList.add('dotted');
  for (let level = 1; level <= n; level++) {
    const next = join(after, level);
    if (!next && join(before, level)) continue;
    const beam = scoreLabel(cell, '', 'rhythmBeam');
    beam.style.bottom = level === 1 ? '5px' : '10px';
    beam.style.width = next ? 'calc(' + span * 100 + '% + 1px)' : '6px';
    if (!next && join(before, 1)) beam.style.transform = 'translateX(-100%)';
  }
}

function xmlText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function pitchXML(midi, tuning = false) {
  const name = noteNames[midi % 12], prefix = tuning ? 'tuning-' : '';
  const tag = (key, v) => '<' + prefix + key + '>' + v + '</' + prefix + key + '>';
  return tag('step', name[0]) + (name.length > 1 ? tag('alter', 1) : '') +
    tag('octave', Math.floor(midi / 12) - 1);
}
function attackXML(a, fingering) {
  const { meta, notes, duration, value } = a;
  const rest = value === 'rest', dead = value === 'mute';
  const pitches = notes.length ? notes : [[4, 0]];
  const types = { 1: '16th', 2: 'eighth', 3: 'eighth', 4: 'quarter', 6: 'quarter',
    8: 'half', 12: 'half', 16: 'whole' };
  let out = '';
  for (const [i, [string, base]] of pitches.entries()) {
    const fret = dead ? 0 : fingering.at(base);
    out += '<note>' + (i ? '<chord/>' : '');
    out += rest ? '<rest/>' : '<pitch>' + pitchXML(openPitches[string - 1] + fret) + '</pitch>';
    out += '<duration>' + duration + '</duration>';
    // Preserve the exact length when a hold needs more than a single dotted symbol.
    if (types[duration]) out += '<type>' + types[duration] + '</type>';
    if ([3, 6, 12].includes(duration)) out += '<dot/>';
    if (dead) out += '<notehead>x</notehead>';
    if (!rest) {
      let technical = '<string>' + string + '</string><fret>' + fret + '</fret>', extra = '';
      if (!i) {
        for (const [link, side] of [[meta.link, 'stop'], [a.startLink, 'start']]) {
          if (link === 'slide') extra += '<slide type="' + side + '" line-type="solid"/>';
          if (link === 'hammer' || link === 'pull') {
            const tag = link === 'hammer' ? 'hammer-on' : 'pull-off';
            technical += '<' + tag + ' type="' + side + '">' +
              (side === 'start' ? techniqueSymbols[link] : '') + '</' + tag + '>';
            extra += '<slur type="' + side + '"/>';
          }
        }
        if (meta.bend) {
          const bend = '<bend><bend-alter>' + meta.bend + '</bend-alter>';
          technical += bend + '</bend>';
          if (meta.release) technical += bend + '<release/></bend>';
        }
        if (meta.mark === 'up' || meta.mark === 'down') technical += '<' + meta.mark + '-bow/>';
        if (meta.mark === 'tap') technical += '<tap>T</tap>';
        if (meta.mark === 'pm' || meta.mark === 'ring' || meta.mark === 'vibrato')
          technical += '<other-technical>' + techniqueNames[meta.mark] + '</other-technical>';
        if (meta.mark === 'staccato' || meta.mark === 'accent')
          extra += '<articulations><' + meta.mark + '/></articulations>';
      }
      out += '<notations><technical>' + technical + '</technical>' + extra + '</notations>';
    }
    out += '</note>';
  }
  return out;
}
function scoreXML(title, bpm, bars, scores, shift) {
  const tuning = [...openPitches].reverse().map((midi, i) =>
    '<staff-tuning line="' + (i + 1) + '">' + pitchXML(midi, true) + '</staff-tuning>').join('');
  let parts = '', body = '';
  scores.forEach(({ label, tab }, i) => {
    const id = 'P' + (i + 1);
    parts += '<score-part id="' + id + '"><part-name>' + xmlText(label) + '</part-name></score-part>';
    const fingering = tabFingering(tab, shift);
    body += '<part id="' + id + '">';
    for (let n = 0; n < bars; n++) {
      body += '<measure number="' + (n + 1) + '">';
      if (!n) {
        body += '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type>' +
          '</time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>' +
          tuning + '</staff-details></attributes>';
        if (!i) body += '<sound tempo="' + Number(bpm.toFixed(3)) + '"/>';
      }
      body += attackInfo(tab[n % tab.length]).map((a) => attackXML(a, fingering)).join('');
      body += '</measure>';
    }
    body += '</part>';
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">' +
    '<work><work-title>' + xmlText(title) + '</work-title></work><part-list>' +
    parts + '</part-list>' + body + '</score-partwise>';
}

export { attackInfo, engrave, techniques, scoreXML, techniqueNames, techniqueSymbols };
