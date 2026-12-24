# Audio Practice Kit

Soundcheck is an offline practice player for musicians. Slow down a passage without changing its key, loop a few bars, or mute the rhythm guitar and play the part yourself. The player decodes audio in your browser and keeps your recordings on your device.

The repository includes the player, mixing tools, and an example session. Bring your own audio.

![Soundcheck looping an eight-bar chorus at 75% speed, with synchronized guitar tab and fretboard above the four-track mixer](docs/soundcheck.png)

## Build a multitrack library

Open the offline mixer in Chrome. Choose **Songs** or press **/** to open the collapsible library. Search by song or artist and choose a recording. The menu next to the song title switches between track sets, the earlier mix and comparison clips. The single-session mixer remains available at [index.html](index.html).

Copy [the library example](examples/library.json) to `local/library.json` and replace its entries with your own files. Paths are relative to that JSON file. Run the following command with Python 3.9+ and FFmpeg installed.

```sh
python3 tools/library.py local/library.json --out local/player
```

Open `local/player/Soundcheck.html` and keep the adjacent `audio/` directory with it. The player loads one song or passage at a time. Audio and covers are embedded in the generated files. Keep the output private. If you remove a song, rebuild into a fresh output folder to exclude its old audio files.

- Each entry needs `id`, `title`, `bpm` and `mix`. Use lowercase letters, digits and underscores for identifiers, starting with a letter. A ready-made backing track only needs the mix. Add `artist`, `image` (JPEG, PNG or WebP), `color` and a short `hint` as desired.
- For guitar removal, supply a full stereo mix and aligned guitar estimates in `guitars`. Use an id, display label and file for each estimate. Prepare these stems separately. Keep the gain, start time and sample count consistent. The packer converts local audio to stereo 44.1 kHz FLAC and checks that the lengths match.
- `origin` marks the first downbeat in seconds. For variable timing, use `grid` with ascending beat times in seconds. The first entry is a downbeat. `pitch` sets the initial shift in semitones, from −12 to +12.
- Optional `clips` can contain tab passages or pre-cut excerpts with their own audio, methods and local beat times. `start` displays the source position. Add `bars`, `hint` or a `preferred` method id if helpful. Include only the comparisons useful for that song.

### Mix individual parts

Add a `sets` array to a song when you have independent tracks. Each set needs an `id`, a `label` and a list of `tracks`. Each track needs an `id`, a `label` and a local `file`. The tracks should sum to the performance at unity gain. Supply an accompaniment without the isolated parts to avoid doubling them. All files must start together and match the full mix in samples after conversion to stereo 44.1 kHz.

- Use `role` to group parts for the presets. **No guitars** mutes every `rhythm`, `lead` and `guitar` lane. **Rhythm off** keeps lead lines. Assign the same role to as many takes as needed. Set `muted` on a track to override its startup state. Add `detail` for a tooltip.
- Add ordered `sections` with a `label` and a `start` in seconds. Click a section or waveform to seek. Drag across a waveform to loop. Each waveform shows relative levels within that track. The scale is independent of the fader.
- **M** mutes a track. **S** solos it even if it was muted. Shift-click **S** on other tracks to hear them together. Drag a fader to adjust its level or double-click for unity gain. **Reset** restores the starting mix. Faders stay with each song and set until you reload the page.
- Changing between full-length versions retains the playhead and marked range. One shared stretch processor handles the mix so the parts stay together at low speeds. The mixer uses 16-bit PCM for live playback and mixing to limit memory use. A large set can still take several seconds and hundreds of megabytes to load.

Prepare the stems before building. AI estimates may combine several takes or include other instruments. Use descriptive labels when the source is ambiguous and keep the original mix available for comparison.

### Follow a guitar tab

Choose **Show tab** on a full song. Pick a passage beside **Guitar tab**, click a note to seek, or select a loop for one bar, a repeated riff or the whole passage. The fretboard follows the current key. The guitar tracks can stay muted while the tab advances. The tab stays available when switching full-length track sets.

Add a tab to the song’s `clips` array as shown in [the library example](examples/library.json). A link such as `Soundcheck.html?song=rehearsal&clip=strum` selects the full song, opens the tab and seeks to the first beat without starting playback.

- `startBeat` is a zero-based beat index. The packer takes the timing from the song’s `grid`, or from `origin` and `bpm`. Include a grid beat at the end of the passage. This form reuses the full song and needs no extra audio file. Existing tab clips with `start` and `mix` still work.
- `bars` is the total number of 4/4 bars. Write one or more bars in `tab` using either 8 or 16 slots per bar. The pattern must repeat a whole number of times.
- Each slot can be a note `[string, fret]`, a chord such as `[[5, 3], [4, 5]]`, a muted stroke `"mute"`, a silence `"rest"`, or a hold `null`. Start each bar with an explicit attack or rest. String 1 is high E. Frets run from 0 to 24.
- `tabPitch` gives the semitone shift at which the written shapes match the backing. It defaults to 0. For a tune arranged a semitone above the source, set both the song’s `pitch` and the passage’s `tabPitch` to 1. The fretboard indicates octave adjustments when a shape would go out of range.

### Write a separate score for each guitar

Declare named `tabParts` on the song. Each part needs a label. Its optional `tracks` map connects a track set ID to a lane ID for **Solo part**. One written part can follow different lanes across editions. Add a `tabs` map to a beat-indexed clip and put a `tab` pattern and optional `hint` inside each part. The parts share the passage length and downbeat. They can have different repeat lengths and subdivisions. Choose a default part with `focus`. A deliberate rest is `["rest", null, null, null, null, null, null, null]`.

The [example duet](examples/library.json) shows the single-part and multi-part formats. Select a part to focus its fretboard, or choose **Show all** for aligned staves. Changing the view keeps the current mix, playhead and loop. **Solo part** explicitly solos the corresponding mixer lane. Choose **MusicXML** to download the visible parts for the entire passage in the current key, with repeats written out. The score uses standard guitar tuning and one tempo based on the current practice speed. It omits the recording's fine timing variations. MusicXML support for performance marks varies by editor.

- Wrap a note or chord in an object with `note` to add a technique. Use `"link": "slide"`, `"hammer"` or `"pull"` on the destination note. Connect two single notes on the same string in one bar. Holds between them are allowed.
- `{"note": [2, 8], "bend": 2, "release": true}` means bend the B string up a whole tone and return. Bend values are 1–4 semitones. A curved arrow shows the interval in tones.
- The optional `mark` accepts `pm`, `vibrato`, `ring`, `tap`, `accent`, `staccato`, `down` or `up`. Dead strokes, rests and palm-muted pitched notes are distinct.
- Link directly with `Soundcheck.html?song=rehearsal&clip=duo&part=lead&stack=1`. Add `&view=compare` to open the full-length separator comparison at the same passage.

### Compare guitar estimates

Put two or more aligned guitar estimates in the song’s `guitars` object to get **Compare tools** in the mixer. Each file must contain only the estimated guitar bus at the source gain. Use the same stereo master, sample rate and start time for all tools. Avoid independently normalizing the stems. The packer checks the sample count. Check clock offsets separately, especially for lossy formats. If the tool supplies a backing instead, subtract that aligned backing from the original to obtain its removed part.

**Compare tools** keeps the marked range, practice speed, pitch and score. **Back to tracks** restores the previous faders. Switching between the mixer and the comparison may require a fresh decode. Once the comparison loads, switching tools works against the same running audio clock. **Original** bypasses separation for a reference check.

**Backing** subtracts the selected guitar estimate from the mix before stretching. **Removed part** lets you check whether the estimate contains vocals or drums. Lower **Guitar removal** if you hear unwanted loss. Click a numbered method or use the **1–9** keys to switch estimates without restarting playback. Press **B**, **G** or **O** to switch listening modes.

The clock and waveform ruler use the source time, so a cue stays at the same position at any speed. Click the speed value for presets. To mark a passage anywhere in a full song, press **A–B** once at each boundary or use **[** and **]**. Press **Esc** to clear it. **Export WAV** saves the current mix, speed and pitch for the marked range, selected excerpt or entire song. The stereo 24-bit WAV omits the metronome and listening volume. The renderer adds a short edge fade and reduces peaks if needed. Extreme slowdowns use multiple offline passes and can sound different from the live preview.

## Start practicing

Download and unzip the repository, then open [index.html](index.html) in a recent version of Chrome. You can use the 4/4 metronome immediately. To add music, select **Import tracks**.

- **Open a saved session.** Choose a `.practice` file to load its tracks, waveform, beat grid, and sections together.
- **Load audio files.** Choose one or more tracks and enter the original BPM. The files should start on the same downbeat and have a steady tempo. For a single backing track, use **Band**.

Select **Load session**. Each track you supply gets its own mixer channel. To mute a specific instrument, you need a separate recording of that part. The player cannot isolate instruments from a finished mix.

### Playback controls

**Speed** ranges from 25% to 150% and preserves pitch. **Key** controls transposition separately. With manually imported tracks, you can switch between the original key and one semitone higher. A saved session can define a different interval.

Click the waveform to seek or choose a section to jump to it. Select **Loop** to repeat the current section. For a shorter passage, set **A** at the start and **B** at the end. A snaps back to the beat and B snaps forward. Selecting another section while looping moves the loop to that section.

**Count-in** adds one or two bars before playback. It works even when the metronome is off. Both use the metronome volume slider.

The library player has a **Click volume** slider and **Beats** choices for all four beats or one selected beat per bar. **Mute backing** silences the music bus while leaving the metronome audible, so it can be used as a click-only practice mode. The player output volume remains available in the footer.

| Action | Shortcut |
| --- | --- |
| Play or pause | Space |
| Move back or forward one bar | ← / → |
| Previous or next section | Shift + ← / → |
| Decrease or increase speed by 5% | − / + |
| Mark the loop start or end | A / B |
| Toggle the loop | L |
| Clear loop markers | Esc |
| Toggle the metronome | M |
| Mute or unmute rhythm guitar | G |

## Build a portable player

The web player runs directly from the repository. To bundle it into one HTML file without audio, run the following command from the project root.

```sh
python3 tools/pack.py
```

Open `dist/Soundcheck.html` to use the bundled player. For a local HTTP preview, run `python3 -m http.server 8000 --bind 127.0.0.1` and visit [localhost:8000](http://localhost:8000). Remote hosting requires HTTPS for AudioWorklet.

## Build a session from local tracks

Mixing requires Python 3, NumPy, and FFmpeg with libmp3lame. To transpose exported MP3s, install the Rubber Band 3 or later command-line tool as well.

Copy [the example configuration](examples/rehearsal.json) to `local/session.json`. Put your recordings beside the configuration file and edit the filenames, tempo, bar count, and sections to match your song. Remove any track groups you do not use.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install numpy
.venv/bin/python tools/mix.py local/session.json --out build/session
python3 tools/pack.py --session build/session --out dist --name Rehearsal
sh tools/export.sh build/session dist Rehearsal 0
```

The last argument to `export.sh` sets the pitch shift in semitones. Use `0` for the original key or `1` to raise the mix by a semitone. This setting applies to the exported MP3s independently of the player's **Key** control.

| Output | Contents |
| --- | --- |
| `dist/Rehearsal.html` | Standalone player with all audio embedded |
| `dist/Rehearsal.practice` | Session file for **Import tracks** |
| `dist/Rehearsal-practice.mp3` | Backing mix without rhythm guitar |
| `dist/Rehearsal-no-guitar.mp3` | Backing mix without rhythm guitar or the guitar solo |

### Session settings

| Field | Meaning |
| --- | --- |
| `title`, `artist` | Song and performer displayed in the player |
| `bpm`, `bars` | Original tempo and final length in 4/4 bars, after edits |
| `tracks` | Any nonempty combination of `band`, `voice`, `rhythm`, and `solo`. Each group mixes one or more files into a single channel. Short tracks are padded with silence at the end. |
| `file`, `gain`, `highpass`, `room` | File path relative to the configuration, linear gain, high-pass cutoff in Hz, and early reflection level. Only `file` is required for each track. |
| `sections` | Ordered section names and starting bars, beginning at bar 1. Set `pickup` to `1` to enter one beat early and keep the loop length in whole bars. |
| `pitch` | Set `semitones` from −12 to +12 and `initial` to enable the shift on load. Customize the button labels with `original` and `target`. |
| `start`, `fade` | Seconds to skip at the beginning of the recording and seconds to fade out at the end |
| `cut` | Optional edit. Set `at` to the time in the source recording in seconds, `bars` to the number of bars to remove, and `crossfade` to the transition length in seconds. |
| `anchors` | Optional pairs of bar number and timing offset in milliseconds. For example, `[[5, 12], [9, -8]]` moves bar 5 later by 12 ms and bar 9 earlier by 8 ms. The mixer interpolates between points and keeps both ends fixed. |
| `notes`, `sources` | Paragraphs and source links for **Track info**. Each link is a pair containing a label and an HTTPS URL. |

Git ignores `local/`, `build/`, and `dist/`. Both session files and bundled session pages contain the recordings. To host the empty player, publish only `index.html`, `src/`, and `vendor/`.

## Record guitar with the library player

Connect your guitar interface over USB and monitor directly through the amp. Open the generated `Soundcheck.html` in Chrome. Select the song, playhead or A–B range, speed, key and backing mix before you start.

1. Open **Record**. This pauses playback. If prompted, choose **Allow input access** to reveal device names. This brief permission check saves no audio.
2. Choose the physical guitar input, such as **Spark MINI USB**. Select a timer or **Manual**, then press **Start recording**. The player starts from the playhead. The bar under **Stop** shows input activity.
3. Press **Stop** or pause to finish early. Recording also ends when the song ends, the timer expires, the input disconnects, or you switch sources. A–B repeats are recorded continuously. Each take is limited to ten minutes.
4. Audition **Mix**, **Guitar** or **Backing**. Use the **Save WAV** links to download the files you want. Multiple takes can be compared in the same tab. Closing or refreshing the page clears them. **Discard take** releases a take without deleting downloaded files.

Both tracks use the same audio clock and export as 24-bit PCM WAV at 44.1 kHz. Guitar uses the first input channel, with browser echo cancellation, automatic gain and noise suppression requested off. The browser never routes the live guitar back to your speakers.

The stereo backing follows the live mix, including backing mute, speed and pitch. The metronome, output limiter and listening volume stay out of the recording. If a peak exceeds full scale, Soundcheck lowers the whole backing by a single gain and shows the reduction in the take details. The stereo listening mix centers the guitar and lowers the backing by 4 dB relative to it.

Use a short test take to check levels and hardware delay before a session. USB and browser latency are not automatically compensated. If the input is missing, check microphone permissions, reconnect the device and reopen **Record**. Takes use about 40 MB per minute across the three files. Everything stays local.

## Run the tests

The JavaScript tests cover timing, count-ins, loops, stereo mixing and WAV rendering. The Python integration tests generate their own audio and exercise mixing, bundling, and MP3 export.

```sh
node --test test/*.test.js
.venv/bin/python -m unittest discover -s test
```

## Audio engine

The player uses [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) 1.3.2 for Web Audio. The bundled copy loads its worklet from a data URL so Chrome can open local files. See the MIT licenses for [Stretch](vendor/STRETCH-LICENSE.txt) and [Linear](vendor/LINEAR-LICENSE.txt).
