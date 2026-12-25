use anyhow::{anyhow, ensure, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use hound::{SampleFormat, WavSpec, WavWriter};
use ringbuf::{
    traits::{Consumer, Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::{
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{
            AtomicBool, AtomicU32, AtomicU64,
            Ordering::{Acquire, Relaxed, Release},
        },
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const RATE: u32 = 44_100;

pub fn inputs() -> Result<Vec<String>> {
    Ok(cpal::default_host()
        .input_devices()?
        .filter_map(|d| d.name().ok())
        .filter(|s| !s.is_empty())
        .collect())
}

// CoreAudio requests access when the input unit starts. Don't start playback
// while the prompt is open, or treat a denied, silent stream as a working mic.
#[cfg(target_os = "macos")]
fn check_access() -> Result<()> {
    use std::ffi::{c_char, c_void};
    type Id = *const c_void;
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        static AVMediaTypeAudio: Id;
    }
    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Id;
        fn objc_msgSend(class: Id, selector: Id, media: Id) -> isize;
    }
    let start = Instant::now();
    loop {
        let status = unsafe {
            objc_msgSend(
                objc_getClass(c"AVCaptureDevice".as_ptr()),
                sel_registerName(c"authorizationStatusForMediaType:".as_ptr()),
                AVMediaTypeAudio,
            )
        };
        match status {
            3 => return Ok(()),
            0 if start.elapsed() < Duration::from_secs(90) => thread::sleep(Duration::from_millis(50)),
            _ => anyhow::bail!("Allow microphone access in System Settings → Privacy & Security → Microphone, then retry."),
        }
    }
}

struct State {
    clock: Instant,
    start_ns: AtomicU64,
    frames: AtomicU64,
    peak: AtomicU32,
    running: AtomicBool,
    ready: AtomicBool,
    input_done: AtomicBool,
    input_ns: AtomicU64,
}

impl State {
    fn stop(&self) {
        self.running.store(false, Release);
    }

    fn disconnect(&self) {
        self.stop();
        self.input_done.store(true, Release);
    }
}

pub struct Tap {
    state: Arc<State>,
    backing: HeapProd<[f32; 2]>,
    frames: u64,
    limit: u64,
}

impl Tap {
    pub fn push(&mut self, backing: [f32; 2]) -> bool {
        if !self.state.running.load(Acquire) {
            return false;
        }
        if self.frames == 0 {
            self.state
                .start_ns
                .store(self.state.clock.elapsed().as_nanos() as u64, Release);
        }
        if self.backing.try_push(backing).is_err() {
            self.state.stop();
            return false;
        }
        self.frames += 1;
        self.state.frames.store(self.frames, Release);
        if self.frames == self.limit {
            self.state.stop();
            return false;
        }
        true
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        self.state.stop();
    }
}

pub struct Take {
    state: Arc<State>,
    stream: cpal::Stream,
    writer: Option<JoinHandle<Result<Recording>>>,
    folder: PathBuf,
}

impl Take {
    pub fn start(device: &str, seconds: u32, folder: &Path) -> Result<(Self, Tap)> {
        let device = cpal::default_host()
            .input_devices()?
            .find(|d| d.name().as_deref().ok() == Some(device))
            .context("Selected audio input is no longer connected")?;
        let config = device.default_input_config()?.config();
        let rate = config.sample_rate.0;
        let channels = config.channels as usize;
        ensure!(rate > 0 && channels > 0, "Invalid audio input format");
        let parent = folder.parent().context("Missing take directory")?;
        fs::create_dir_all(parent)?;
        let recording = Recording {
            guitar: tempfile::tempfile_in(parent)?,
            backing: tempfile::tempfile_in(parent)?,
            rate: rate as f64,
            frames: 0,
            peak: 0.0,
        };
        let state = Arc::new(State {
            clock: Instant::now(),
            start_ns: 0.into(),
            frames: 0.into(),
            peak: 0.into(),
            running: true.into(),
            ready: false.into(),
            input_done: false.into(),
            input_ns: 0.into(),
        });
        let (backing, output) = HeapRb::new(RATE as usize * 2).split();
        let mic = Arc::new(HeapRb::new(rate as usize * 2));
        // CPAL's device-disconnect listener can retain a paused input stream.
        let ring = Arc::downgrade(&mic);
        let input = HeapCons::new(mic);
        let capture = Arc::downgrade(&state);
        let errors = capture.clone();
        let mut first = true;
        let stream = device.build_input_stream(
            &config,
            move |samples: &[f32], _| {
                let Some(capture) = capture.upgrade() else {
                    return;
                };
                let start = capture.start_ns.load(Acquire);
                if start == 0 {
                    capture.ready.store(true, Release);
                    return;
                }
                if capture.input_done.load(Acquire) {
                    return;
                }
                let ns = capture.clock.elapsed().as_nanos() as u64 - start;
                let Some(ring) = ring.upgrade() else { return };
                let mut producer = HeapProd::new(ring);
                let frames = samples.chunks_exact(channels);
                // The first buffer can straddle the first playing output frame.
                let skip = if first {
                    first = false;
                    frames
                        .len()
                        .saturating_sub((ns as f64 * rate as f64 / 1e9).round() as usize)
                } else {
                    0
                };
                let mut peak = 0.0f32;
                for frame in frames.skip(skip) {
                    peak = peak.max(frame[0].abs());
                    if producer.try_push(frame[0]).is_err() {
                        capture.disconnect();
                        return;
                    }
                }
                capture.peak.fetch_max(peak.to_bits(), Relaxed);
                capture.input_ns.store(ns, Relaxed);
                if !capture.running.load(Acquire)
                    && ns as f64 * RATE as f64 >= capture.frames.load(Acquire) as f64 * 1e9
                {
                    capture.input_done.store(true, Release);
                }
            },
            move |_| {
                if let Some(state) = errors.upgrade() {
                    state.disconnect();
                }
            },
            None,
        )?;
        let mut take = Take {
            state: state.clone(),
            stream,
            writer: None,
            folder: folder.to_owned(),
        };
        take.stream.play()?;
        #[cfg(target_os = "macos")]
        check_access()?;
        let armed = Instant::now();
        while !state.ready.load(Acquire) {
            ensure!(
                state.running.load(Acquire) && armed.elapsed() < Duration::from_secs(3),
                "Audio input unavailable"
            );
            thread::sleep(Duration::from_millis(5));
        }
        ensure!(state.running.load(Acquire), "Audio input disconnected");
        let worker = state.clone();
        take.writer = Some(thread::Builder::new().spawn(move || {
            let result = recording.write(&worker, input, output);
            worker.stop();
            result
        })?);
        // The stereo 24-bit WAVs must fit in RIFF's 32-bit length field.
        let max_frames = (u32::MAX as u64 - 68) / 6;
        let limit = if seconds == 0 {
            max_frames
        } else {
            max_frames.min(seconds as u64 * RATE as u64)
        };
        Ok((
            take,
            Tap {
                state,
                backing,
                frames: 0,
                limit,
            },
        ))
    }

    pub fn status(&self) -> (bool, f64, f32) {
        (
            self.state.running.load(Acquire),
            self.state.frames.load(Acquire) as f64 / RATE as f64,
            f32::from_bits(self.state.peak.swap(0, Relaxed)),
        )
    }

    pub fn finish(mut self) -> Result<PathBuf> {
        self.state.stop();
        let recording = self
            .writer
            .take()
            .unwrap()
            .join()
            .map_err(|_| anyhow!("Recording writer stopped"))??;
        let folder = self.folder.clone();
        drop(self);
        recording.export(&folder)?;
        Ok(folder)
    }
}

impl Drop for Take {
    fn drop(&mut self) {
        self.state.disconnect();
        let _ = self.stream.pause();
    }
}

struct Recording {
    guitar: File,
    backing: File,
    rate: f64,
    frames: u64,
    peak: f32,
}

impl Recording {
    fn write(
        mut self,
        state: &State,
        mut input: HeapCons<f32>,
        mut output: HeapCons<[f32; 2]>,
    ) -> Result<Self> {
        let mut guitar = BufWriter::new(&mut self.guitar);
        let mut backing = BufWriter::new(&mut self.backing);
        let mut samples = 0u64;
        let mut stopped = None;
        loop {
            let done = state.input_done.load(Acquire);
            let frames = state.frames.load(Acquire);
            while self.frames < frames {
                let [l, r] = output.try_pop().unwrap();
                self.peak = self.peak.max(l.abs()).max(r.abs());
                backing.write_all(&l.to_le_bytes())?;
                backing.write_all(&r.to_le_bytes())?;
                self.frames += 1;
            }
            while let Some(sample) = input.try_pop() {
                guitar.write_all(&sample.to_le_bytes())?;
                samples += 1;
            }
            let last_input = state.start_ns.load(Acquire) + state.input_ns.load(Relaxed);
            if done
                || (frames > 0
                    && state.clock.elapsed().as_nanos() as u64 > last_input + 1_000_000_000)
            {
                break;
            }
            if !state.running.load(Acquire)
                && stopped.get_or_insert_with(Instant::now).elapsed() > Duration::from_millis(250)
            {
                break;
            }
            thread::sleep(Duration::from_millis(4));
        }
        ensure!(
            self.frames != 0 && samples != 0,
            "No audio captured. Check the input and try again."
        );
        guitar.flush()?;
        backing.flush()?;
        drop((guitar, backing));
        // Correct long-take drift between independent USB and output clocks.
        let elapsed = state.input_ns.load(Relaxed) as f64 / 1e9;
        let measured = samples as f64 / elapsed;
        if elapsed > 10.0 && (measured / self.rate - 1.0).abs() < 0.001 {
            self.rate = measured;
        }
        Ok(self)
    }

    fn export(mut self, folder: &Path) -> Result<()> {
        let staging = tempfile::tempdir_in(folder.parent().unwrap())?;
        let wav = |name, channels| {
            WavWriter::create(
                staging.path().join(name),
                WavSpec {
                    channels,
                    sample_rate: RATE,
                    bits_per_sample: 24,
                    sample_format: SampleFormat::Int,
                },
            )
        };
        let mut guitar = wav("Guitar.wav", 1)?;
        let mut backing = wav("Backing.wav", 2)?;
        let mut mix = wav("Mix.wav", 2)?;
        self.guitar.rewind()?;
        self.backing.rewind()?;
        let mut g = BufReader::new(self.guitar);
        let mut b = BufReader::new(self.backing);
        let gain = if self.peak > 1.0 {
            0.98 / self.peak
        } else {
            1.0
        };
        let mut previous = read_sample(&mut g)?;
        let mut next = read_sample(&mut g)?;
        let mut phase = 0.0;
        for _ in 0..self.frames {
            while phase >= 1.0 {
                previous = next;
                next = read_sample(&mut g)?;
                phase -= 1.0;
            }
            let input = previous + (next - previous) * phase as f32;
            phase += self.rate / RATE as f64;
            guitar.write_sample(pcm24(input))?;
            for _ in 0..2 {
                let signal = read_sample(&mut b)? * gain;
                backing.write_sample(pcm24(signal))?;
                mix.write_sample(pcm24(0.61 * input + 0.385 * signal))?;
            }
        }
        guitar.finalize()?;
        backing.finalize()?;
        mix.finalize()?;
        fs::rename(staging.path(), folder)?;
        Ok(())
    }
}

fn read_sample(reader: &mut BufReader<File>) -> Result<f32> {
    let mut bytes = [0; 4];
    match reader.read_exact(&mut bytes) {
        Ok(()) => Ok(f32::from_le_bytes(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(0.0),
        Err(e) => Err(e.into()),
    }
}

fn pcm24(sample: f32) -> i32 {
    (sample.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32
}
