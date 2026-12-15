"""Bundle a standalone player, optionally with a private local session."""
import argparse
import base64
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def pack(session=None, out=Path('dist'), name='Soundcheck'):
    if not name or name != Path(name).name or name in ('.', '..'):
        raise ValueError('Use a file name without directories')
    out.mkdir(parents=True, exist_ok=True)
    page = (ROOT/'index.html').read_text(encoding='utf-8')
    css = (ROOT/'src/style.css').read_text(encoding='utf-8')
    page = page.replace('<link rel="stylesheet" href="src/style.css">', f'<style>{css}</style>')
    for path in ('vendor/SignalsmithStretch.js', 'src/engine.js', 'src/app.js'):
        js = (ROOT/path).read_text(encoding='utf-8').replace('</script', r'<\/script')
        page = page.replace(f'<script src="{path}"></script>', f'<script>{js}</script>')
    licenses = '\n\n'.join(p.read_text(encoding='utf-8') for p in sorted((ROOT/'vendor').glob('*LICENSE.txt')))
    page = page.replace('</head>', f'<!--\n{licenses}\n-->\n</head>')
    if session:
        song = json.loads((session/'song.json').read_text(encoding='utf-8'))
        keys = song.get('buses', ['band', 'voice', 'rhythm', 'solo'])
        if not keys or set(keys)-{'band', 'voice', 'rhythm', 'solo'}:
            raise ValueError('Unexpected session buses')
        song['audio'] = {k: base64.b64encode((session/(k+'.mp3')).read_bytes()).decode('ascii')
                         for k in keys}
        payload = json.dumps(song, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
        (out/(name+'.practice')).write_text(payload, encoding='utf-8')
        page = page.replace('<!-- LOCAL_AUDIO -->', '<script>window.PRACTICE='+payload+';</script>')
    target = out/(name+'.html')
    target.write_text(page, encoding='utf-8')
    print(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--session', type=Path, help='Directory containing song.json and MP3 buses')
    parser.add_argument('--out', type=Path, default=Path('dist'))
    parser.add_argument('--name', default='Soundcheck')
    args = parser.parse_args()
    pack(args.session, args.out, args.name)
