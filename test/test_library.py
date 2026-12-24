"""Offline queue packaging with synthetic audio only."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import wave

from tools.library import build, tab_metadata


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
        self.assertIn('id="recorder"', page)
        self.assertIn("registerProcessor('take-recorder'", page)
        self.assertIn('setupRecorder();', page)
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

    def test_track_sets_and_waveforms(self):
        tracks = [dict(id='part1', label='Guitar', role='rhythm', file='full.wav'),
                  dict(id='part2', label='Voice', role='voice', file='full.wav')]
        self.item.update(sets=[dict(id='live', label='Live', tracks=tracks)],
                         sections=[dict(label='Start', start=0), dict(label='Bridge', start=1)])
        html = self.pack([self.item]).read_text()
        song = json.JSONDecoder().raw_decode(html.split('const SONGS=')[1])[0]['demo']
        self.assertEqual(song['sections'], self.item['sections'])
        one, two = song['sets']['live']['tracks']
        self.assertTrue(one['muted'])
        self.assertFalse(two['muted'])
        self.assertEqual(set(one['peaks']), {0})
        self.assertTrue(1000 < len(one['peaks']) <= 1200)
        self.assertNotIn('ZkxhQ', html)
        data = (self.out / 'audio' / 'demo-set-live-part1.js').read_text()
        self.assertTrue(data.startswith('window.acceptTrack("demo-set-live-part1",{"stem":"ZkxhQ'))
        tracks[0]['muted'] = 'false'
        with self.assertRaisesRegex(ValueError, 'boolean'):
            self.pack([self.item])
        tracks[0]['muted'] = False
        tracks[1]['file'] = 'part.wav'
        with self.assertRaisesRegex(ValueError, 'match the original recording'):
            self.pack([self.item])
        tracks[1]['id'] = 'part1'
        with self.assertRaisesRegex(ValueError, 'unique id'):
            self.pack([self.item])

    def test_full_song_tab_uses_the_song_grid_without_a_clip_bundle(self):
        bar = ['rest', [[5, 2], [4, 4]], None, 'mute', [6, 0], None, 'rest', None]
        clip = dict(id='study', title='Study', bars=1, tabPitch=1, startBeat=1, tab=[bar])
        grid = [0, .08, .56, 1, 1.45, 1.98]
        self.item.update(grid=grid, clips=[clip])
        page = self.pack([self.item]).read_text()
        song = json.JSONDecoder().raw_decode(page.split('const SONGS=')[1])[0]['demo']
        practice = song['clips']['study']
        self.assertEqual(practice['tab'], [bar])
        self.assertEqual(practice['tabBeats'], grid[1:])
        self.assertEqual(practice['tabPitch'], 1)
        self.assertEqual(practice['start'], .08)
        self.assertAlmostEqual(practice['duration'], 1.90)
        self.assertEqual([f.name for f in (self.out / 'audio').iterdir()], ['demo-full.js'])

    def test_tab_clock_and_file_backed_tabs(self):
        bar = [[3, 4]] + [None] * 15
        clip = dict(id='line', title='Line', bars=1, tab=[bar])
        data = tab_metadata(dict(clip, startBeat=2), dict(duration=4, bpm=120, origin=.1))
        self.assertEqual(data['tabBeats'], [1.1, 1.6, 2.1, 2.6, 3.1])
        self.item.update(clips=[dict(clip, start=0, mix='full.wav')])
        page = self.pack([self.item]).read_text()
        old = json.JSONDecoder().raw_decode(page.split('const SONGS=')[1])[0]['demo']['clips']['line']
        self.assertEqual(old['duration'], 2)
        self.assertEqual(old['tab'], [bar])
        self.assertTrue((self.out / 'audio' / 'demo-line.js').exists())

    def test_bad_tab_notes_and_ranges(self):
        clip = dict(title='Exercise', startBeat=0, bars=1, tab=[[[1, 4]] + [None] * 7])
        song = dict(bpm=120, duration=2)
        for note in (None, [], [0, 0], [1, 25], [1, True], [2, 1.5], [[5, 1], [5, 2]], 42):
            with self.subTest(note=note), self.assertRaises(ValueError):
                tab_metadata(dict(clip, tab=[[note] + [None] * 7]), song)
        for change in (dict(startBeat=-1), dict(startBeat=1), dict(bars=0), dict(tabPitch=13),
                       dict(tab=[[[1, 2]]]), dict(tab=[]), dict(bars=2.5)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                tab_metadata(dict(clip, **change), song)
        with self.assertRaisesRegex(ValueError, 'grid'):
            tab_metadata(clip, dict(song, grid=[0, .5, 1, 1.5]))

    def test_multi_part_tab_with_shared_clock_and_tool_options(self):
        parts = dict(one=dict(label='Left'), two=dict(label='Right'))
        left = dict(tab=[[[5, 3], None, 'mute', 'rest', [5, 5], None, None, None]])
        right = dict(tab=[[[1, 5], dict(note=[1, 7], link='hammer'),
                           dict(note=[1, 5], link='pull'), dict(note=[1, 9], link='slide'),
                           dict(note=[1, 12], bend=2, release=True)] + [None] * 11])
        clip = dict(id='study', title='Study', bars=1, startBeat=0,
                    tabs=dict(one=left, two=right), focus='two')
        self.item.update(tabParts=parts, clips=[clip],
                         guitars=dict(first=dict(label='A', file='full.wav'),
                                      second=dict(label='B', file='full.wav')))
        page = self.pack([self.item]).read_text()
        data = json.JSONDecoder().raw_decode(page.split('const SONGS=')[1])[0]['demo']
        self.assertEqual(data['clips']['study']['focus'], 'two')
        self.assertEqual(data['clips']['study']['tabs'], clip['tabs'])
        self.assertEqual(data['clips']['study']['tabBeats'], [0, .5, 1, 1.5, 2])
        self.assertEqual(data['audioKey'], 'demo-full-ab')
        self.assertEqual([p.name for p in (self.out / 'audio').iterdir()], ['demo-full-ab.js'])
        parts['one']['tracks'] = dict(missing='left')
        with self.assertRaisesRegex(ValueError, 'Unknown track'):
            self.pack([self.item])

    def test_reject_bad_techniques_and_part_references(self):
        song = dict(bpm=120, duration=2, tabParts={'one': dict(label='Lead')})
        clip = dict(title='Study', bars=1, startBeat=0)
        for note in [dict(note=[1, 4], link='pull'), dict(note=[2, 4], link='slide'),
                     dict(note=[1, 1], link='hammer'), dict(note=[1, 3], link='slide'),
                     dict(note=[1, 4], mark='unknown'), dict(note=[1, 3], bend=True),
                     dict(note=[1, 3], bend=0), dict(note=[1, 3], release=True),
                     dict(note=[[1, 3], [2, 3]], bend=1), dict(note=[3, 4], typo=True)]:
            with self.subTest(note=note), self.assertRaises(ValueError):
                tab_metadata(dict(clip, tab=[[[1, 3], note] + [None] * 6]), song)
        score = dict(tab=[['rest'] + [None] * 7])
        for fields in [dict(tabs={}), dict(tabs={'left': score}),
                       dict(tabs={'one': score}, focus='two'),
                       dict(tabs={'one': score}, tab=score['tab'])]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                tab_metadata(dict(clip, **fields), song)

    def test_invalid_markers(self):
        for times in ([1, 1], [0.5, 0.25], [-1], [2]):
            self.item['sections'] = [dict(label='Cue', start=t) for t in times]
            with self.assertRaisesRegex(ValueError, 'marker'):
                self.pack([self.item])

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
