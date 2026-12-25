# Audio Practice Kit — Soundcheck

Soundcheck is an offline guitar practice and recording app for **macOS 13+** on Apple Silicon and Intel. Loop a difficult passage, slow it down without changing key, mute the part you want to play, then record yourself against the backing.

A single audio file is enough to start. Add your own stems, beat markers and guitar tabs for more control. Soundcheck uses local files and saves takes on your Mac. It does not separate instruments or transcribe songs automatically.

## Practice a passage

1. Click **Open library or audio** (`⌘O`). Choose a local audio file, a `.practice` session or a `library.json` collection. In a library, press `/` to search by song or artist. Use the menu beside the title to switch track sets or excerpts.
2. Press `Space` to play. Click a section or waveform to seek. Drag across a waveform to loop a passage, or press `[` at the start and `]` at the end. Press `L` to toggle repeat without losing the selection, or `Esc` to clear it.
3. Click the **Speed** value for presets or use the slider (25–150%). The pitch controls shift the backing independently by up to 12 semitones in either direction. Double-click the speed slider to return to 100%.
4. Press `M` for the metronome. In its settings, set **Count-in** to one or two bars and choose whether to hear every beat or just one beat per bar. For a standalone audio file, set **Source BPM** to the original tempo.
5. Choose **Export WAV** (`⌘E`) to save the selection, or the entire current song or excerpt if nothing is marked. The stereo WAV uses the current mix, speed and pitch, without the metronome or player volume adjustment.

Press `?` for all shortcuts. `←` and `→` seek five seconds; `−` and `+` adjust speed in five percentage-point steps.

### Make room for your guitar

The available controls depend on the audio you supply:

| Source | How to practice |
| --- | --- |
| Independent tracks (`sets`) | Choose **No guitars**, **Guitars only** or **Full mix**. When both rhythm and lead tracks exist, **Rhythm off** leaves the lead audible. |
| Full mix plus isolated guitar (`guitars`) | **Backing** subtracts the isolated guitar from the mix. Adjust **Guitar removal** if other instruments start to disappear. Use **Removed part** to hear what was subtracted and **Original** for reference. |
| Multiple guitar estimates | Open **Compare tools** and press `1`–`9` to switch estimates while the same passage plays. |

In the mixer, click **M** to mute a track or **S** to solo it. Shift-click **S** to add another solo. Double-click a fader to restore unity gain. **Reset** restores the track set's initial mix. Soundcheck remembers faders per song and track set.

The keyboard shortcuts `B`, `G` and `O` select backing, guitar and full mix respectively. The **M** button on a track affects only that track; the `M` key toggles the metronome.

### Follow a tab

For songs with tab passages, choose **Show tab** and select a passage. Click a beat to seek, or use **Bar**, **Riff** or **All bars** to loop a single measure, a repeating pattern or the whole passage. The fretboard follows the selected part and pitch. Stacked numbers form a chord, `×` marks a muted stroke and `–` marks a rest.

For multiple parts, **Show all** stacks the staves. Selecting a part changes the fretboard without changing the mix. **Solo part** isolates its mapped track. **MusicXML** exports the visible parts for the entire passage in the current key, with repeats written out and a single tempo based on practice speed.

## Record and review a take

1. Connect your guitar to the **first input channel** of your audio interface. Monitor through the interface or amp. Soundcheck records the input but does not route it back to your speakers.
2. Set the playhead, mix and loop. Click **Record** (`R`), choose **Guitar input** and set **Stop after** to a duration or **Manual**. If you just connected the interface, click **Refresh inputs**.
3. Click **Start recording**. Allow microphone access when macOS prompts you. If access was denied, enable Soundcheck in **System Settings → Privacy & Security → Microphone** and retry.
4. Press `R` to stop. Under **Saved takes**, choose a take and switch **Listen to** between the mix, guitar and backing. **Show in Finder** opens the take folder.

Each take gets its own folder under `~/Music/Soundcheck/Takes/` with three 24-bit, 44.1 kHz WAV files:

| File | Contents |
| --- | --- |
| `Guitar.wav` | Mono input from the selected device |
| `Backing.wav` | Stereo accompaniment as played, including loops and mix changes |
| `Mix.wav` | Stereo guitar and backing mix for review |

The count-in and metronome are for monitoring only. Use headphones to keep them out of a live microphone.

## Build a local library

Save the following as `local/library.json`, put your own `backing.wav` beside it and open the JSON file in Soundcheck. Paths are relative to the JSON file. The repository includes [a multitrack example](examples/library.json), but no audio.

```json
{
  "songs": [
    {
      "id": "rehearsal",
      "title": "Evening rehearsal",
      "bpm": 100,
      "mix": "backing.wav"
    }
  ]
}
```

Each song needs a unique `id`, `title`, `bpm` (20–360) and `mix`. Start identifiers with a lowercase letter and use only lowercase letters, digits and underscores. Add `artist`, `image` (JPEG, PNG or WebP) and an initial `pitch` in semitones as needed.

### Timing and tracks

- **Beats:** Set `origin` to the first downbeat in seconds. For a performance with tempo changes, supply `grid` as increasing beat times in seconds, starting on a downbeat. Add `sections` with a `label` and `start` in seconds for quick navigation.
- **Track sets:** Each `sets` entry has an `id`, `label` and `tracks` array. Each track needs an `id`, `label` and `file`. The roles `rhythm`, `lead` and `guitar` start muted by default; set `muted` to override. Use a backing stem that excludes the isolated parts to avoid doubling them.
- **Guitar estimates:** Map each method ID in `guitars` to a `label` and `file`. Use isolated guitar audio at its original gain, not a backing track. Set `preferred` to choose the initial method.
- **Alignment:** All stems and guitar estimates must start together and match the mix length after conversion to 44.1 kHz. Matching lengths do not guarantee alignment. Avoid trimming or normalizing tracks independently, especially when subtracting guitar.

### Tab passages

Add entries to `clips` with an `id`, `title`, zero-based `startBeat` and number of 4/4 `bars`. Beat-indexed tabs reuse the full song. A custom `grid` must include the beat immediately after the last bar. For a separately recorded excerpt, supply `start` in seconds and its own `mix` instead.

- **Pattern:** `tab` is an array of bars. Use 8 or 16 slots per bar, consistently within a part. The pattern must repeat a whole number of times across the passage.
- **Notes:** `[string, fret]` is a single note; `[[5, 3], [4, 5]]` is a chord. String 1 is high E. Frets run from 0 to 24. Use `"mute"`, `"rest"` or `null` for a dead stroke, silence or hold. A bar cannot start with a hold.
- **Techniques:** Wrap a note in an object, for example `{"note": [2, 7], "link": "slide"}`. Put `slide`, `hammer` or `pull` on the destination note. Use `bend` in semitones, `release` for the return and `mark` for articulations such as `pm` or `vibrato`.
- **Transposition:** `tabPitch` is the semitone shift at which the written shapes match the backing. It defaults to zero. Set both `pitch` and `tabPitch` to `1` to start one semitone above the source with the shapes as written.
- **Multiple parts:** Declare `tabParts` on the song. Each part has a `label` and an optional `tracks` map from track set ID to track ID for **Solo part**. In the clip, use `tabs` instead of `tab`, give each part its own pattern and set `focus` to the initial part. See `duo` in the [example library](examples/library.json).

## Architecture

Soundcheck uses **Tauri 2** to host a **React 19 + TypeScript** interface in WKWebView. **Zustand** holds practice settings and playback state. The interface sends commands and reads status over Tauri IPC. Live audio stays in Rust, so UI updates do not drive playback timing.

```mermaid
flowchart LR
    Files[Local audio] --> Decode[Decode and resample]
    Decode --> Mix[Mix tracks]
    Mix --> DSP[Time stretch and pitch shift]
    DSP --> Export[WAV export]
    DSP --> Monitor[Monitor mix]
    Click[Metronome and count-in] --> Monitor
    Monitor --> Output[CoreAudio output]
    DSP -->|Backing| Take[Take recorder]
    Input[CoreAudio input] -->|Guitar| Take
    Take --> WAV[Three WAV files]
```

| Module | Responsibility |
| --- | --- |
| [main.tsx](desktop/main.tsx), [Tab.tsx](desktop/Tab.tsx), [score.js](desktop/score.js) | Player controls, waveforms, mixer, recording UI, synchronized tab, fretboard and MusicXML. |
| [main.rs](src-tauri/src/main.rs) | Tauri commands, audio worker and SQLite storage for library settings and take history. |
| [library.rs](src-tauri/src/library.rs), [decode.rs](src-tauri/src/decode.rs) | Validate sessions, decode with Symphonia, resample to 44.1 kHz stereo and cache waveform peaks. Long tracks use memory-mapped temporary files. |
| [render.rs](src-tauri/src/render.rs) | Mix or subtract aligned tracks before a single Signalsmith Stretch pass. Playback and offline WAV export share the renderer. |
| [audio.rs](src-tauri/src/audio.rs), [record.rs](src-tauri/src/record.rs) | Drive playback through CPAL/CoreAudio, handle loops and clicks, and buffer input and backing for background recording with sample-rate conversion. |

SQLite lives at `~/Library/Application Support/com.audiopracticekit.soundcheck/studio.sqlite3`. It stores references to takes, not the audio itself. Back up the source files, library JSON and take folders separately.

## Development

Install Node.js 22.13+, stable Rust via rustup and Xcode Command Line Tools. From the repository root:

```sh
npm ci
npm run tauri dev
```

`npm test` runs the score and MusicXML tests. `npm run build` type-checks and bundles the frontend only. To build a native app for the current Mac:

```sh
npm run tauri -- build --bundles app
```

To build a universal app and DMG for both Apple Silicon and Intel:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run mac
```

Find the universal `.app` and `.dmg` in the `macos/` and `dmg/` subdirectories of `src-tauri/target/universal-apple-darwin/release/bundle/`. Open the DMG and drag **Soundcheck** to **Applications**. The default build is ad-hoc signed and not notarized.

Audio processing uses [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch). See the MIT licenses for [Stretch](vendor/STRETCH-LICENSE.txt) and [Linear](vendor/LINEAR-LICENSE.txt).
