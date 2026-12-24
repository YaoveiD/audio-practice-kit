"""Build an offline practice mixer from local stereo mixes, multitracks and guitar estimates."""
import argparse
import base64
import json
import math
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src' / 'library'
RATE = 44100


def source(name):
    return (SRC / name).read_text(encoding='utf-8')


def replace_once(text, marker, value):
    if text.count(marker) != 1:
        raise ValueError('Unexpected template or stretch engine version at ' + marker[:60])
    return text.replace(marker, value)


def mix_worklet(vendor):
    """Patch only the bundled worklet. The standard player keeps its original reader."""
    marker = 'function registerWorkletProcessor(Module, audioNodeKey) {'
    helpers = '\n'.join([marker, source('filter.js'), source('mixer.js')])
    vendor = replace_once(vendor, marker, helpers)
    vendor = replace_once(vendor, 'let remoteMethods = {', '''this.reader = new MixReader();
            let remoteMethods = {
                selectMix: config => this.reader.set(config),''')
    # Pitch is already applied by the shared sinc resampler.
    vendor = replace_once(vendor, '_setTransposeSemitones(currentMapSegment.semitones,',
                         '_setTransposeSemitones(0,')
    start = vendor.index('inputTime += this.inputLatencySeconds;')
    end = vendor.index('wasmModule._process(0, outputBlockSize);', start)
    return vendor[:start] + '''const buffers = outputList[0].map((_, c) =>
                    new Float32Array(memory, this.buffersIn[c], this.bufferLength));
                const rate = this.reader.fill(this.audioBuffers[0], buffers,
                    currentMapSegment, inputTime, this.inputLatencySeconds);
                wasmModule._seek(this.bufferLength, rate);
                ''' + vendor[end:]


def page(library, out):
    vendor = (ROOT / 'vendor' / 'SignalsmithStretch.js').read_text(encoding='utf-8')
    licenses = '\n'.join(p.read_text(encoding='utf-8')
                         for p in sorted((ROOT / 'vendor').glob('*LICENSE.txt')))
    payload = json.dumps(library, ensure_ascii=False, allow_nan=False,
                         separators=(',', ':')).replace('<', r'\u003c')
    worker = '\n'.join([source('worker-pre.js'), vendor, source('filter.js'),
                        source('worker-post.js')])
    text = source('frame.html')
    replacements = {
        'CSS': source('player.css'), 'WORKER': worker, 'VENDOR': mix_worklet(vendor),
        'ENGINE': (ROOT / 'src' / 'engine.js').read_text(encoding='utf-8'),
        'APP': '\n'.join(source(f) for f in ('recorder.js', 'app.js', 'score.js', 'tab.js',
                                             'console.js', 'recording.js')),
        'SONGS': payload,
    }
    for key, value in replacements.items():
        text = replace_once(text, '/*' + key + '*/', value.replace('</script', r'<\/script'))
    text = text.replace('</body>', '<!--\n' + licenses + '-->\n</body>')
    target = out / 'Soundcheck.html'
    target.write_text(text, encoding='utf-8')
    return target


def identifier(name):
    if not isinstance(name, str) or not re.fullmatch('[a-z][a-z0-9_]*', name):
        raise ValueError(f'Use a lowercase identifier starting with a letter: {name!r}')
    return name


def cover(root, song):
    if 'image' in song:
        path = root / song['image']
        kind = {'.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp'}.get(path.suffix.lower())
        if not kind:
            raise ValueError('Choose a JPEG, PNG or WebP cover')
        data = path.read_bytes()
    else:
        kind = 'svg+xml'
        data = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">'
                f'<path fill="{song["color"]}" d="M0 0h400v400H0z"/>'
                '<g fill="#191919" stroke="#ffffff28"><circle cx="200" cy="200" r="164"/>'
                '<circle cx="200" cy="200" r="145"/><circle cx="200" cy="200" r="127"/>'
                '<circle cx="200" cy="200" r="109"/><circle cx="200" cy="200" r="91"/>'
                '<circle cx="200" cy="200" r="52" fill="#ff2946"/>'
                '<circle cx="200" cy="200" r="7"/></g></svg>').encode()
    return 'data:image/' + kind + ';base64,' + base64.b64encode(data).decode('ascii')


def flac_frames(path):
    # The first FLAC metadata block is STREAMINFO. Read its packed sample count.
    with path.open('rb') as stream:
        header = stream.read(42)
    if len(header) != 42 or header[:4] != b'fLaC' or header[4] & 127:
        return 0
    info = int.from_bytes(header[18:26], 'big')
    if (info >> 44) != RATE or (info >> 41) & 7 != 1:
        return 0
    return info & ((1 << 36) - 1)


def audio_file(path, scratch):
    path = path.resolve(strict=True)
    if not path.is_file():
        raise ValueError('Audio input must be a local file')
    samples = flac_frames(path)
    if samples:
        return path, samples
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file,pipe',
                    '-i', str(path), '-map', '0:a:0', '-vn', '-ac', '2', '-ar', str(RATE),
                    '-c:a', 'flac', '-sample_fmt', 's32', str(scratch)], check=True)
    samples = flac_frames(scratch)
    if not samples:
        raise ValueError(f'Could not determine duration of {path.name}')
    return scratch, samples


def write_bundle(key, tracks, destination):
    # Script tags can read adjacent files under file:// even where fetch cannot.
    partial = destination.with_suffix('.part')
    with partial.open('wb') as stream:
        stream.write(f'window.acceptTrack("{key}",{{'.encode())
        for i, (name, path) in enumerate(tracks.items()):
            if i:
                stream.write(b',')
            stream.write(f'"{name}":"'.encode())
            with path.open('rb') as audio:
                while block := audio.read(3 * 512 * 1024):
                    stream.write(base64.b64encode(block))
            stream.write(b'"')
        stream.write(b'});\n')
    partial.replace(destination)


def bundle(root, spec, key, directory):
    methods, files = {}, {'mix': spec['mix']}
    for name, item in spec.get('guitars', {}).items():
        if identifier(name) == 'mix':
            raise ValueError('The name mix is reserved for the original recording')
        methods[name] = item['label']
        files[name] = item['file']
    if 'preferred' in spec and spec['preferred'] not in methods:
        raise ValueError('Unknown preferred method')
    with TemporaryDirectory() as tmp:
        tracks = {}
        length = None
        for name, src in files.items():
            path, samples = audio_file(root / src, Path(tmp) / (name + '.flac'))
            if length is None:
                length = samples
            if samples != length:
                raise ValueError(f'{key} needs sample-aligned tracks of equal length')
            tracks[name] = path
        data = {k: spec[k] for k in ('title', 'hint', 'preferred', 'origin', 'grid', 'bars', 'start')
                if k in spec}
        data.update(duration=length / RATE, methods=methods)
        if not 0 <= data.get('origin', 0) < data['duration']:
            raise ValueError(f'{key} needs an origin within the track')
        if 'grid' in data:
            grid = data['grid']
            if not grid or not all(math.isfinite(t) for t in grid) or grid[0] < 0 or any(
                    t >= u for t, u in zip(grid, grid[1:])):
                raise ValueError('The beat grid must contain increasing times in seconds')
        if len(methods) > 1:
            # Leave the single-estimate file usable by earlier offline builds.
            key += '-ab'
            data['audioKey'] = key
        write_bundle(key, tracks, directory / (key + '.js'))
        return data


def levels(path, length, buckets=1200):
    """Measure real, equal-time RMS bins for each lane without decoding audio in the page."""
    size = max(64, math.ceil(length / buckets))
    chain = (f'asetnsamples=n={size}:p=1,astats=metadata=1:reset=1:measure_perchannel=none:'
             'measure_overall=RMS_level,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-')
    out = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path),
                                   '-af', chain, '-f', 'null', '-'], text=True)
    db = [float(x.split('=')[-1]) for x in out.splitlines() if x.startswith('lavfi.astats.')]
    if not db:
        raise ValueError('Could not measure waveform for ' + path.name)
    # Visual normalization only. Preserve quiet rests and gaps between sections.
    ceiling = max(-38, sorted(db)[min(len(db) - 1, int(len(db) * .991))])
    return [round(255 * min(1, 10 ** ((v - ceiling) / 32))) for v in db]


def track_sets(root, spec, directory, length):
    """Package independent, sample-aligned stems. Each file loads separately."""
    result = {}
    for group in spec.get('sets', []):
        key = identifier(group['id'])
        if key in result or not group.get('label') or not group.get('tracks'):
            raise ValueError('Each track set needs a unique id, label and tracks')
        bank = {'label': group['label'], 'hint': group.get('hint', ''), 'tracks': []}
        for link in ('url', 'source'):
            if link in group:
                bank[link] = group[link]
        if 'url' in bank and urlsplit(bank['url']).scheme != 'https':
            raise ValueError('Track credits must use HTTPS')
        names = set()
        for item in group['tracks']:
            name = identifier(item['id'])
            if name in names or not item.get('label'):
                raise ValueError('Each stem needs a label and a unique id within its set')
            names.add(name)
            role = identifier(item.get('role', 'other'))
            muted = item.get('muted', role in ('rhythm', 'lead', 'guitar'))
            if not isinstance(muted, bool):
                raise ValueError('Use a boolean for muted')
            slug = f'{spec["id"]}-set-{key}-{name}'
            with TemporaryDirectory() as tmp:
                path, samples = audio_file(root / item['file'], Path(tmp) / 'track.flac')
                if samples != length:
                    raise ValueError(f'{slug} must match the original recording in samples')
                peaks = levels(path, samples)
                write_bundle(slug, {'stem': path}, directory / (slug + '.js'))
            bank['tracks'].append(dict(id=name, file=slug, label=item['label'], role=role,
                                       muted=muted, detail=item.get('detail', ''), peaks=peaks))
        result[key] = bank
    return result


def tab_parts(spec, sets):
    """Relate written parts to their optional audio tracks across editions."""
    parts = spec.get('tabParts', {})
    if not isinstance(parts, dict):
        raise ValueError('tabParts must map identifiers to part descriptions')
    for key, part in parts.items():
        identifier(key)
        if (not isinstance(part, dict) or not isinstance(part.get('label'), str)
                or not part['label'].strip() or not isinstance(part.get('tracks', {}), dict)):
            raise ValueError('Each tab part needs a label and optional track mappings')
        for bank, name in part.get('tracks', {}).items():
            if bank not in sets or not any(t['id'] == name for t in sets[bank]['tracks']):
                raise ValueError(f'Unknown track for tab part {key}')
    return parts


def tab_slot(slot, previous):
    """Validate one attack. A connector ends on this note, on the same string."""
    if slot is None:
        return previous
    if slot in ('rest', 'mute'):
        return None
    meta = slot if isinstance(slot, dict) else {}
    note = meta.get('note') if isinstance(slot, dict) else slot
    if not isinstance(note, list) or not note:
        raise ValueError('Invalid tab slot')
    notes = note if isinstance(note[0], list) else [note]
    strings = set()
    for item in notes:
        if (not isinstance(item, list) or len(item) != 2
                or any(type(n) is not int for n in item)
                or item[0] not in range(1, 7) or item[1] not in range(25)):
            raise ValueError('Tab notes need a string (1–6) and fret (0–24)')
        if item[0] in strings:
            raise ValueError('Use each string at most once in a chord')
        strings.add(item[0])
    if set(meta) - {'note', 'link', 'mark', 'bend', 'release'}:
        raise ValueError('Unknown tab technique')
    if 'mark' in meta and meta['mark'] not in (
            'vibrato', 'pm', 'down', 'up', 'accent', 'staccato', 'ring', 'tap'):
        raise ValueError('Unknown playing mark')
    single = notes[0] if len(notes) == 1 else None
    if 'link' in meta:
        link = meta['link']
        if (link not in ('slide', 'hammer', 'pull') or not single or not previous
                or previous[0] != single[0] or single[1] == previous[1]
                or (link == 'hammer' and single[1] < previous[1])
                or (link == 'pull' and single[1] > previous[1])):
            raise ValueError('Connect different frets on the same string in the correct direction')
    if 'bend' in meta and (not single or type(meta['bend']) is not int
                           or meta['bend'] not in range(1, 5)):
        raise ValueError('Bend a single note by 1–4 semitones')
    if 'release' in meta and ('bend' not in meta or type(meta['release']) is not bool):
        raise ValueError('A release belongs to a bend')
    return single


def check_pattern(tab, bars):
    if (not isinstance(tab, list) or not tab or type(bars) is not int or bars <= 0
            or bars % len(tab) or not isinstance(tab[0], list) or len(tab[0]) not in (8, 16)):
        raise ValueError('Use a whole number of repeats of 8 or 16 slots per 4/4 bar')
    for bar in tab:
        if not isinstance(bar, list) or len(bar) != len(tab[0]) or bar[0] is None:
            raise ValueError('Use matching bars, starting with a note, chord, mute or rest')
        previous = None
        for slot in bar:
            previous = tab_slot(slot, previous)


def tab_metadata(clip, song):
    """All scores in a passage share the same clock, even at different subdivisions."""
    bars, reference = clip.get('bars'), clip.get('tabPitch', 0)
    if type(reference) is not int or abs(reference) > 12:
        raise ValueError('tabPitch must be a whole number of semitones from -12 to +12')
    data = dict(tabPitch=reference)
    if 'tabs' in clip:
        scores = clip['tabs']
        if ('tab' in clip or not isinstance(scores, dict) or not scores
                or 'startBeat' not in clip):
            raise ValueError('Use tabs with startBeat and at least one score')
        for key, score in scores.items():
            if (key not in song.get('tabParts', {}) or not isinstance(score, dict)
                    or not isinstance(score.get('hint', ''), str)):
                raise ValueError(f'Invalid score or unknown tab part {key}')
            check_pattern(score.get('tab'), bars)
        focus = clip.get('focus', next(iter(scores)))
        if not isinstance(focus, str) or focus not in scores:
            raise ValueError('Choose a tab part that has a score in this passage')
        data.update(tabs=scores, focus=focus)
    else:
        check_pattern(clip['tab'], bars)
        data['tab'] = clip['tab']
    if 'startBeat' not in clip:
        if 'mix' not in clip:
            raise ValueError('Provide startBeat to follow the full song without a clip file')
        return data

    first = clip['startBeat']
    if type(first) is not int or first < 0:
        raise ValueError('Use a nonnegative integer for startBeat')
    last = first + bars * 4
    if 'grid' in song:
        if last >= len(song['grid']):
            raise ValueError('The beat grid must cover the end of the tab')
        beats = song['grid'][first:last + 1]
    else:
        step = 60 / song['bpm']
        origin = song.get('origin', 0)
        if origin + last * step > song['duration'] + 1 / RATE:
            raise ValueError('Tab extends past the end of the song')
        beats = [origin + i * step for i in range(first, last + 1)]
    data.update(title=clip['title'], bars=bars, start=beats[0], tabBeats=beats,
                duration=beats[-1] - beats[0])
    return data


def build(manifest, out):
    root = manifest.parent
    songs = json.loads(manifest.read_text(encoding='utf-8'))['songs']
    if not songs:
        raise ValueError('Add at least one song')
    audio = out / 'audio'
    audio.mkdir(parents=True, exist_ok=True)
    library = {}
    for spec in songs:
        name = identifier(spec['id'])
        if name in library:
            raise ValueError(f'Duplicate song id {name}')
        if not spec.get('title') or not 20 <= spec['bpm'] <= 360:
            raise ValueError(f'Check title and BPM for {name}')
        pitch = spec.get('pitch', 0)
        if not isinstance(pitch, int) or abs(pitch) > 12:
            raise ValueError('Use whole semitones from -12 to +12')
        color = spec.get('color', '#36536a')
        if not re.fullmatch('#[0-9A-Fa-f]{6}', color):
            raise ValueError('Use a six-digit hex cover color')
        meta = {k: spec[k] for k in ('artist', 'bpm', 'keyNames', 'url', 'source', 'artSource', 'notes')
                if k in spec}
        for k in ('url', 'artSource'):
            if k in meta and urlsplit(meta[k]).scheme != 'https':
                raise ValueError('Credits must use HTTPS')
        meta.setdefault('artist', '')
        meta.update(pitch=pitch, color=color, cover=cover(root, {**spec, 'color': color}), clips={})
        meta.update(bundle(root, spec, name + '-full', audio))
        length = round(meta['duration'] * RATE)
        meta['sets'] = track_sets(root, spec, audio, length)
        meta['tabParts'] = tab_parts(spec, meta['sets'])
        meta['sections'] = []
        for marker in spec.get('sections', []):
            if not marker.get('label') or not 0 <= marker['start'] < meta['duration']:
                raise ValueError('Each marker needs a label and a start within the track')
            if meta['sections'] and marker['start'] <= meta['sections'][-1]['start']:
                raise ValueError('Keep section markers in chronological order')
            meta['sections'].append(dict(start=marker['start'], label=marker['label']))
        for clip in spec.get('clips', []):
            cid = identifier(clip['id'])
            if cid == 'full' or cid in meta['clips'] or not clip.get('title'):
                raise ValueError('Provide a unique section id and title')
            if 'tab' in clip or 'tabs' in clip:
                data = tab_metadata(clip, meta)
                if 'startBeat' not in clip:
                    data.update(bundle(root, clip, name + '-' + cid, audio))
            else:
                data = bundle(root, clip, name + '-' + cid, audio)
            if not 0 <= data['start'] <= meta['duration'] - data['duration'] + 1 / RATE:
                raise ValueError('Section must fit within the song')
            meta['clips'][cid] = data
        library[name] = meta
    return page(library, out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('--out', type=Path, default=Path('local/player'))
    args = parser.parse_args()
    print(build(args.manifest, args.out))
