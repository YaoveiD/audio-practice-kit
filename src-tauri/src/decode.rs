use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{Cursor, ErrorKind, Write},
    path::{Path, PathBuf},
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::CODEC_TYPE_MP3,
    errors::Error,
    formats::{FormatOptions, FormatReader},
    io::{MediaSource, MediaSourceStream},
    probe::Hint,
};
use symphonia::default::{get_codecs, get_probe};

pub(super) const RATE: usize = 44100;
type Frame = [i16; 2];

struct Reader {
    format: Box<dyn FormatReader>,
    rate: usize,
    length: Option<usize>,
}

impl Reader {
    fn new(input: Box<dyn MediaSource>, ext: &str) -> Result<Self> {
        let mut hint = Hint::new();
        hint.with_extension(ext);
        let stream = MediaSourceStream::new(input, Default::default());
        let opts = FormatOptions {
            enable_gapless: true,
            ..Default::default()
        };
        let format = get_probe()
            .format(&hint, stream, &opts, &Default::default())?
            .format;
        let params = &format
            .default_track()
            .context("No audio track")?
            .codec_params;
        let rate = params.sample_rate.context("Missing sample rate")? as usize;
        ensure!(rate > 0, "Invalid sample rate");
        // MP3 without a seek header can report an estimated rather than exact length.
        let length = params
            .n_frames
            .filter(|&n| n > 0 && (params.codec != CODEC_TYPE_MP3 || params.delay.is_some()))
            .map(|n| n as usize);
        Ok(Self {
            format,
            rate,
            length,
        })
    }

    fn file(path: &Path) -> Result<Self> {
        let file = File::open(path)?;
        ensure!(file.metadata()?.is_file(), "Expected a local audio file");
        Self::new(
            Box::new(file),
            path.extension().and_then(|s| s.to_str()).unwrap_or(""),
        )
    }

    fn decode(mut self, mut emit: impl FnMut(&[Frame])) -> Result<usize> {
        let track = self.format.default_track().unwrap();
        let id = track.id;
        let mut decoder = get_codecs().make(&track.codec_params, &Default::default())?;
        let mut length = 0;
        let mut resample_input = Vec::new();
        let mut mono = Vec::new();
        let mut buffer = None;
        loop {
            let packet = match self.format.next_packet() {
                Ok(packet) if packet.track_id() == id => packet,
                Ok(_) => continue,
                Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(e.into()),
            };
            let audio = decoder.decode(&packet)?;
            let spec = *audio.spec();
            let channels = spec.channels.count();
            ensure!((1..=2).contains(&channels), "Expected mono or stereo audio");
            ensure!(
                spec.rate as usize == self.rate,
                "Sample rate changed during playback"
            );
            let buf = buffer
                .get_or_insert_with(|| SampleBuffer::<i16>::new(audio.capacity() as u64, spec));
            if buf.capacity() < audio.frames() * channels {
                *buf = SampleBuffer::new(audio.capacity() as u64, spec);
            }
            buf.copy_interleaved_ref(audio);
            let block = if channels == 1 {
                mono.clear();
                mono.extend(buf.samples().iter().map(|&s| [s, s]));
                mono.as_slice()
            } else {
                buf.samples().as_chunks::<2>().0
            };
            length += block.len();
            if self.rate == RATE {
                emit(block);
            } else {
                resample_input.extend_from_slice(block);
            }
        }
        ensure!(length > 0, "Empty audio track");
        if let Some(expected) = self.length {
            ensure!(length == expected, "Incomplete audio track");
        }
        if self.rate != RATE {
            resample(&resample_input, self.rate, emit);
        }
        Ok(output_len(length, self.rate))
    }
}

fn output_len(length: usize, rate: usize) -> usize {
    (length * RATE + rate / 2) / rate
}

fn resample(input: &[Frame], rate: usize, mut emit: impl FnMut(&[Frame])) {
    // Cache fractional-delay filters; both channels use the same integer clock.
    const TAPS: usize = 48;
    const PHASES: usize = 512;
    let cutoff = (RATE as f64 / rate as f64).min(1.0);
    let filters: Vec<[f32; TAPS]> = (0..PHASES)
        .map(|phase| {
            let mut weights = std::array::from_fn(|i| {
                let x = i as f64 - (TAPS / 2 - 1) as f64 - phase as f64 / PHASES as f64;
                let angle = std::f64::consts::PI * x;
                let sinc = if x == 0.0 {
                    cutoff
                } else {
                    (angle * cutoff).sin() / angle
                };
                (sinc * (0.5 + 0.5 * (angle * 2.0 / TAPS as f64).cos())) as f32
            });
            let sum = weights.iter().sum::<f32>();
            for w in &mut weights {
                *w /= sum;
            }
            weights
        })
        .collect();
    let mut block = Vec::with_capacity(4096);
    for i in 0..output_len(input.len(), rate) {
        let pos = i * rate;
        let start = (pos / RATE).wrapping_sub(TAPS / 2 - 1);
        let weights = &filters[pos % RATE * PHASES / RATE];
        let mut l = 0.0;
        let mut r = 0.0;
        for (j, &w) in weights.iter().enumerate() {
            if let Some(&[a, b]) = input.get(start.wrapping_add(j)) {
                l += a as f32 * w;
                r += b as f32 * w;
            }
        }
        block.push([l.round() as i16, r.round() as i16]);
        if block.len() == block.capacity() {
            emit(&block);
            block.clear();
        }
    }
    if !block.is_empty() {
        emit(&block);
    }
}

pub(super) fn length(path: &Path) -> Result<usize> {
    let reader = Reader::file(path).with_context(|| path.display().to_string())?;
    match reader.length {
        Some(n) => Ok(output_len(n, reader.rate)),
        None => reader.decode(|_| {}),
    }
}

fn read(path: &Path, bus: Option<&str>, frames: usize, emit: impl FnMut(&[Frame])) -> Result<()> {
    let reader = match bus {
        Some(data) => Reader::new(Box::new(Cursor::new(STANDARD.decode(data)?)), "mp3"),
        None => Reader::file(path),
    };
    let actual = reader
        .and_then(|reader| reader.decode(emit))
        .with_context(|| path.display().to_string())?;
    ensure!(
        actual == frames,
        "{}: expected {frames} frames, got {actual}",
        path.display()
    );
    Ok(())
}

pub enum Pcm {
    Short(Vec<Frame>),
    Mapped(memmap2::Mmap),
}

impl std::ops::Deref for Pcm {
    type Target = [Frame];
    fn deref(&self) -> &[Frame] {
        match self {
            Self::Short(data) => data,
            Self::Mapped(data) => bytemuck::cast_slice(data),
        }
    }
}

pub(super) fn load(path: &Path, bus: Option<&str>, frames: usize) -> Result<Pcm> {
    if frames < RATE * 30 {
        let mut pcm = Vec::with_capacity(frames);
        read(path, bus, frames, |block| pcm.extend_from_slice(block))?;
        return Ok(Pcm::Short(pcm));
    }
    // An unlinked file gives long tracks random access without pinning the whole set in RAM.
    let mut file = tempfile::tempfile()?;
    let mut written = Ok(());
    read(path, bus, frames, |block| {
        if written.is_ok() {
            written = file.write_all(bytemuck::cast_slice(block));
        }
    })?;
    written?;
    // No other handle exists and the file is never modified after mapping.
    Ok(Pcm::Mapped(unsafe { memmap2::Mmap::map(&file)? }))
}

fn cache_file(path: &Path, bus: &str, frames: usize) -> Option<PathBuf> {
    let info = path.metadata().ok()?;
    let mut key = DefaultHasher::new();
    (path, bus, info.len(), info.modified().ok()?, frames).hash(&mut key);
    let dir = PathBuf::from(std::env::var_os("HOME")?)
        .join("Library/Caches/com.audiopracticekit.soundcheck/peaks-v1");
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{:016x}", key.finish())))
}

pub(super) fn peaks(path: &Path, id: &str, bus: Option<&str>, frames: usize) -> Result<Vec<u8>> {
    let size = frames.div_ceil(1200).max(64);
    let cache = cache_file(path, id, frames);
    if let Some(bytes) = cache.as_ref().and_then(|p| fs::read(p).ok()) {
        if bytes.len() == frames.div_ceil(size) {
            return Ok(bytes);
        }
    }
    let mut rms = Vec::with_capacity(frames.div_ceil(size));
    let mut sum = 0.0;
    let mut count = 0;
    let level = |sum: f64| (sum / (2 * size) as f64).sqrt() / 32768.0;
    read(path, bus, frames, |block| {
        for &[l, r] in block {
            let (l, r) = (l as f64, r as f64);
            sum += l * l + r * r;
            count += 1;
            if count == size {
                rms.push(level(sum));
                count = 0;
                sum = 0.0;
            }
        }
    })?;
    if count > 0 {
        rms.push(level(sum));
    }
    let mut sorted = rms.clone();
    sorted.sort_unstable_by(f64::total_cmp);
    let ceiling = sorted[(sorted.len() as f64 * 0.991) as usize].max(10f64.powf(-38.0 / 20.0));
    let peaks: Vec<u8> = rms
        .iter()
        .map(|v| (255.0 * (v / ceiling).powf(20.0 / 32.0)).round() as u8)
        .collect();
    if let Some(path) = cache {
        let _ = fs::write(path, &peaks);
    }
    Ok(peaks)
}
