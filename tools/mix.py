"""Build synchronized practice buses from a local JSON session and audio files."""
import argparse
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import wave

import numpy as np

RATE = 44100
BUSES = ('band', 'voice', 'rhythm', 'solo')


def ffmpeg(*args, **kwargs):
    return subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
                           '-y', *map(str, args)], check=True, **kwargs)


def beat_grid(session):
    bpm = float(session['bpm'])
    count = int(session['bars'])
    if not 20 <= bpm <= 360 or count < 1 or count * 240 / bpm > 3600:
        raise ValueError('Check the bar count, tempo and duration (up to one hour)')
    beats = np.arange(count*4+1)
    grid = beats * 60 / bpm
    anchors = session.get('anchors', [])
    if anchors:
        # Keep both ends fixed and interpolate measured deviations in milliseconds.
        marks = dict(anchors)
        marks[1] = marks[count+1] = 0
        bars, offsets = zip(*sorted(marks.items()))
        grid += np.interp(1+beats/4, bars, offsets) * .001
    if not np.all(np.isfinite(grid)) or np.any(np.diff(grid) <= 0):
        raise ValueError('Beat anchors must produce increasing times')
    return grid


def read_take(root, part, session, length):
    path = (root / part['file']).resolve(strict=True)
    if not path.is_file():
        raise ValueError(f'Not an audio file: {path.name}')
    start_time = float(session.get('start', 0))
    start = round(start_time * RATE)
    cut = session.get('cut', {})
    jump = round(cut.get('bars', 0) * 240 / session['bpm'] * RATE)
    if min(jump, start) < 0:
        raise ValueError('Negative edit duration')
    required = start + length + jump
    cutoff = float(part.get('highpass', 0))
    filters = ['-af', f'highpass=f={cutoff}'] if cutoff > 0 else []
    raw = ffmpeg('-protocol_whitelist', 'file,pipe', '-i', path,
                 '-t', required/RATE + .25, *filters, '-ac', 2, '-ar', RATE,
                 '-f', 'f32le', '-', stdout=subprocess.PIPE).stdout
    x = np.frombuffer(raw, '<f4').reshape(-1, 2)
    if len(x) < required:
        x = np.pad(x, ((0, required-len(x)), (0, 0)))
    y = x[start:start+length].copy()
    if jump:
        at = round((cut['at'] - start_time) * RATE)
        width = round(cut.get('crossfade', .035) * RATE)
        if at < 0 or width < 0 or at+width > length:
            raise ValueError('Cut must be inside the selected audio')
        y[at+width:] = x[start+jump+at+width:start+jump+length]
        s = slice(at, at+width)
        w = (.5 - .5*np.cos(np.linspace(0, np.pi, width, dtype='f4')))[:, None]
        y[s] += w * (x[start+jump+at:start+jump+at+width] - y[s])
    # Optional stereo early reflections for dry recordings.
    scale = float(part.get('room', 0))
    if scale:
        for ch, delays in enumerate(((43, 93, 151, 213), (57, 111, 163, 232))):
            dry = y[:, ch].copy()
            for ms, amount in zip(delays, (.070, .046, .034, .019)):
                offset = round(ms*RATE/1000)
                y[offset:, ch] += dry[:-offset] * (amount*scale)
    return y


def write_wav(file, samples):
    with wave.open(str(file), 'wb') as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(np.rint(np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes())


def mix(config, out, scratch):
    session = json.loads(config.read_text(encoding='utf-8'))
    groups = session['tracks']
    if not groups or set(groups)-set(BUSES) or not all(groups.values()):
        raise ValueError('Provide at least one audio track for each named bus')
    grid = beat_grid(session)
    length = round(grid[-1]*RATE)
    if not session.get('sections'):
        session['sections'] = [{'bar': 1, 'label': 'Full song'}]
    previous = 0
    for s in session['sections']:
        bar = s['bar']
        if (not isinstance(bar, int) or not previous < bar <= session['bars']
                or (not previous and bar != 1) or not isinstance(s['label'], str)
                or s.get('pickup', 0) not in (0, 1) or (bar == 1 and s.get('pickup'))):
            raise ValueError('Use ordered sections from bar 1 and a pickup of 0 or 1 beat')
        previous = bar
    out.mkdir(parents=True, exist_ok=True)
    fade = round(session.get('fade', 0)*RATE)
    if not 0 <= fade <= length:
        raise ValueError('Fade must fit within the mix')
    decay = np.cos(np.linspace(0, np.pi/2, fade, dtype='f4')).clip(0, 1)**1.6
    stereo = np.zeros((length, 2), 'f4')
    practice = np.zeros_like(stereo)
    peak = 0
    for name, parts in groups.items():
        audio = np.zeros_like(stereo)
        for part in parts:
            audio += read_take(config.parent, part, session, length) * float(part.get('gain', 1))
        if fade:
            audio[-fade:] *= decay[:, None]
        stereo += audio
        if name != 'rhythm':
            practice += audio
        np.save(scratch / (name+'.npy'), audio)
        peak = max(peak, np.max(np.abs(audio)))
        print(f'{name}: {np.max(np.abs(audio)):.3f} peak', flush=True)
    backing = practice.copy()
    if 'solo' in groups:
        backing -= np.load(scratch/'solo.npy', mmap_mode='r')
    peak = max(peak, *(np.max(np.abs(a)) for a in (practice, stereo, backing)))
    if not np.isfinite(peak) or peak <= 0:
        raise ValueError('No usable signal')
    level = .82 / peak
    print(f'Shared gain {level:.4f}, duration {length/RATE:.3f} s', flush=True)
    peaks = np.array([np.percentile(np.abs(block), 97) for block in np.array_split(stereo, 1200)])
    data = {k: session[k] for k in ('title', 'bpm', 'sections', 'pitch', 'notes', 'sources') if k in session}
    data.update(title=session.get('title', config.stem), artist=session.get('artist', ''),
                duration=length/RATE, grid=np.round(grid, 6).tolist(), buses=list(groups),
                peaks=np.rint((peaks/max(float(max(peaks)), 1e-8))**.72*255).astype(int).tolist())
    for name in groups:
        samples = np.load(scratch / (name+'.npy'), mmap_mode='r')
        file = scratch / (name+'.wav')
        write_wav(file, samples*level)
        ffmpeg('-i', file, '-c:a', 'libmp3lame', '-q:a', 1, out / (name+'.mp3'))
    write_wav(out/'practice.wav', practice*level)
    write_wav(out/'no-guitar.wav', backing*level)
    (out/'song.json').write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    parser.add_argument('--out', type=Path, default=Path('build/session'))
    args = parser.parse_args()
    with TemporaryDirectory() as temp:
        mix(args.config, args.out, Path(temp))
