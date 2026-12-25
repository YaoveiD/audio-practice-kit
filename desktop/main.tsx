import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { create } from 'zustand';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import Choice from './Choice';
import Tab, { type Passage } from './Tab';
import './style.css';

type Track = { id: string; label: string; role: string; muted: boolean; detail?: string; peaks: number[] };
type Bank = { label: string; hint?: string; source?: string; url?: string; tracks: Track[] };
type Audio = {
  title: string;
  duration: number;
  hint?: string;
  methods?: Record<string, string>;
  preferred?: string;
  peaks?: number[];
};
type Song = Audio & {
  artist: string;
  bpm: number;
  cover?: string;
  pitch?: number;
  keyNames?: Record<number, string>;
  notes?: string;
  source?: string;
  url?: string;
  artSource?: string;
  sets: Record<string, Bank>;
  sections: { start: number; label: string }[];
  clips: Record<string, Audio & Partial<Passage>>;
  tabParts: Record<string, { label: string; tracks?: Record<string, string> }>;
};
type Fader = { mute: boolean; solo: boolean; db: number };
type Mode = 'back' | 'cut' | 'mix';
type Source = { song: string; part: string; set: string };
type Settings = Source & {
  rate: number;
  pitches: Record<string, number>;
  volume: number;
  muted: boolean;
  click: boolean;
  clickVolume: number;
  beat: number;
  countIn: number;
  bpm: number;
  repeat: boolean;
  shuffle: boolean;
  a: number | null;
  b: number | null;
  mode: Mode;
  amount: number;
  method: string;
  faders: Record<string, Record<string, Fader>>;
  banks: Record<string, string>;
  tab: boolean;
  voices: Record<string, string>;
  stacked: boolean;
  device: string;
  seconds: number;
};
type Take = { path: string; title: string };
type Library = { songs: Record<string, Song>; path: string; settings: Partial<Settings> | null; takes: Take[] };
type Status = {
  position: number;
  playing: boolean;
  recording: boolean;
  seconds: number;
  peak: number;
  error: string | null;
};
type Studio = {
  songs: Library['songs'];
  path: string;
  prefs: Settings;
  loaded: boolean;
  busy: string;
  playing: boolean;
  recording: boolean;
  takes: Take[];
  modal: 'help' | 'record' | null;
  library: boolean;
  notice: string;
};
const defaults: Settings = {
  song: '',
  part: 'full',
  set: '',
  rate: 1,
  pitches: {},
  volume: 0.85,
  muted: false,
  click: false,
  clickVolume: 0.52,
  beat: 0,
  countIn: 0,
  bpm: 120,
  repeat: false,
  shuffle: false,
  a: null,
  b: null,
  mode: 'back',
  amount: 1,
  method: '',
  faders: {},
  banks: {},
  tab: false,
  voices: {},
  stacked: false,
  device: '',
  seconds: 0,
};
const useStudio = create<Studio>(() => ({
  songs: {},
  path: '',
  prefs: defaults,
  loaded: false,
  busy: '',
  playing: false,
  recording: false,
  takes: [],
  modal: null,
  library: false,
  notice: '',
}));
const state = useStudio.getState,
  patch = useStudio.setState;
const useClock = create(() => ({ position: 0, seconds: 0, peak: 0 }));
const position = () => useClock.getState().position;
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const precise = (t: number) => clock(t) + '.' + (Math.floor(t * 10) % 10);
const percent = (n: number) => `${Math.round(n * 100)}%`;
const signed = (n: number) => (n > 0 ? '+' : '') + n;
const filename = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-');
const guitar = (track: Track) => ['guitar', 'rhythm', 'lead'].includes(track.role);
const defaultFader = (track: Track) => ({ mute: !!track.muted, solo: false, db: 0 });
const hasTab = (c: Partial<Passage>): c is Passage => !!(c.tab || c.tabs);
function session() {
  const { songs, prefs: p } = state();
  const fixedGrid = !/\.(json|practice)$/i.test(state().path);
  const song = fixedGrid ? { ...songs[p.song], bpm: p.bpm } : songs[p.song],
    full = p.part === 'full';
  const audio = full ? song : song.clips[p.part];
  const bank = p.set ? song.sets[p.set] : undefined;
  const tracks = bank?.tracks ?? [];
  const key = `${p.song}:${p.set}`;
  const faders = tracks.map((track) => p.faders[key]?.[track.id] ?? defaultFader(track));
  const solo = faders.some((f) => f.solo);
  const methods = Object.keys(audio.methods ?? {});
  const method = methods.includes(p.method) ? p.method : audio.preferred || methods[0];
  const gains = bank
    ? faders.map((f) => ((solo ? !f.solo : f.mute) || f.db <= -60 ? 0 : 10 ** (f.db / 20)))
    : [
        methods.length && p.mode === 'cut' ? 0 : 1,
        ...methods.map((id) => (id !== method || p.mode === 'mix' ? 0 : p.mode === 'cut' ? 1 : -p.amount)),
      ];
  const pitch = p.pitches[p.song] ?? song.pitch ?? 0;
  const passages: Partial<Passage>[] = full
    ? Object.values(song.clips ?? {})
    : [{ ...song.clips[p.part], start: 0 }];
  const clips = passages.filter(hasTab).sort((a, b) => a.start - b.start);
  const duration = audio.duration;
  const range = p.a != null && p.b != null;
  const start = range ? p.a! : 0,
    end = range ? p.b! : duration;
  return {
    p,
    song,
    audio,
    full,
    bank,
    tracks,
    key,
    faders,
    gains,
    methods,
    method,
    pitch,
    clips,
    duration,
    fixedGrid,
    range,
    start,
    end,
  };
}
type Session = ReturnType<typeof session>;
let noticeTimer: number;
function notify(message: unknown, ms = 5000) {
  clearTimeout(noticeTimer);
  patch({ notice: String(message) });
  noticeTimer = window.setTimeout(() => patch({ notice: '' }), ms);
}
let rememberTimer: number;
let saving = Promise.resolve();
function remember() {
  clearTimeout(rememberTimer);
  const settings = state().prefs;
  saving = saving.then(() => invoke<void>('remember', { settings })).catch((e) => notify(e));
  return saving;
}
function settings(change: Partial<Settings>) {
  patch({ prefs: { ...state().prefs, ...change } });
  clearTimeout(rememberTimer);
  rememberTimer = window.setTimeout(remember, 250);
}

// Order control snapshots, and ignore status replies that predate a command.
let revision = 0,
  pending = 0;
let controls = Promise.resolve();
function control(playing = state().playing, seek: number | null = null) {
  const { p, pitch, gains, start, end, fixedGrid, song } = session();
  const { rate, volume, muted, click, clickVolume, beat } = p;
  const config = {
    playing,
    seek,
    rate,
    pitch,
    gains,
    volume,
    muted,
    click,
    clickVolume,
    beat,
    countIn: p.countIn,
    bpm: song.bpm,
    fixedGrid,
    start: p.repeat ? start : 0,
    end: p.repeat ? end : 0,
  };
  if (seek !== null) useClock.setState({ position: seek });
  patch({ playing });
  revision++;
  pending++;
  const sent = controls.then(() => invoke<void>('control', { config })).finally(() => pending--);
  controls = sent.catch((error) => {
    patch({ playing: false });
    notify(error);
  });
  return sent;
}
function change(values: Partial<Settings>, seek: number | null = null) {
  if (!state().loaded || state().busy) return;
  if (Object.keys(values).length) settings(values);
  void control(state().playing, seek);
}
async function task(label: string, fn: () => Promise<void>) {
  if (state().busy) return;
  revision++;
  patch({ busy: label, notice: '' });
  try {
    await controls;
    await fn();
  } catch (error) {
    notify(error, 8000);
  } finally {
    patch({ busy: '' });
  }
}
const firstSet = (song: Song) => Object.keys(song.sets ?? {})[0] || '';
function preferredSet(id: string) {
  const { songs, prefs } = state();
  const saved = prefs.banks[id];
  return songs[id].sets?.[saved] ? saved : firstSet(songs[id]);
}
async function load(source: Source, play: boolean, preserve = false, restore = false) {
  const { set, song, part } = source;
  const { prefs, loaded } = state();
  const at = preserve ? position() : null;
  if (loaded && state().playing) await control(false);
  patch({ loaded: false, playing: false, busy: 'Loading audio…' });
  const banks = set ? { ...prefs.banks, [song]: set } : prefs.banks;
  settings({
    ...source,
    banks,
    ...(preserve || restore ? {} : { a: null, b: null, repeat: part !== 'full' }),
  });
  useClock.setState({ position: at ?? 0 });
  await invoke('load', { song, part, set });
  const view = session();
  const start = restore && view.range && prefs.repeat ? view.start : at;
  await control(play, start);
  patch({ loaded: true });
}
let history: string[] = [],
  upcoming: string[] = [];
function openLibrary(choose: boolean) {
  if (state().recording) return;
  return task('Opening library…', async () => {
    if (state().path) await remember();
    const data = await invoke<Library | null>('library', { choose });
    if (!data) return;
    const { songs, path } = data;
    const ids = Object.keys(songs);
    if (!ids.length) throw Error('No songs in this library.');
    const prefs = { ...defaults, ...data.settings };
    const song = ids.includes(prefs.song) ? prefs.song : ids[0];
    const item = songs[song];
    const clip = item.clips?.[prefs.part];
    const part = clip && !clip.tabBeats && song === prefs.song ? prefs.part : 'full';
    const set =
      part !== 'full'
        ? ''
        : song === prefs.song && (!prefs.set || item.sets?.[prefs.set])
          ? prefs.set
          : firstSet(item);
    const duration = part === 'full' ? item.duration : clip.duration;
    if (song !== prefs.song || part !== prefs.part || (prefs.b ?? prefs.a ?? 0) > duration) {
      prefs.a = prefs.b = null;
      prefs.repeat = false;
    }
    history = [];
    upcoming = [];
    patch({
      songs,
      path,
      prefs: { ...prefs, song, part, set },
      library: ids.length > 1 && innerWidth >= 1120,
      playing: false,
      loaded: false,
      takes: data.takes ?? [],
    });
    await load({ song, part, set }, false, false, true);
  });
}
function selectSource(song: string, set: string, part: string, playing: boolean) {
  const { prefs, recording } = state();
  if (recording) return;
  const keep = song === prefs.song && part === 'full' && prefs.part === 'full' && set !== prefs.set;
  void task('Loading audio…', () => load({ song, part, set }, playing, keep));
}
function chooseSong(id: string, fromQueue = false) {
  const { prefs, songs, recording, busy } = state();
  if (recording || busy) return;
  if (innerWidth < 1120) patch({ library: false });
  if (!fromQueue) {
    if (id === prefs.song && prefs.part === 'full' && state().loaded) return toggle();
    history.push(prefs.song);
    upcoming = [];
  }
  const compare =
    !prefs.set && prefs.part === 'full' && Object.keys(songs[prefs.song].methods ?? {}).length > 1;
  const set = compare && Object.keys(songs[id].methods ?? {}).length > 1 ? '' : preferredSet(id);
  selectSource(id, set, 'full', true);
}
function advance(direction: number, auto = false) {
  const { prefs: p, songs, recording, busy } = state();
  if (recording || busy) return;
  const ids = Object.keys(songs),
    i = ids.indexOf(p.song) + direction;
  if (auto && (p.part !== 'full' || ids.length === 1 || (!p.shuffle && i === ids.length))) return;
  let next = ids[(i + ids.length) % ids.length];
  if (p.shuffle && direction < 0) next = history.pop() ?? next;
  if (p.shuffle && direction > 0) {
    if (!upcoming.length) {
      upcoming = ids.filter((id) => id !== p.song);
      for (let n = upcoming.length - 1; n > 0; n--) {
        const j = Math.floor(Math.random() * (n + 1));
        [upcoming[n], upcoming[j]] = [upcoming[j], upcoming[n]];
      }
    }
    next = upcoming.pop() ?? p.song;
    history.push(p.song);
  }
  chooseSong(next, true);
}
function restartPosition() {
  const { p, start, end, duration } = session();
  const t = position();
  return p.repeat && (t < start || t >= end) ? start : t >= duration - 0.001 ? 0 : null;
}
function toggle() {
  const { loaded, busy, recording, playing } = state();
  if (!loaded || busy) return;
  if (recording) return finish();
  void control(!playing, playing ? null : restartPosition());
}
const cleared = { a: null, b: null, repeat: false };
function seek(time: number, jump = false) {
  const { range, start, end, duration, p } = session();
  const t = clamp(time, 0, duration);
  change((jump && p.a !== null) || (range && (t < start || t >= end)) ? cleared : {}, t);
}
function loop(a: number, b: number) {
  const { p } = session();
  if (p.repeat && p.a === a && p.b === b) change(cleared);
  else if (b - a < 0.25) notify('Choose an end at least 0.25 seconds after the start.');
  else change({ a, b, repeat: true }, a);
}
function mark(action: 'a' | 'b' | 'cycle') {
  const { p, range } = session();
  if (action === 'cycle' && range) return change(cleared);
  if (p.a === null || action === 'a') change({ a: position(), b: null, repeat: false });
  else loop(p.a, position());
}
function repeat() {
  const { p, start, end, range } = session();
  change(
    { repeat: !p.repeat },
    !p.repeat && range && (position() < start || position() >= end) ? start : null
  );
}
function speed(n: number) {
  change({ rate: clamp(Math.round(n), 25, 150) / 100 });
}
function transpose(n: number) {
  const p = state().prefs;
  change({ pitches: { ...p.pitches, [p.song]: clamp(n, -12, 12) } });
}
function mix(update: (f: Fader, track: Track, i: number) => Fader) {
  const { p, key, tracks, faders } = session();
  const next = Object.fromEntries(tracks.map((track, i) => [track.id, update(faders[i], track, i)]));
  change({ faders: { ...p.faders, [key]: next } });
}
function solo(index: number, add = false) {
  mix((f, _, i) => ({ ...f, solo: i === index ? !f.solo : add && f.solo }));
}
type Preset = Mode | 'rhythm' | 'reset';
function muted(track: Track, preset: Preset) {
  return preset === 'back'
    ? guitar(track)
    : preset === 'cut'
      ? !guitar(track)
      : preset === 'rhythm' && track.role === 'rhythm';
}
function preset(value: Preset) {
  const { bank, methods } = session();
  if (bank)
    mix((f, t) => (value === 'reset' ? defaultFader(t) : { ...f, solo: false, mute: muted(t, value) }));
  else if (methods.length && value !== 'reset' && value !== 'rhythm') change({ mode: value });
}
function exportWav() {
  const { p, song, bank, audio, range, start, end, pitch, method, gains } = session();
  if (!gains.some(Boolean) || state().recording) return;
  const title =
    bank?.label ||
    (method && p.mode !== 'mix'
      ? `${audio.methods![method]} - ${p.mode === 'back' ? `Backing ${percent(p.amount)}` : 'Removed part'}`
      : 'Original');
  const section = range
    ? `Loop ${start.toFixed(2)}-${end.toFixed(2)}`
    : p.part === 'full'
      ? 'Full song'
      : audio.title;
  const name = filename(
    `${song.title} - ${section} - ${title} - ${percent(p.rate)} - ${signed(pitch)}st.wav`
  );
  void task('Exporting WAV…', async () => {
    if (await invoke<boolean>('export_wav', { name, start, end })) notify('WAV saved.');
  });
}
function saveScore(title: string, xml: string) {
  void task('Saving score…', async () => {
    if (await invoke<boolean>('save_score', { name: filename(title) + '.musicxml', xml }))
      notify('MusicXML saved.');
  });
}
function recorder() {
  if (state().recording) return finish();
  if (state().playing) void control(false);
  patch({ modal: 'record', notice: '' });
}
function record(device: string, seconds: number) {
  void task('Starting recording…', async () => {
    settings({ device, seconds });
    await invoke('record', { device, seconds, title: session().song.title });
    useClock.setState({ seconds: 0, peak: 0 });
    await control(true, restartPosition());
    patch({ recording: true, modal: null });
  });
}
function finish() {
  void task('Saving take…', async () => {
    const { takes } = state();
    try {
      if (state().playing) {
        void control(false);
        await controls;
      }
      const take = await invoke<Take>('finish');
      patch({ takes: [take, ...takes], modal: 'record' });
    } finally {
      patch({ recording: false, playing: false });
    }
  });
}
let polling = false;
async function poll() {
  const { loaded, busy, playing, recording } = state();
  if (polling || pending || busy || !loaded || (!playing && !recording)) return;
  polling = true;
  const version = revision;
  try {
    const s = await invoke<Status>('status');
    if (version !== revision) return;
    useClock.setState({ position: s.position, seconds: s.seconds, peak: s.peak });
    if (s.playing !== playing) patch({ playing: s.playing });
    if (recording && (!s.playing || !s.recording || s.error)) finish();
    else if (playing && !s.playing && !s.error) advance(1, true);
    if (s.error) notify(s.error);
  } catch (error) {
    notify(error);
  } finally {
    polling = false;
  }
}

const paths = {
  library: 'M3 5h18M3 11h11M3 17h9M17 14l5 3.5-5 3.5z',
  folder: 'M3 19V5h7l2 2h9v12zM3 10h18',
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
  keyboard: 'M2 5h20v14H2zM6 9h.2M10 9h.2M14 9h.2M18 9h.2M6 12h.2M10 12h.2M14 12h.2M18 12h.2M8 15h8',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  close: 'M6 6l12 12M6 18 18 6',
  metro: 'M3 21 9 3h6l6 18ZM11 17 20 5M8 17h8',
  settings:
    'M3 7h9m5 0h4M3 17h4m5 0h9M17 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M12 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  reset: 'M4 4v6h6M4 10a8.2 8.2 0 1 1 .8 6',
  repeat: 'M4 11V9a3 3 0 0 1 3-3h13m-3-3 3 3-3 3m3 4v2a3 3 0 0 1-3 3H4m3 3-3-3 3-3',
  shuffle:
    'M3 6h3c5 0 6 12 12 12h3m-3-3 3 3-3 3M3 18h3c2 0 3.3-1.8 4.2-3.4M14 9c1.1-2 2.1-3 4-3h3m-3-3 3 3-3 3',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 9a4.7 4.7 0 0 1 0 6M19 6a8.7 8.7 0 0 1 0 12',
  muted: 'M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5',
  play: 'M7 4v16l13-8z',
  pause: 'M6 4h4v16H6zm8 0h4v16h-4z',
  prev: 'M5 5h2v14H5zm2 7 12-7v14z',
  next: 'M17 5h2v14h-2zM5 5l12 7-12 7z',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-9v.5',
};
function Icon({ name }: { name: keyof typeof paths }) {
  const solid = ['play', 'pause', 'prev', 'next'].includes(name);
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={solid ? 0.5 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={solid ? 'currentColor' : 'none'}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
function Logo() {
  return (
    <svg className="logo" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="20" fill="var(--red)" />
      <path
        stroke="white"
        strokeWidth="2.8"
        strokeLinecap="round"
        d="M9 17v6m5-11v16m6-20v24m6-19v14m5-10v6"
      />
    </svg>
  );
}
function Cover({ song }: { song: Song }) {
  return song.cover ? <img className="art" src={song.cover} alt="" /> : <span className="art disc" />;
}
function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  reset,
  text,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  reset?: () => void;
  text?: string;
}) {
  return (
    <input
      type="range"
      aria-label={label}
      aria-valuetext={text}
      title={reset ? `${label} · Double-click to reset` : label}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      onDoubleClick={reset}
      style={{ backgroundSize: `${((value - min) / (max - min)) * 100}% 3px, 100% 3px` }}
      onChange={(e) => onChange(+e.target.value)}
    />
  );
}
function LibraryPanel() {
  const { songs, prefs, path, recording, playing } = useStudio();
  const [query, search] = useState('');
  const normalize = (s: string) => s.toLowerCase().replace(/[’'‘]/g, '').trim();
  const rows = Object.entries(songs).filter(([, s]) =>
    normalize(`${s.title} ${s.artist}`).includes(normalize(query))
  );
  useLayoutEffect(() => {
    document.querySelector('nav [aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [prefs.song]);
  function select(id: string) {
    search('');
    document.querySelector<HTMLInputElement>('#search')?.blur();
    chooseSong(id);
  }
  return (
    <>
      <div className="scrim" onClick={() => patch({ library: false })} />
      <aside>
        <div className="line">
          <h2>Library</h2>
          <button className="push bare" aria-label="Close library" onClick={() => patch({ library: false })}>
            <Icon name="close" />
          </button>
        </div>
        <div className="search">
          <Icon name="search" />
          <input
            id="search"
            type="search"
            placeholder="Songs or artists"
            aria-label="Search songs or artists"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && rows.length && !recording) select(rows[0][0]);
              if (e.key === 'Escape') {
                search('');
                e.currentTarget.blur();
              }
            }}
          />
          <kbd>/</kbd>
        </div>
        <small>
          {rows.length} {rows.length === 1 ? 'song' : 'songs'} ·{' '}
          {clock(rows.reduce((n, [, s]) => n + s.duration, 0))}
        </small>
        <nav>
          {rows.map(([id, song]) => (
            <button key={id} disabled={recording} aria-current={id === prefs.song} onClick={() => select(id)}>
              <Cover song={song} />
              <span className="title">
                <strong>{song.title}</strong>
                <small>{song.artist}</small>
              </span>
              {id === prefs.song && playing ? (
                <span className="equalizer">
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <time>{clock(Math.round(song.duration))}</time>
              )}
            </button>
          ))}
          {!rows.length && <p>No matching songs.</p>}
        </nav>
        <div className="path" title={path}>
          {path.split('/').at(-1)}
        </div>
      </aside>
    </>
  );
}
function Heading({ view }: { view: Session }) {
  const { p, song, full, duration, range, start, end } = view;
  const recording = useStudio((s) => s.recording);
  const sets = Object.entries(song.sets ?? {});
  const clips = Object.entries(song.clips ?? {}).filter(([, c]) => !c.tabBeats);
  const count = Object.keys(song.methods ?? {}).length;
  const original = !sets.length ? 'Full song' : count > 1 ? 'Compare tools' : count ? 'Guitar mix' : 'Original mix';
  const sources = [
    ...sets.map(([set, bank]) => ({ set, part: 'full', label: bank.label })),
    { set: '', part: 'full', label: original },
    ...clips.map(([part, clip]) => ({ set: '', part, label: clip.title })),
  ];
  return (
    <section className="heading line">
      <Cover song={song} />
      <div className="title">
        <h1 title={song.title}>{song.title}</h1>
        <span>{song.artist || 'Local audio'}</span>
      </div>
      <div className="summary push">
        {range
          ? `${p.repeat ? 'Loop' : 'Range'} · ${precise(start)} – ${precise(end)} · ${clock(Math.round((end - start) / p.rate))} at speed`
          : p.a !== null
            ? `A · ${precise(p.a)} · Set B to loop`
            : `${clock(Math.round(duration))} · ${song.bpm} BPM · ${full ? 'Full song' : 'Excerpt'}`}
      </div>
      {sets.length + clips.length > 0 && (
        <Choice inline label="Track set or passage" disabled={recording}
          options={sources.map((source) => source.label)}
          headings={{ 0: 'Full song', [sets.length + 1]: 'Passages' }}
          selected={sources.findIndex(({ set, part }) => set === p.set && part === p.part)}
          onSelect={(i) => selectSource(p.song, sources[i].set, sources[i].part, state().playing)} />
      )}
    </section>
  );
}
function Practice({ view }: { view: Session }) {
  const { p, song, pitch, clips, range } = view;
  const [popup, show] = useState('');
  useEffect(() => {
    if (!popup) return;
    function close(e: Event) {
      if (!(e.target as Element).closest('.popupHost')) show('');
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        show('');
      }
    }
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [popup]);
  return (
    <section className="practice line" aria-label="Practice settings">
      <div className="speed line">
        Speed
        <Slider
          label="Speed"
          min={25}
          max={150}
          value={Math.round(p.rate * 100)}
          text={percent(p.rate)}
          onChange={speed}
          reset={() => speed(100)}
        />
        <div className="popupHost">
          <button
            className="bare speedValue"
            aria-expanded={popup === 'speed'}
            title="Speed presets"
            onClick={() => show(popup === 'speed' ? '' : 'speed')}
          >
            {percent(p.rate)}
          </button>
          {popup === 'speed' && (
            <div className="popup presets">
              {[25, 50, 75, 85, 90, 100, 110, 125, 150].map((n) => (
                <button
                  key={n}
                  aria-pressed={p.rate === n / 100}
                  onClick={() => {
                    speed(n);
                    show('');
                  }}
                >
                  {n}%
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {!!clips.length && (
        <button aria-pressed={p.tab} onClick={() => settings({ tab: !p.tab })}>
          Show tab
          <i className="switch" />
        </button>
      )}
      <div className="line key">
        <span>Key</span>
        <div className="group">
          <button aria-label="Down one semitone" disabled={pitch <= -12} onClick={() => transpose(pitch - 1)}>
            −
          </button>
          <button title={`${signed(pitch)} semitones · Reset to original`} onClick={() => transpose(0)}>
            {song.keyNames?.[pitch] ?? (pitch ? `${signed(pitch)} st` : 'Original')}
          </button>
          <button aria-label="Up one semitone" disabled={pitch >= 12} onClick={() => transpose(pitch + 1)}>
            +
          </button>
        </div>
      </div>
      <div className="popupHost">
        <div className="group metronome">
          <button
            aria-label="Metronome"
            title="Metronome (M)"
            aria-pressed={p.click}
            onClick={() => change({ click: !p.click })}
          >
            <Icon name="metro" />
            {Number((song.bpm * p.rate).toFixed(1))} BPM
            <i className="switch" />
          </button>
          <button
            aria-label="Metronome settings"
            title="Metronome settings"
            aria-expanded={popup === 'click'}
            onClick={() => show(popup === 'click' ? '' : 'click')}
          >
            <Icon name="settings" />
          </button>
        </div>
        {popup === 'click' && (
          <div className="popup clicks">
            {view.fixedGrid && (
              <label className="line">Source BPM
                <Slider label="Source BPM" min={20} max={360} value={p.bpm} onChange={(bpm) => change({ bpm })} />
                <output>{p.bpm}</output>
              </label>
            )}
            <div className="line">
              Count-in
              <div className="segments push">
                {[0, 1, 2].map((n) => (
                  <button key={n} aria-pressed={p.countIn === n} onClick={() => settings({ countIn: n })}>
                    {['Off', '1 bar', '2 bars'][n]}
                  </button>
                ))}
              </div>
            </div>
            <div className="line">
              Click volume
              <Slider
                label="Click volume"
                value={p.clickVolume * 100}
                onChange={(n) => change({ clickVolume: n / 100 })}
              />
              <output>{percent(p.clickVolume)}</output>
            </div>
            <div className="line">
              Beats
              <div className="segments push">
                {[0, 1, 2, 3, 4].map((n) => (
                  <button key={n} aria-pressed={p.beat === n} onClick={() => change({ beat: n })}>
                    {n || 'All'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      <button
        className="ab"
        aria-pressed={p.a !== null}
        title={range ? 'Clear range (Esc)' : p.a === null ? 'Set loop start ([)' : 'Set loop end (])'}
        onClick={() => mark('cycle')}
      >
        {!range && p.a !== null ? 'A…' : 'A–B'}
      </button>
    </section>
  );
}
function Sections({ song }: { song: Song }) {
  const active = useClock((s) =>
    (song.sections ?? []).reduce((n, v, i) => (s.position >= v.start ? i : n), -1)
  );
  return song.sections?.length ? (
    <div className="sections" aria-label="Jump to section">
      {song.sections.map((s, i) => (
        <button
          key={i}
          title={clock(s.start)}
          aria-current={active === i}
          onClick={() => seek(s.start, true)}
        >
          {s.label}
        </button>
      ))}
    </div>
  ) : null;
}
function Lesson({ view }: { view: Session }) {
  const { p, song, clips, pitch, tracks, faders } = view;
  const t = useClock((s) => s.position);
  const soloed = tracks.filter((_, i) => faders[i].solo);
  return (
    <Tab
      title={song.title}
      bpm={song.bpm}
      rate={p.rate}
      pitch={pitch}
      clips={clips}
      set={p.set}
      parts={song.tabParts}
      trackIds={tracks.map((t) => t.id)}
      soloId={soloed.length === 1 ? soloed[0].id : undefined}
      voice={p.voices[p.song]}
      stacked={p.stacked}
      position={t}
      start={p.repeat ? p.a : null}
      end={p.repeat ? p.b : null}
      focus={(id) => settings({ voices: { ...p.voices, [p.song]: id } })}
      stack={() => settings({ stacked: !p.stacked })}
      solo={(index) =>
        mix((f, t, i) => ({ ...f, solo: i === index && !(soloed.length === 1 && soloed[0] === t) }))
      }
      seek={seek}
      loop={loop}
      save={saveScore}
    />
  );
}

const Wave = React.memo(function Wave({ peaks }: { peaks: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const observer = new ResizeObserver(() => {
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        ratio = window.devicePixelRatio;
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      const ctx = canvas.getContext('2d')!;
      ctx.scale(ratio, ratio);
      ctx.fillStyle = getComputedStyle(canvas).color;
      const n = Math.min(peaks.length, Math.floor(w / 2));
      for (let i = 0; i < n; i++) {
        let value = 0;
        for (let j = Math.floor((i * peaks.length) / n); j < ((i + 1) * peaks.length) / n; j++)
          value = Math.max(value, peaks[j]);
        const height = (value * h * 0.8) / 255;
        ctx.fillRect((i * w) / n, (h - height) / 2, w / n - 0.65, height);
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [peaks]);
  return <canvas ref={ref} aria-hidden="true" />;
});
function Playhead({ duration }: { duration: number }) {
  const t = useClock((s) => s.position);
  return <div className="playhead" style={{ left: `${(t * 100) / duration}%` }} />;
}
function Region({ a, b, duration }: { a: number | null; b: number | null; duration: number }) {
  return a === null ? null : (
    <div
      className="region"
      style={{ left: `${(a * 100) / duration}%`, width: `${(((b ?? a) - a) * 100) / duration}%` }}
    />
  );
}
function Timeline({ view }: { view: Session }) {
  const { p, duration } = view;
  const [hover, point] = useState<number | null>(null);
  const [drag, grab] = useState<{ t: number; x: number } | null>(null);
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return clamp((e.clientX - rect.left) / rect.width, 0, 1) * duration;
  };
  function clear() {
    grab(null);
    point(null);
  }
  const [a, b] = drag && hover !== null ? [Math.min(drag.t, hover), Math.max(drag.t, hover)] : [p.a, p.b];
  return (
    <div
      className="timeline"
      aria-label="Click to seek or drag to loop"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        grab({ t: at(e), x: e.clientX });
        point(at(e));
      }}
      onPointerMove={(e) => point(at(e))}
      onPointerCancel={clear}
      onPointerLeave={() => {
        if (!drag) clear();
      }}
      onPointerUp={(e) => {
        if (!drag) return;
        const t = at(e);
        if (Math.abs(e.clientX - drag.x) >= 4 && Math.abs(t - drag.t) >= 0.25)
          loop(Math.min(drag.t, t), Math.max(drag.t, t));
        else seek(t);
        clear();
      }}
    >
      <Region a={a} b={b} duration={duration} />
      <Playhead duration={duration} />
      {hover !== null && (
        <div className="cursor" style={{ left: `${(hover * 100) / duration}%` }}>
          <span>{precise(hover)}</span>
        </div>
      )}
    </div>
  );
}
function Ruler({ duration }: { duration: number }) {
  return (
    <div className="ruler">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} style={{ left: i * 12.5 + '%' }}>
          {clock(Math.round((i * duration) / 8))}
        </span>
      ))}
    </div>
  );
}
function BackingMute() {
  const muted = useStudio((s) => s.prefs.muted);
  const label = muted ? 'Unmute backing' : 'Mute backing';
  return (
    <button
      className="mute"
      title={label}
      aria-label={label}
      aria-pressed={muted}
      onClick={() => change({ muted: !muted })}
    >
      M
    </button>
  );
}
function Mixer({ view }: { view: Session }) {
  const { tracks, p, faders, duration, gains } = view;
  return (
    <section className="mixer" aria-label="Track mixer">
      <div className="lane legend">
        <div className="identity">
          Track
          <div className="buttons">
            <BackingMute />
            <span>S</span>
          </div>
        </div>
        <Ruler duration={duration} />
        <div className="level">Level / dB</div>
      </div>
      {tracks.map((track, i) => {
        const f = faders[i];
        const level = f.db <= -60 ? '−∞' : (f.db > 0 ? '+' : '') + f.db.toFixed(1);
        const update = (values: Partial<Fader>) =>
          mix((item, _, n) => (n === i ? { ...item, ...values } : item));
        return (
          <div
            key={track.id}
            className="lane channel"
            data-role={track.role}
            data-silent={!gains[i] || p.muted}
          >
            <div className="identity">
              <i />
              <strong title={track.detail || track.label}>{track.label}</strong>
              <div className="buttons">
                <button
                  className="mute"
                  aria-label={`Mute ${track.label}`}
                  title={`Mute ${track.label}`}
                  aria-pressed={f.mute}
                  onClick={() => update({ mute: f.solo || !f.mute, solo: false })}
                >
                  M
                </button>
                <button
                  className="solo"
                  aria-label={`Solo ${track.label}`}
                  title={`Solo ${track.label} · Shift-click to add`}
                  aria-pressed={f.solo}
                  onClick={(e) => solo(i, e.shiftKey)}
                >
                  S
                </button>
              </div>
            </div>
            <div className="wave">
              <Wave peaks={track.peaks} />
            </div>
            <div className="level">
              <Slider
                label={`${track.label} level`}
                value={f.db}
                min={-60}
                max={6}
                step={0.5}
                text={level + ' dB'}
                reset={() => update({ db: 0 })}
                onChange={(db) => update({ db })}
              />
              <output>{level}</output>
            </div>
          </div>
        );
      })}
      <Timeline view={view} />
    </section>
  );
}
function MixTools({ view }: { view: Session }) {
  const { bank, tracks, faders, p, song, methods, full } = view;
  const recording = useStudio((s) => s.recording);
  const presets: [Preset, string][] = [
    ['back', 'No guitars'],
    ['rhythm', 'Rhythm off'],
    ['cut', 'Guitars only'],
    ['mix', 'Full mix'],
  ];
  const rhythm = tracks.some((t) => t.role === 'rhythm') && tracks.some((t) => t.role === 'lead');
  return (
    <div className="mixTools line">
      {bank ? (
        <>
          <h2>
            Tracks <small>{tracks.length}</small>
          </h2>
          {tracks.some(guitar) && (
            <div className="segments">
              {presets.map(
                ([key, name]) =>
                  (key !== 'rhythm' || rhythm) && (
                    <button
                      key={key}
                      aria-pressed={faders.every((f, i) => !f.solo && f.mute === muted(tracks[i], key))}
                      onClick={() => preset(key)}
                    >
                      {name}
                    </button>
                  )
              )}
            </div>
          )}
          <div className="line push">
            {methods.length > 1 && (
              <button
                disabled={recording}
                className="bare"
                onClick={() => {
                  settings({ mode: 'back' });
                  selectSource(p.song, '', 'full', state().playing);
                }}
              >
                Compare tools
              </button>
            )}
            <button className="bare" title="Reset mixer" onClick={() => preset('reset')}>
              <Icon name="reset" />
              Reset
            </button>
          </div>
        </>
      ) : (
        <>
          <h2>{methods.length > 1 ? 'Compare tools' : methods.length ? 'Guitar mix' : 'Original mix'}</h2>
          <BackingMute />
          {(!full || firstSet(song)) && (
            <button
              className="push bare"
              disabled={recording}
              onClick={() => selectSource(p.song, preferredSet(p.song), 'full', state().playing)}
            >
              {firstSet(song) ? 'Back to tracks' : 'Full song'}
            </button>
          )}
        </>
      )}
    </div>
  );
}
function Compare({ view }: { view: Session }) {
  const { p, audio, methods, method, duration } = view;
  return (
    <section className="compare">
      {methods.length > 1 && (
        <div className="methods line">
          {methods.map((id, i) => (
            <button key={id} aria-pressed={method === id} onClick={() => change({ method: id })}>
              {i < 9 && <kbd>{i + 1}</kbd>}
              {audio.methods![id]}
            </button>
          ))}
        </div>
      )}
      {!!methods.length && (
        <div className="compareModes line">
          <div className="segments">
            <button aria-pressed={p.mode === 'back'} onClick={() => preset('back')}>
              Backing
            </button>
            <button aria-pressed={p.mode === 'cut'} onClick={() => preset('cut')}>
              Removed part
            </button>
            <button aria-pressed={p.mode === 'mix'} onClick={() => preset('mix')}>
              Original
            </button>
          </div>
          <div className="line amount">
            Guitar removal
            <Slider
              label="Guitar removal"
              disabled={p.mode !== 'back'}
              value={p.amount * 100}
              onChange={(n) => change({ amount: n / 100 })}
            />
            <output>{percent(p.amount)}</output>
          </div>
        </div>
      )}
      <div className="strip">
        <Ruler duration={duration} />
        <div className="wave">{!!audio.peaks?.length && <Wave peaks={audio.peaks} />}</div>
        <Timeline view={view} />
      </div>
      {methods.length > 1 && (
        <p>
          {p.mode === 'mix'
            ? 'Original bypasses separation. Choose Backing or Removed part to compare.'
            : 'Use number keys to switch tools without interrupting playback.'}
        </p>
      )}
    </section>
  );
}
function Progress({ view }: { view: Session }) {
  const t = useClock((s) => s.position);
  const { p, duration } = view;
  return (
    <>
      <div className="progress">
        <Region a={p.a} b={p.b} duration={duration} />
        <Slider
          label="Playback position"
          max={duration}
          step={0.001}
          value={t}
          text={precise(t)}
          onChange={seek}
        />
      </div>
      <time title="Source time">
        {clock(t)} <span>/</span> {clock(Math.round(duration))}
      </time>
    </>
  );
}
let lastVolume = 0.85;
function Footer({ view }: { view: Session }) {
  const { p, song, audio, full } = view;
  const { playing, recording } = useStudio();
  return (
    <footer>
      <div className="line transport">
        <button
          disabled={recording}
          aria-label="Previous song"
          title="Previous song"
          onClick={() => advance(-1)}
        >
          <Icon name="prev" />
        </button>
        <button
          className="play"
          aria-label={playing ? 'Pause' : 'Play'}
          title="Play or pause (Space)"
          onClick={toggle}
        >
          <Icon name={playing ? 'pause' : 'play'} />
        </button>
        <button disabled={recording} aria-label="Next song" title="Next song" onClick={() => advance(1)}>
          <Icon name="next" />
        </button>
        <Progress view={view} />
      </div>
      <div className="now line">
        <Cover song={song} />
        <div className="title">
          <strong>{song.title}</strong>
          <small>{full ? song.artist : audio.title}</small>
        </div>
      </div>
      <div className="line volume">
        <button
          aria-label={p.volume ? 'Mute output' : 'Unmute output'}
          onClick={() => {
            if (p.volume) lastVolume = p.volume;
            change({ volume: p.volume ? 0 : lastVolume });
          }}
        >
          <Icon name={p.volume ? 'volume' : 'muted'} />
        </button>
        <Slider label="Player volume" value={p.volume * 100} onChange={(n) => change({ volume: n / 100 })} />
        <button aria-pressed={p.repeat} title="Repeat (L)" aria-label="Repeat" onClick={repeat}>
          <Icon name="repeat" />
        </button>
        <button
          aria-pressed={p.shuffle}
          title="Shuffle"
          aria-label="Shuffle"
          onClick={() => {
            upcoming = [];
            history = [];
            settings({ shuffle: !p.shuffle });
          }}
        >
          <Icon name="shuffle" />
        </button>
      </div>
    </footer>
  );
}

const shortcuts = [
  ['Space', 'Play / pause'],
  ['← →', 'Seek 5 seconds'],
  ['[ ]', 'Set loop points'],
  ['Esc', 'Clear range'],
  ['L', 'Repeat'],
  ['M', 'Metronome'],
  ['− +', 'Change speed'],
  ['/', 'Search songs'],
  ['B', 'Backing'],
  ['G', 'Guitars only'],
  ['O', 'Full mix'],
  ['1–9', 'Switch tools'],
  ['R', 'Record / stop'],
  ['?', 'Shortcuts'],
  ['⌘ O', 'Open library or audio'],
  ['⌘ E', 'Export WAV'],
];
function Help({ view }: { view?: Session }) {
  const song = view?.song;
  return (
    <>
      <h2>Keyboard shortcuts</h2>
      <div className="shortcuts">
        {shortcuts.map(([key, label]) => (
          <div key={key}>
            <kbd>{key}</kbd>
            {label}
          </div>
        ))}
      </div>
      <p>
        Click the timeline to seek or drag to loop. Export WAV saves the marked range or the entire source at
        the current speed and key, without the click.
      </p>
      <p>
        Mute a track with M or solo it with S. Shift-click S to add another solo. Double-click a level to
        reset it. M in the header silences the backing, not the click.
      </p>
      {!!view?.clips.length && (
        <p>
          Choose a tab passage, then click a beat to seek or a bar to loop. Stacked numbers sound together. ×
          is a muted stroke, – a rest. Solo part switches the mixer. MusicXML saves the displayed parts.
        </p>
      )}
      {song?.notes && <p>{song.notes}</p>}
      {(view?.bank?.url || song?.url) && (
        <p>
          {view?.bank?.source || song?.source || 'Source'} · {view?.bank?.url || song?.url}
        </p>
      )}
      {song?.artSource && <p>Artwork · {song.artSource}</p>}
    </>
  );
}
function Meter() {
  const { seconds, peak } = useClock();
  return (
    <>
      <span className="meter">
        <i style={{ width: percent(Math.sqrt(clamp(peak, 0, 1))) }} />
      </span>
      Stop · {clock(seconds)}
    </>
  );
}
function Preview({ path, track }: { path: string; track: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const player = audio.current!;
    let disposed = false;
    setMessage('Loading preview…');
    invoke<string>('preview', { path, track })
      .then((file) => {
        if (disposed) return;
        const at = player.currentTime,
          playing = !player.paused;
        player.src = convertFileSrc(file);
        if (at) player.currentTime = at;
        if (playing) void player.play().catch(() => {});
        setMessage('');
      })
      .catch((e) => {
        if (!disposed) {
          player.pause();
          setMessage(String(e));
        }
      });
    return () => {
      disposed = true;
    };
  }, [path, track]);
  return (
    <>
      <audio ref={audio} hidden={!!message} controls aria-label="Play recording" />
      {message && <p>{message}</p>}
    </>
  );
}
const limits = [0, 15, 30, 60, 180, 300, 600];
const takeTracks = ['Mix', 'Guitar', 'Backing'];
function Recorder() {
  const { prefs, takes, busy } = useStudio();
  const [devices, setDevices] = useState<string[] | null>(null);
  const [input, setInput] = useState(prefs.device);
  const [limit, setLimit] = useState(prefs.seconds);
  const [take, setTake] = useState(0);
  const [track, setTrack] = useState('Mix');
  const [scan, refresh] = useState(0);
  const path = takes[take]?.path;
  useEffect(() => {
    let active = true;
    setDevices(null);
    invoke<string[]>('inputs')
      .then((names) => {
        if (!active) return;
        setDevices(names);
        setInput((old) => (names.includes(old) ? old : ''));
      })
      .catch((e) => {
        if (active) {
          setDevices([]);
          notify(e);
        }
      });
    return () => {
      active = false;
    };
  }, [scan]);
  return (
    <>
      <h2>Record a take</h2>
      <p>
        Monitor through your amp. Recording starts at the playhead and follows your mix and loop. The click
        stays out of the files.
      </p>
      <div className="fields">
        <Choice label="Guitar input" options={devices ?? []} selected={devices?.indexOf(input) ?? -1}
          placeholder={devices?.length ? 'Choose an input' : devices ? 'No inputs found' : 'Checking inputs…'}
          onSelect={(i) => setInput(devices![i])} />
        <Choice label="Stop after" selected={limits.indexOf(limit)} onSelect={(i) => setLimit(limits[i])}
          options={limits.map((n) => !n ? 'Manual' : n < 60 ? `${n} seconds` : `${n / 60} min`)} />
      </div>
      <div className="line">
        <button className="bare" onClick={() => refresh(scan + 1)} disabled={!devices}>
          <Icon name="reset" />
          Refresh inputs
        </button>
        <button
          className="primary push"
          disabled={!devices?.length || !input || !!busy}
          onClick={() => {
            document.querySelector('audio')?.pause();
            record(input, limit);
          }}
        >
          Start recording
        </button>
      </div>
      {path && (
        <section className="takes">
          <h2>Saved takes</h2>
          <div className="fields">
            <Choice label="Take" options={takes.map((t) => t.title)} selected={take} onSelect={setTake} />
            <Choice label="Listen to" options={takeTracks} selected={takeTracks.indexOf(track)}
              onSelect={(i) => setTrack(takeTracks[i])} />
          </div>
          <Preview key={path} path={path} track={track} />
          <p>Saved as Mix.wav, Guitar.wav and Backing.wav</p>
          <div className="line">
            <small className="takePath" title={path}>
              {path}
            </small>
            <button onClick={() => void invoke('reveal', { path }).catch((e) => notify(e))}>
              <Icon name="folder" />
              Show in Finder
            </button>
          </div>
        </section>
      )}
    </>
  );
}
function Dialog({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { notice, busy } = useStudio();
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const close = () => {
    if (!state().busy) patch({ modal: null, notice: '' });
  };
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialogBody">
        <button className="close bare" aria-label="Close" onClick={close}>
          <Icon name="close" />
        </button>
        {children}
        {(busy || notice) && (
          <p className="message" role="status">
            {busy || notice}
          </p>
        )}
      </div>
    </dialog>
  );
}
function keyboard(e: KeyboardEvent) {
  const { prefs: p, loaded, busy, modal, recording, library } = state();
  const target = e.target as HTMLElement;
  if (e.defaultPrevented || modal || busy || e.altKey || e.ctrlKey || e.isComposing) return;
  if (e.metaKey) {
    if (e.key === 'o' && !recording) {
      e.preventDefault();
      void openLibrary(true);
    }
    if (e.key === 'e' && loaded && !recording) {
      e.preventDefault();
      exportWav();
    }
    return;
  }
  if (
    target.matches('input[type=search],[role=combobox][aria-expanded=true]') ||
    (target.matches('input[type=range]') && e.key.startsWith('Arrow'))
  )
    return;
  if (e.key === '?' && !recording) {
    patch({ modal: 'help' });
    return;
  }
  if (e.key === '/' && p.song) {
    e.preventDefault();
    flushSync(() => patch({ library: true }));
    document.getElementById('search')?.focus();
    return;
  }
  if (!loaded || (e.key === ' ' && target.matches('button:focus-visible:not(.play)'))) return;
  const actions: Record<string, () => void> = {
    ' ': toggle,
    arrowleft: () => seek(position() - 5 * p.rate),
    arrowright: () => seek(position() + 5 * p.rate),
    b: () => preset('back'),
    g: () => preset('cut'),
    o: () => preset('mix'),
    r: recorder,
    l: repeat,
    m: () => change({ click: !p.click }),
    '[': () => mark('a'),
    ']': () => mark('b'),
    '-': () => speed(p.rate * 100 - 5),
    '+': () => speed(p.rate * 100 + 5),
    '=': () => speed(p.rate * 100 + 5),
    escape: () => {
      if (p.a !== null) change(cleared);
      else if (library) patch({ library: false });
    },
  };
  if (!p.set && /^[1-9]$/.test(e.key)) {
    const method = session().methods[+e.key - 1];
    if (method) change({ method });
  }
  const action = actions[e.key.toLowerCase()];
  if (action) {
    e.preventDefault();
    if (!e.repeat || ['ArrowLeft', 'ArrowRight', '-', '=', '+'].includes(e.key)) action();
  }
}
function Welcome() {
  return (
    <div className="welcome">
      <Logo />
      <h1>Soundcheck</h1>
      <p>Open a song or multitrack session to start practicing.</p>
      <button className="primary" onClick={() => void openLibrary(true)}>
        <Icon name="folder" />
        Open library or audio
      </button>
      <small>library.json &nbsp; · &nbsp; .practice &nbsp; · &nbsp; Local audio files</small>
    </div>
  );
}
function Workspace({ view }: { view: Session }) {
  const { p, full, song, bank, audio, clips } = view;
  const { loaded, busy } = useStudio();
  const hint =
    bank?.hint ||
    audio.hint ||
    'Click the timeline to seek. Drag to loop a passage, or press [ and ] to set the range.';
  return (
    <main key={p.song}>
      <Heading view={view} />
      {loaded ? (
        <>
          <Practice view={view} />
          <MixTools view={view} />
          {full && <Sections song={song} />}
          {p.tab && !!clips.length && <Lesson key={p.song} view={view} />}
          {bank ? <Mixer view={view} /> : <Compare view={view} />}
          <p className="hint">
            <Icon name="info" />
            {hint}
          </p>
        </>
      ) : (
        <div className="loading">
          {busy ? (
            <span className="spinner" />
          ) : (
            <button onClick={() => selectSource(p.song, p.set, p.part, false)}>Retry loading audio</button>
          )}
        </div>
      )}
    </main>
  );
}
function App() {
  const { songs, prefs, loaded, busy, modal, library, recording, notice } = useStudio();
  const view = songs[prefs.song] ? session() : undefined;
  useEffect(() => {
    void openLibrary(false);
    const timer = window.setInterval(poll, 1000 / 30);
    window.addEventListener('keydown', keyboard);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', keyboard);
    };
  }, []);
  return (
    <>
      <header className="line">
        <div className="brand">
          <Logo />
          Soundcheck
        </div>
        {view && (
          <>
            <button aria-label="Library" aria-pressed={library} onClick={() => patch({ library: !library })}>
              <Icon name="library" />
              Library <small>{Object.keys(songs).length}</small>
            </button>
            <button
              className="bare"
              title="Open library or audio (⌘O)"
              disabled={recording || !!busy}
              onClick={() => void openLibrary(true)}
            >
              <Icon name="folder" />
              Open…
            </button>
          </>
        )}
        <button
          className="bare push"
          title="Guide and keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          disabled={recording}
          onClick={() => patch({ modal: 'help' })}
        >
          <Icon name="keyboard" />
        </button>
        {view && (
          <>
            <button
              className="record"
              aria-pressed={recording}
              disabled={!loaded || !!busy}
              onClick={recorder}
            >
              {recording ? <Meter /> : 'Record'}
            </button>
            <button
              className="export"
              disabled={!loaded || !!busy || recording || !view.gains.some(Boolean)}
              title="Export WAV (⌘E)"
              onClick={exportWav}
            >
              <Icon name="save" />
              Export WAV
            </button>
          </>
        )}
      </header>
      <div className="workspace" inert={!!busy}>
        {library && view && <LibraryPanel />}
        {view ? <Workspace view={view} /> : <Welcome />}
      </div>
      {view && loaded && <Footer view={view} />}
      {modal && <Dialog>{modal === 'record' ? <Recorder /> : <Help view={view} />}</Dialog>}
      {!modal && (busy || notice) && (
        <div className="toast" role="status">
          {busy || notice}
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
