"""Offline queue packaging with synthetic audio only."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import wave

from tools.library import build


class LibraryTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root / 'player'
        for name, length in [('full', 88200), ('part', 44100)]:
            with wave.open(str(self.root / (name + '.wav')), 'wb') as f:
                f.setnchannels(2)
                f.setsampwidth(2)
                f.setframerate(44100)
                f.writeframes(b'\0' * length * 4)
        self.item = dict(id='demo', title='Track </script>', bpm=120, mix='full.wav')

    def pack(self, songs):
        file = self.root / 'library.json'
        file.write_text(json.dumps({'songs': songs}))
        return build(file, self.out)

    def test_queue_and_sections(self):
        self.item.update(guitars={'stem': dict(label='Estimate', file='full.wav')},
                         clips=[dict(id='intro', start=0, title='Intro', mix='part.wav')])
        other = dict(id='second', title='Another track', bpm=100, mix='part.wav')
        page = self.pack([self.item, other]).read_text()
        self.assertNotIn('Track </script>', page)
        self.assertNotIn(str(self.root), page)
        self.assertIn('class MixReader', page)
        self.assertIn('class LibraryEngine', page)
        payload, _ = json.JSONDecoder().raw_decode(page.split('const SONGS=', 1)[1])
        self.assertEqual(list(payload), ['demo', 'second'])
        self.assertEqual(payload['demo']['duration'], 2)
        self.assertEqual(payload['demo']['clips']['intro']['duration'], 1)
        self.assertEqual(payload['second']['methods'], {})
        audio = self.out / 'audio'
        self.assertEqual(sorted(p.name for p in audio.iterdir()),
                         ['demo-full.js', 'demo-intro.js', 'second-full.js'])
        bundle = (audio / 'demo-full.js').read_text()
        self.assertTrue(bundle.startswith('window.acceptTrack("demo-full",{"mix":"ZkxhQ'))
        self.assertIn('"stem":"ZkxhQ', bundle)
        self.assertNotIn('ZkxhQ', page)

    def test_reject_length_and_identifier_errors(self):
        self.item.update(guitars={'stem': dict(label='Estimate', file='part.wav')})
        with self.assertRaisesRegex(ValueError, 'equal length'):
            self.pack([self.item])
        with self.assertRaisesRegex(ValueError, 'lowercase identifier'):
            self.pack([{**self.item, 'id': '../other'}])
        with self.assertRaisesRegex(ValueError, 'HTTPS'):
            self.pack([{**self.item, 'url': 'javascript:alert(1)'}])


if __name__ == '__main__':
    unittest.main()
