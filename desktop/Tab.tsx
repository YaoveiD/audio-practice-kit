import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import Choice from './Choice';
import {
  attackInfo,
  engrave,
  noteNames,
  openPitches,
  scoreXML,
  tabFingering,
  tabNotes,
  techniques,
  techniqueNames,
  techniqueSymbols,
} from './score.js';

type Note = [number, number];
type Technique = { note: Note | Note[]; link?: string; mark?: string; bend?: number; release?: boolean };
type Slot = Note | Note[] | Technique | 'rest' | 'mute' | null;
type Score = { tab: Slot[][]; hint?: string };
type Part = { label: string; tracks?: Record<string, string> };
export type Passage = {
  title: string;
  start: number;
  duration: number;
  bars: number;
  tabBeats?: number[];
  tabPitch?: number;
  tab?: Slot[][];
  tabs?: Record<string, Score>;
  focus?: string;
};
type Props = {
  title: string;
  bpm: number;
  rate: number;
  pitch: number;
  clips: Passage[];
  parts: Record<string, Part>;
  set: string;
  trackIds: string[];
  soloId?: string;
  voice: string;
  stacked: boolean;
  position: number;
  start: number | null;
  end: number | null;
  focus: (voice: string) => void;
  stack: () => void;
  solo: (index: number) => void;
  seek: (time: number, jump?: boolean) => void;
  loop: (start: number, end: number) => void;
  save: (title: string, xml: string) => void;
};
const strings = ['e', 'B', 'G', 'D', 'A', 'E'];
const labels = (
  <div className="strings" aria-hidden="true">
    {strings.map((s) => (
      <span key={s}>{s}</span>
    ))}
  </div>
);

function time(clip: Passage, beat: number, bpm: number) {
  const grid = clip.tabBeats;
  if (!grid) return clip.start + (beat * 60) / bpm;
  const i = Math.min(Math.floor(beat), grid.length - 2);
  return grid[i] + (grid[i + 1] - grid[i]) * (beat - i);
}
function beatAt(clip: Passage, seconds: number, bpm: number) {
  const grid = clip.tabBeats;
  if (!grid) return ((seconds - clip.start) * bpm) / 60;
  const next = grid.findIndex((t) => t > seconds);
  const i = next < 0 ? grid.length - 2 : Math.max(0, next - 1);
  return i + (seconds - grid[i]) / (grid[i + 1] - grid[i]);
}
function describe(slot: Slot, at: (base: number) => number) {
  if (slot === 'rest' || slot === 'mute') return slot === 'rest' ? 'Rest' : 'Muted stroke';
  const notes: Note[] = tabNotes(slot);
  const names = notes.map(([string, base]) => {
    const midi = openPitches[string - 1] + at(base);
    return noteNames[midi % 12] + (Math.floor(midi / 12) - 1);
  });
  if (notes.length === 1) names.push(`${strings[notes[0][0] - 1]} string`, `Fret ${at(notes[0][1])}`);
  return [...names, ...techniques(slot ?? {})].join(' · ');
}

type BarProps = Pick<Props, 'seek' | 'bpm'> & {
  clip: Passage;
  number: number;
  part: Score & Part;
  shift: number;
  current: number;
};
const Bar = React.memo(function Bar({ clip, number, part, shift, current, seek, bpm }: BarProps) {
  const bar = part.tab[number % part.tab.length];
  const { at } = tabFingering(part.tab, shift);
  const counts = bar.length === 16 ? ['', 'e', '&', 'a'] : ['', '&'];
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const cells = row.current!.querySelectorAll('.engraving');
    const attacks = attackInfo(bar);
    attacks.forEach((a, i) => engrave(cells[a.i], a, attacks[i - 1], attacks[i + 1], bar.length));
    return () => cells.forEach((el) => el.replaceChildren());
  }, [bar]);
  let held = '';
  return (
    <div className="bar" ref={row}>
      {labels}
      {bar.map((slot, i) => {
        const notes: Note[] = tabNotes(slot);
        if (slot !== null) held = describe(slot, at);
        const label = slot === null ? 'Hold · ' + held : held;
        const beat = i / counts.length;
        return (
          <button
            key={i}
            className={Number.isInteger(beat) ? 'slot beat' : 'slot'}
            title={label}
            aria-label={`${part.label}, bar ${number + 1}, beat ${beat + 1}, ${label}`}
            aria-current={i === current}
            onClick={() => seek(time(clip, 4 * number + beat, bpm))}
          >
            {counts[i % counts.length] || beat + 1}
            {notes.map(([string, base]) => (
              <b key={string} style={{ gridRow: string + 1 }}>
                {at(base)}
              </b>
            ))}
            {(slot === 'rest' || slot === 'mute') && (
              <b style={{ gridRow: 5 }}>{slot === 'rest' ? '–' : '×'}</b>
            )}
            <span className="engraving" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
});

const Neck = React.memo(function Neck({
  score,
  shift,
  held,
  message,
}: {
  score: Score;
  shift: number;
  held: Slot;
  message: string;
}) {
  const { at, low, high, folded } = tabFingering(score.tab, shift);
  const dots = new Set<string>(),
    marks = new Set<string>();
  for (const slot of score.tab.flat()) {
    for (const [string, fret] of tabNotes(slot)) dots.add(`${string}-${at(fret)}`);
    if (typeof slot === 'object' && slot && 'note' in slot) {
      if (slot.mark) marks.add(slot.mark);
      if (slot.link) marks.add(slot.link);
      if (slot.bend) marks.add('bend');
    }
  }
  const active = new Set(tabNotes(held).map(([string, fret]) => `${string}-${at(fret)}`));
  const neck = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = neck.current!;
    const dot = box.querySelector<HTMLElement>('[aria-current=true]');
    if (!dot) return;
    const x = dot.getBoundingClientRect().left - box.getBoundingClientRect().left;
    if (x < 0 || x + dot.offsetWidth > box.clientWidth) box.scrollLeft += x - box.clientWidth / 2;
  }, [held, shift]);
  return (
    <div className="neck">
      <div className="neckInfo">
        <span>{folded ? 'Octave adjusted' : 'Standard tuning'}</span>
        <strong>{message || describe(held, at)}</strong>
      </div>
      <div className="frets" ref={neck} aria-hidden="true">
        {labels}
        {Array.from({ length: high - low + 1 }, (_, i) => i + low).map((fret) => (
          <div className="fret" key={fret}>
            {fret}
            {strings.map((name, j) => {
              const key = `${j + 1}-${fret}`;
              return (
                dots.has(key) && (
                  <b key={name} aria-current={active.has(key)} style={{ gridRow: j + 2 }}>
                    {noteNames[(openPitches[j] + fret) % 12]}
                  </b>
                )
              );
            })}
          </div>
        ))}
      </div>
      {score.hint && <p>{score.hint}</p>}
      <div className="techniques">
        {[...marks].map((mark) => (
          <span key={mark}>
            <b>{techniqueSymbols[mark as keyof typeof techniqueSymbols] || '↗'}</b>{' '}
            {techniqueNames[mark as keyof typeof techniqueNames] || 'Bend'}
          </span>
        ))}
      </div>
    </div>
  );
});

export default function Tab(props: Props) {
  const { clips, bpm, position, stacked, seek, loop, parts } = props;
  const [picked, pick] = useState<Passage>();
  const inside = (c: Passage) => position >= c.start - 0.001 && position < c.start + c.duration - 1e-7;
  const clip =
    (picked && clips.includes(picked) && inside(picked)
      ? picked
      : clips.find((c) => c.start + c.duration > position + 1e-7)) ?? clips[clips.length - 1];
  const voices = useMemo(
    () =>
      clip.tab
        ? [{ id: '', label: 'Guitar', tab: clip.tab, tracks: undefined }]
        : Object.entries(parts)
            .filter(([id]) => clip.tabs?.[id])
            .map(([id, info]) => ({ id, ...info, ...clip.tabs![id] })),
    [clip, parts]
  );
  const focus =
    voices.find((p) => p.id === props.voice) ?? voices.find((p) => p.id === clip.focus) ?? voices[0];
  const visible = stacked ? voices : [focus];
  const dense = visible.some((p) => p.tab[0].length === 16);
  const mapped = focus.tracks?.[props.set];
  const index = props.trackIds.findIndex((id) => id === mapped);
  const shift = props.pitch - (clip.tabPitch || 0);
  const tick = inside(clip)
    ? Math.max(0, Math.min(clip.bars * 16 - 1, Math.floor(beatAt(clip, position, bpm) * 4 + 1e-6)))
    : -1;
  const current = Math.max(0, Math.floor(tick / 16));
  const first = Math.floor(current / 2) * 2;
  const bars = first + 1 < clip.bars ? [first, first + 1] : [first];
  const pattern = focus.tab.length;
  const bar = focus.tab[current % pattern];
  const cursor = (n: number, slots: number) =>
    tick < 0 || current !== n ? -1 : Math.floor(((tick % 16) * slots) / 16);
  const held =
    bar
      .slice(0, cursor(current, bar.length) + 1)
      .reverse()
      .find((n) => n !== null) ?? null;
  const message = tick < 0 ? (position < clip.start ? 'Next · ' : 'End · ') + clip.title : '';
  function range(label: string, begin: number, count: number) {
    const a = time(clip, begin * 4, bpm),
      b = Math.min(clip.start + clip.duration, time(clip, (begin + count) * 4, bpm));
    return (
      <button key={label} aria-pressed={props.start === a && props.end === b} onClick={() => loop(a, b)}>
        {label}
      </button>
    );
  }
  function exportScore() {
    const title = `${props.title} - ${clip.title}`;
    props.save(
      `${title} - ${visible.map((p) => p.label).join(' + ')}`,
      scoreXML(title, bpm * props.rate, clip.bars, visible, shift)
    );
  }
  return (
    <section className="lesson" aria-label="Guitar tab">
      <div className="line">
        <h2>Guitar tab</h2>
        <Choice inline label="Tab passage" placeholder="Jump to tab…"
          options={clips.map((c) => c.title)} selected={tick < 0 ? -1 : clips.indexOf(clip)}
          onSelect={(i) => {
            pick(clips[i]);
            seek(clips[i].start, true);
          }} />
        <small>
          {current + 1} / {clip.bars}
        </small>
        <div className="segments push">
          <small>Loop</small>
          {range(`All ${clip.bars} bars`, 0, clip.bars)}
          {pattern < clip.bars && range('Riff', current - (current % pattern), pattern)}
          {bars.map((b) => range(`Bar ${b + 1}`, b, 1))}
        </div>
      </div>
      <div className="line voiceLine">
        {voices.length > 1 && (
          <>
            <div className="segments">
              {voices.map((p) => (
                <button key={p.id} aria-pressed={p.id === focus.id} onClick={() => props.focus(p.id)}>
                  {p.label}
                </button>
              ))}
            </div>
            <button aria-pressed={stacked} onClick={props.stack}>
              {stacked ? 'One part' : 'Show all'}
            </button>
          </>
        )}
        {index >= 0 && (
          <button aria-pressed={mapped === props.soloId} onClick={() => props.solo(index)}>
            {mapped === props.soloId ? 'End solo' : 'Solo part'}
          </button>
        )}
        <button className="push" onClick={exportScore}>
          MusicXML ↓
        </button>
      </div>
      <div className="lessonGrid">
        <div className="notation">
          {visible.map((p) => (
            <div key={p.id}>
              {visible.length > 1 && (
                <button className="voice" aria-pressed={focus.id === p.id} onClick={() => props.focus(p.id)}>
                  {p.label}
                </button>
              )}
              <div className={dense ? 'staff dense' : 'staff'}>
                {bars.map((n) => (
                  <div key={n} data-active={current === n}>
                    <Bar
                      number={n}
                      clip={clip}
                      part={p}
                      shift={shift}
                      current={cursor(n, p.tab[0].length)}
                      bpm={bpm}
                      seek={seek}
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <Neck score={focus} shift={shift} held={held} message={message} />
      </div>
    </section>
  );
}
