#[path = "decode.rs"]
mod decode;

use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use decode::{Pcm, RATE};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

pub struct Library {
    pub songs: Value,
    files: HashMap<String, PathBuf>,
    session: Option<PathBuf>,
}

pub struct Source {
    pub tracks: Vec<Pcm>,
    pub grid: Vec<f64>,
}

fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .with_context(|| format!("Missing {key}"))
}

fn identifier(s: &str) -> Result<&str> {
    ensure!(
        s.starts_with(|c: char| c.is_ascii_lowercase())
            && s.bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_'),
        "Invalid identifier: {s}"
    );
    Ok(s)
}

fn list<'a>(v: &'a Value, key: &str) -> Result<&'a [Value]> {
    match v.get(key) {
        None => Ok(&[]),
        Some(items) => items
            .as_array()
            .map(Vec::as_slice)
            .with_context(|| format!("Expected an array for {key}")),
    }
}

fn fields(v: &Value, keys: &[&str]) -> Value {
    let mut out = json!({});
    for &key in keys {
        if let Some(value) = v.get(key) {
            out[key] = value.clone();
        }
    }
    out
}

fn cover(root: &Path, spec: &Value, color: &str) -> Result<String> {
    let (kind, data) = if let Some(image) = spec["image"].as_str() {
        let path = root.join(image);
        let kind = match path
            .extension()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .to_str()
        {
            Some("jpeg" | "jpg") => "jpeg",
            Some("png") => "png",
            Some("webp") => "webp",
            _ => bail!("Choose a JPEG, PNG or WebP cover"),
        };
        (
            kind,
            fs::read(&path).with_context(|| path.display().to_string())?,
        )
    } else {
        ("svg+xml", format!(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><path fill="{color}" d="M0 0h400v400H0z"/><g fill="#191919" stroke="#ffffff28"><circle cx="200" cy="200" r="164"/><circle cx="200" cy="200" r="145"/><circle cx="200" cy="200" r="127"/><circle cx="200" cy="200" r="109"/><circle cx="200" cy="200" r="91"/><circle cx="200" cy="200" r="52" fill="#ff2946"/><circle cx="200" cy="200" r="7"/></g></svg>"##).into_bytes())
    };
    Ok(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(data)
    ))
}

fn metadata(root: &Path, spec: &Value) -> Result<Value> {
    text(spec, "title")?;
    let bpm = spec["bpm"].as_f64().context("Missing BPM")?;
    ensure!((20.0..=360.0).contains(&bpm), "Invalid BPM");
    let pitch = spec
        .get("pitch")
        .unwrap_or(&json!(0))
        .as_i64()
        .context("Expected whole semitones")?;
    ensure!((-12..=12).contains(&pitch), "Invalid pitch");
    let color = spec["color"].as_str().unwrap_or("#36536a");
    ensure!(
        color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid cover color"
    );
    for key in ["url", "artSource"] {
        if spec.get(key).is_some() {
            ensure!(
                text(spec, key)?.starts_with("https://"),
                "Credits must use HTTPS"
            );
        }
    }
    let mut song = fields(
        spec,
        &[
            "title",
            "artist",
            "bpm",
            "keyNames",
            "url",
            "source",
            "artSource",
            "notes",
        ],
    );
    if song.get("artist").is_none() {
        song["artist"] = json!("");
    }
    song["pitch"] = json!(pitch);
    song["color"] = json!(color);
    song["cover"] = json!(cover(root, spec, color)?);
    song["clips"] = json!({});
    song["methods"] = json!({});
    song["sets"] = json!({});
    song["tabParts"] = spec.get("tabParts").cloned().unwrap_or_else(|| json!({}));
    song["sections"] = json!([]);
    Ok(song)
}

fn seconds(n: usize) -> f64 {
    n as f64 / RATE as f64
}
fn frames(t: f64) -> usize {
    (t * RATE as f64).round() as usize
}

fn grid(part: &Value, bpm: f64) -> Result<Vec<f64>> {
    let duration = part["duration"].as_f64().context("Missing duration")?;
    let origin = part["origin"].as_f64().unwrap_or(0.0);
    ensure!(
        (0.0..duration).contains(&origin),
        "Beat origin outside track"
    );
    if let Some(times) = part.get("grid") {
        let beats: Vec<f64> = serde_json::from_value(times.clone())?;
        ensure!(
            !beats.is_empty() && beats[0] >= 0.0 && beats.windows(2).all(|p| p[0] < p[1]),
            "Expected increasing beat times in seconds"
        );
        return Ok(beats);
    }
    let step = 60.0 / bpm;
    Ok((0..)
        .map(|i| origin + i as f64 * step)
        .take_while(|&t| t < duration)
        .collect())
}

fn sections(song: &mut Value, markers: &[Value]) -> Result<()> {
    let mut previous = -1.0;
    let mut result = Vec::new();
    for marker in markers {
        let start = marker["start"].as_f64().context("Missing section start")?;
        ensure!(
            start > previous && start >= 0.0 && start < song["duration"].as_f64().unwrap(),
            "Sections must be in order within the song"
        );
        text(marker, "label")?;
        result.push(fields(marker, &["start", "label"]));
        previous = start;
    }
    song["sections"] = Value::Array(result);
    Ok(())
}

fn tab_metadata(clip: &Value, song: &Value, data: &mut Value) -> Result<()> {
    let bars = clip["bars"]
        .as_u64()
        .filter(|&n| n > 0)
        .context("Invalid tab bar count")?;
    let pitch = clip
        .get("tabPitch")
        .unwrap_or(&json!(0))
        .as_i64()
        .context("Invalid tab pitch")?;
    ensure!((-12..=12).contains(&pitch), "Invalid tab pitch");
    data["tabPitch"] = json!(pitch);
    let check = |score: &Value| -> Result<()> {
        let pattern = list(score, "tab")?;
        ensure!(
            !pattern.is_empty() && bars % pattern.len() as u64 == 0,
            "Invalid tab repeats"
        );
        let slots = pattern[0].as_array().context("Expected a bar")?.len();
        ensure!(matches!(slots, 8 | 16), "Use 8 or 16 slots per bar");
        for bar in pattern {
            let row = bar.as_array().context("Expected a bar")?;
            ensure!(row.len() == slots && !row[0].is_null(), "Invalid tab bar");
            for slot in row {
                if slot.is_null() || slot == "rest" || slot == "mute" {
                    continue;
                }
                let note = slot.get("note").unwrap_or(slot);
                let chord = if note[0].is_array() {
                    note.as_array().unwrap().as_slice()
                } else {
                    std::slice::from_ref(note)
                };
                let mut used = [false; 7];
                for pair in chord {
                    let string = pair[0]
                        .as_u64()
                        .filter(|s| (1..=6).contains(s))
                        .context("Invalid string")? as usize;
                    ensure!(
                        !used[string]
                            && pair.as_array().unwrap().len() == 2
                            && matches!(pair[1].as_u64(), Some(0..=24)),
                        "Invalid tab note"
                    );
                    used[string] = true;
                }
            }
        }
        Ok(())
    };
    if let Some(tabs) = clip.get("tabs") {
        ensure!(
            clip.get("tab").is_none() && clip.get("startBeat").is_some(),
            "Multi-part tabs require startBeat"
        );
        let scores = tabs.as_object().context("Invalid tabs")?;
        let first = scores.keys().next().context("Missing score")?;
        for (key, score) in scores {
            ensure!(
                song["tabParts"].get(key).is_some(),
                "Unknown tab part {key}"
            );
            check(score)?;
        }
        let focus = clip["focus"].as_str().unwrap_or(first);
        ensure!(scores.contains_key(focus), "Unknown focus part");
        data["focus"] = json!(focus);
    } else {
        check(clip)?;
    }
    Ok(())
}

fn practice(path: &Path) -> Result<Value> {
    let session: Value = serde_json::from_slice(&fs::read(path)?)?;
    let mut spec = fields(&session, &["title", "artist", "bpm", "notes", "pitch"]);
    if let Some(pitch) = session["pitch"].as_object() {
        let shift = session["pitch"]["semitones"].as_i64().unwrap_or(1);
        spec["pitch"] = json!(if session["pitch"]["initial"] == true {
            shift
        } else {
            0
        });
        for (key, offset) in [("original", 0), ("target", shift)] {
            if let Some(name) = pitch.get(key) {
                spec["keyNames"][offset.to_string()] = name.clone();
            }
        }
    }
    let mut song = metadata(path.parent().unwrap(), &spec)?;
    let duration = session["duration"]
        .as_f64()
        .context("Missing session duration")?;
    ensure!(
        frames(duration) > 0 && duration <= 3600.0,
        "Invalid session duration"
    );
    song["duration"] = json!(duration);
    song["grid"] = session["grid"].clone();
    let beats = grid(&song, song["bpm"].as_f64().unwrap())?;
    ensure!(
        beats[0] == 0.0 && (beats.last().unwrap() - duration).abs() < 0.01,
        "Invalid session beat grid"
    );
    let mut markers = Vec::new();
    for marker in list(&session, "sections")? {
        let bar = marker["bar"].as_u64().context("Missing section bar")? as usize;
        let pickup = marker["pickup"].as_u64().unwrap_or(0) as usize;
        ensure!(
            bar > 0 && bar <= beats.len() && pickup <= 1 && (bar > 1 || pickup == 0),
            "Invalid section bar"
        );
        let time = beats
            .get((bar - 1) * 4 - pickup)
            .context("Section exceeds session length")?;
        markers.push(json!({"start":time, "label":marker["label"]}));
    }
    sections(&mut song, &markers)?;
    let audio = session["audio"]
        .as_object()
        .context("Missing session audio")?;
    let buses: Vec<&str> = match session.get("buses") {
        Some(items) => items
            .as_array()
            .context("Invalid buses")?
            .iter()
            .map(|s| s.as_str().context("Invalid bus name"))
            .collect::<Result<_>>()?,
        None => audio.keys().map(String::as_str).collect(),
    };
    ensure!(
        !buses.is_empty() && buses.len() == audio.len(),
        "Invalid session buses"
    );
    let mut tracks = Vec::new();
    for (i, &id) in buses.iter().enumerate() {
        ensure!(!buses[..i].contains(&id), "Duplicate session bus");
        let (label, role) = match id {
            "band" => ("Band", "other"),
            "voice" => ("Vocals", "voice"),
            "rhythm" => ("Rhythm guitar", "rhythm"),
            "solo" => ("Guitar solo", "lead"),
            _ => bail!("Unknown session bus: {id}"),
        };
        let bus = text(&session["audio"], id)?;
        tracks.push(json!({"id":id, "label":label, "role":role, "muted":id=="rhythm", "detail":"",
            "file":format!("practice-set-buses-{id}"), "peaks":decode::peaks(path, id, Some(bus), frames(duration))?}));
    }
    song["sets"]["buses"] = json!({"label":"Session tracks", "hint":"", "tracks":tracks});
    Ok(song)
}

impl Library {
    pub fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize()?;
        let root = path.parent().context("Choose a local file")?;
        ensure!(path.is_file(), "Choose a local file");
        let mut library = Self {
            songs: json!({}),
            files: HashMap::new(),
            session: None,
        };
        match path
            .extension()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .to_str()
        {
            Some("json") => {
                let manifest: Value = serde_json::from_slice(&fs::read(&path)?)?;
                let songs = list(&manifest, "songs")?;
                ensure!(!songs.is_empty(), "Add at least one song");
                for spec in songs {
                    let id = identifier(text(spec, "id")?)?;
                    ensure!(library.songs.get(id).is_none(), "Duplicate song: {id}");
                    let song = library
                        .song(root, id, spec)
                        .with_context(|| format!("Song {id}"))?;
                    library.songs[id] = song;
                }
            }
            Some("practice") => {
                library.songs["practice"] = practice(&path)?;
                library.session = Some(path);
            }
            _ => {
                let spec = json!({"title": path.file_stem().unwrap_or_default().to_string_lossy(), "bpm":120, "mix":path});
                library.songs["audio"] = library.song(root, "audio", &spec)?;
            }
        }
        Ok(library)
    }

    fn bundle(&mut self, root: &Path, key: &str, spec: &Value, data: &mut Value) -> Result<usize> {
        let mix = root.join(text(spec, "mix")?);
        let length = decode::length(&mix)?;
        ensure!(length > 0, "Empty recording");
        self.files.insert(format!("{key}-mix"), mix);
        let mut methods = json!({});
        if let Some(guitars) = spec.get("guitars") {
            for (name, item) in guitars
                .as_object()
                .context("Expected a map of guitar methods")?
            {
                ensure!(identifier(name)? != "mix", "Reserved method name: mix");
                let path = root.join(text(item, "file")?);
                ensure!(
                    decode::length(&path)? == length,
                    "{key}: {name} must match the mix length"
                );
                self.files.insert(format!("{key}-{name}"), path);
                methods[name] = json!(text(item, "label")?);
            }
        }
        if spec.get("preferred").is_some() {
            ensure!(
                methods.get(text(spec, "preferred")?).is_some(),
                "Unknown preferred method"
            );
        }
        for key in [
            "title",
            "hint",
            "preferred",
            "origin",
            "grid",
            "bars",
            "start",
        ] {
            if let Some(value) = spec.get(key) {
                data[key] = value.clone();
            }
        }
        if methods.as_object().unwrap().len() > 1 {
            data["audioKey"] = json!(format!("{key}-ab"));
        }
        data["duration"] = json!(seconds(length));
        data["peaks"] = json!(decode::peaks(
            &self.files[&format!("{key}-mix")],
            "",
            None,
            length
        )?);
        data["methods"] = methods;
        Ok(length)
    }

    fn song(&mut self, root: &Path, id: &str, spec: &Value) -> Result<Value> {
        let mut song = metadata(root, spec)?;
        let length = self.bundle(root, &format!("{id}-full"), spec, &mut song)?;
        let bpm = song["bpm"].as_f64().unwrap();
        let beats = grid(&song, bpm)?;
        for group in list(spec, "sets")? {
            let set = identifier(text(group, "id")?)?;
            ensure!(song["sets"].get(set).is_none(), "Duplicate set: {set}");
            text(group, "label")?;
            if group.get("url").is_some() {
                ensure!(
                    text(group, "url")?.starts_with("https://"),
                    "Credits must use HTTPS"
                );
            }
            let mut bank = fields(group, &["label", "url", "source"]);
            bank["hint"] = json!(group["hint"].as_str().unwrap_or(""));
            let mut tracks = Vec::new();
            for item in list(group, "tracks")? {
                let name = identifier(text(item, "id")?)?;
                let slug = format!("{id}-set-{set}-{name}");
                let path = root.join(text(item, "file")?);
                ensure!(!self.files.contains_key(&slug), "Duplicate track: {slug}");
                let role = identifier(item["role"].as_str().unwrap_or("other"))?;
                let muted = match item.get("muted") {
                    Some(value) => value.as_bool().context("Expected boolean muted")?,
                    None => matches!(role, "guitar" | "lead" | "rhythm"),
                };
                tracks.push(
                    json!({"id":name, "file":slug, "label":text(item, "label")?, "role":role,
                    "muted":muted, "detail":item["detail"].as_str().unwrap_or(""),
                    "peaks":decode::peaks(&path, "", None, length)?}),
                );
                self.files.insert(slug, path);
            }
            ensure!(!tracks.is_empty(), "Empty track set: {set}");
            bank["tracks"] = Value::Array(tracks);
            song["sets"][set] = bank;
        }
        for (name, part) in song["tabParts"].as_object().context("Invalid tab parts")? {
            identifier(name)?;
            text(part, "label")?;
            if let Some(mapping) = part.get("tracks") {
                for (set, track) in mapping.as_object().context("Invalid tab track mapping")? {
                    ensure!(
                        list(&song["sets"][set], "tracks")?
                            .iter()
                            .any(|t| t["id"] == *track),
                        "Unknown track for tab part {name}"
                    );
                }
            }
        }
        sections(&mut song, list(spec, "sections")?)?;
        for clip in list(spec, "clips")? {
            let cid = identifier(text(clip, "id")?)?;
            text(clip, "title")?;
            ensure!(
                cid != "full" && song["clips"].get(cid).is_none(),
                "Invalid or duplicate clip: {cid}"
            );
            let mut data = fields(clip, &["title", "bars", "tab", "tabs"]);
            let has_tab = clip.get("tab").is_some() || clip.get("tabs").is_some();
            if has_tab {
                tab_metadata(clip, &song, &mut data)?;
            }
            if has_tab && clip.get("startBeat").is_some() {
                let first = clip["startBeat"].as_u64().context("Invalid startBeat")? as usize;
                let bars = clip["bars"].as_u64().context("Invalid bars")? as usize;
                let last = bars
                    .checked_mul(4)
                    .and_then(|n| first.checked_add(n))
                    .context("Invalid tab length")?;
                let times = if song.get("grid").is_some() {
                    beats
                        .get(first..=last)
                        .context("Beat grid does not cover tab")?
                        .to_vec()
                } else {
                    let step = 60.0 / bpm;
                    ensure!(
                        beats[0] + last as f64 * step <= seconds(length + 1),
                        "Tab exceeds song length"
                    );
                    (first..=last).map(|i| beats[0] + i as f64 * step).collect()
                };
                data["start"] = json!(times[0]);
                data["duration"] = json!(times[times.len() - 1] - times[0]);
                data["tabBeats"] = json!(times);
            } else {
                self.bundle(root, &format!("{id}-{cid}"), clip, &mut data)?;
                grid(&data, bpm)?;
            }
            let start = data["start"].as_f64().context("Missing clip start")?;
            ensure!(
                start >= 0.0 && start + data["duration"].as_f64().unwrap() <= seconds(length + 1),
                "Clip {cid} exceeds song length"
            );
            song["clips"][cid] = data;
        }
        Ok(song)
    }

    pub fn load(&self, song: &str, part: &str, set: &str) -> Result<Source> {
        let full = self.songs.get(song).context("Unknown song")?;
        let passage = if part == "full" {
            full
        } else {
            full["clips"].get(part).context("Unknown clip")?
        };
        if let Some(beats) = passage["tabBeats"].as_array() {
            let mut source = self.load(song, "full", set)?;
            let start = passage["start"].as_f64().unwrap();
            let end = frames(start + passage["duration"].as_f64().unwrap());
            for track in &mut source.tracks {
                let range = frames(start)..end.min(track.len());
                ensure!(!range.is_empty(), "Empty tab passage");
                *track = Pcm::Short(track[range].to_vec());
            }
            source.grid = beats.iter().map(|t| t.as_f64().unwrap() - start).collect();
            return Ok(source);
        }
        let grid = grid(passage, full["bpm"].as_f64().unwrap())?;
        let length = frames(passage["duration"].as_f64().unwrap());
        let mut tracks = Vec::new();
        if let Some(path) = &self.session {
            ensure!(set.is_empty() || set == "buses", "Unknown track set");
            let data: Value = serde_json::from_slice(&fs::read(path)?)?;
            for track in list(&full["sets"]["buses"], "tracks")? {
                let bus = text(&data["audio"], text(track, "id")?)?;
                tracks.push(decode::load(path, Some(bus), length)?);
            }
            if set.is_empty() {
                let mut mix = vec![[0; 2]; length];
                for (i, frame) in mix.iter_mut().enumerate() {
                    for (c, value) in frame.iter_mut().enumerate() {
                        let sum: i32 = tracks.iter().map(|t| t[i][c] as i32).sum();
                        *value = sum.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                    }
                }
                tracks = vec![Pcm::Short(mix)];
            }
        } else {
            let key = format!("{song}-{part}");
            let read = |key: &str| {
                decode::load(self.files.get(key).context("Unknown track")?, None, length)
            };
            let bank = if set.is_empty() {
                None
            } else {
                Some(passage["sets"].get(set).context("Unknown track set")?)
            };
            if let Some(bank) = bank {
                for track in list(bank, "tracks")? {
                    tracks.push(read(text(track, "file")?)?);
                }
            } else {
                tracks.push(read(&format!("{key}-mix"))?);
                for name in passage["methods"].as_object().unwrap().keys() {
                    tracks.push(read(&format!("{key}-{name}"))?);
                }
            }
        }
        Ok(Source { tracks, grid })
    }
}
