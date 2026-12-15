"""A self-contained integration test using generated tones and no network."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
import wave

import numpy as np

from tools.mix import beat_grid, mix, RATE, write_wav
from tools.pack import pack


def pcm(path):
    with wave.open(str(path), 'rb') as audio:
        return np.frombuffer(audio.readframes(audio.getnframes()), '<i2').astype(float)


class SessionTest(unittest.TestCase):
    def test_anchors(self):
        grid = beat_grid({'bars': 4, 'bpm': 120, 'anchors': [[3, 15]]})
        self.assertEqual(len(grid), 17)
        self.assertAlmostEqual(grid[4], 2.0075)
        self.assertAlmostEqual(grid[8], 4.015)
        self.assertEqual(grid[-1], 8)

    def test_local_playback_bundle(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            config = root/'session.json'
            out = root/'mix'
            tones = {'band': 110, 'voice': 220, 'rhythm': 330, 'solo': 440}
            tracks = {}
            for bus, hz in tones.items():
                t = np.arange(4*RATE)/RATE
                mono = .1*np.sin(t*2*np.pi*hz)
                write_wav(root/(bus+'.wav'), np.column_stack([mono, mono]))
                tracks[bus] = [{'file': bus+'.wav'}]
            config.write_text(json.dumps({
                'title': 'Test </script>', 'artist': '', 'bpm': 120, 'bars': 1,
                'cut': {'at': 1, 'bars': 1}, 'tracks': tracks,
            }))
            mix(config, out, root)
            for file, expected in [('practice', {110, 220, 440}), ('no-guitar', {110, 220})]:
                samples = pcm(out/(file+'.wav'))[::2]
                self.assertEqual(len(samples), 2*RATE)
                spectrum = np.abs(np.fft.rfft(samples))
                found = {hz for hz in tones.values() if spectrum[hz*2] > spectrum.max()*.1}
                self.assertEqual(found, expected)
            pack(out, root, 'Mix')
            page = (root/'Mix.html').read_text(encoding='utf-8')
            self.assertIn('<html lang="en">', page)
            self.assertNotIn('Test </script>', page)
            self.assertNotIn('<script src=', page)
            content = json.loads((root/'Mix.practice').read_text(encoding='utf-8'))
            self.assertEqual(set(content['audio']), set(tones))
            self.assertEqual(content['duration'], 2)
            self.assertEqual(content['sections'], [{'bar': 1, 'label': 'Full song'}])
            subprocess.run(['sh', 'tools/export.sh', out, root, 'Mix', '0'], check=True)
            self.assertTrue((root/'Mix-practice.mp3').stat().st_size > 1000)


if __name__ == '__main__':
    unittest.main()
