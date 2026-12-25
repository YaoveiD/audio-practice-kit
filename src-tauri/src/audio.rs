use crate::{
    library::Source,
    record::{Take, Tap},
    render::{Config, Renderer, Stereo, BLOCK, RATE},
};
use anyhow::{ensure, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use ringbuf::{
    traits::{Consumer, Observer, Producer, Split},
    HeapProd, HeapRb,
};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        atomic::{
            AtomicBool, AtomicU64,
            Ordering::{Acquire, Release},
        },
        Arc,
    },
};

#[derive(Serialize)]
pub struct Status {
    position: f64,
    playing: bool,
    error: Option<String>,
    recording: bool,
    seconds: f64,
    peak: f32,
}

struct Frame {
    generation: u64,
    position: f64,
    backing: Option<Stereo>,
    monitor: Stereo,
    last: bool,
}

#[derive(Default)]
struct Clock {
    generation: AtomicU64,
    position: AtomicU64,
    stopped: AtomicBool,
    failed: AtomicBool,
}

struct Output {
    stream: cpal::Stream,
    clock: Arc<Clock>,
    queue: HeapProd<Frame>,
    renderer: Renderer,
    cursor: f64,
    drained: bool,
    lead: usize,
    interval: f64,
}

impl Output {
    fn open(source: &Source, cfg: &Config, position: f64, mut tap: Option<Tap>) -> Result<Self> {
        let device = cpal::default_host()
            .default_output_device()
            .context("No audio output device")?;
        // CoreAudio converts the client format to the hardware rate, including 48 kHz devices.
        let format = cpal::StreamConfig {
            channels: 2,
            sample_rate: cpal::SampleRate(RATE as u32),
            buffer_size: cpal::BufferSize::Default,
        };
        let (queue, mut rx) = HeapRb::<Frame>::new(12 * BLOCK).split();
        let clock = Arc::new(Clock::default());
        clock.position.store(position.to_bits(), Release);
        let callback = clock.clone();
        let errors = clock.clone();
        let renderer = Renderer::new(source, cfg, position);
        let stream = device.build_output_stream(
            &format,
            move |samples: &mut [f32], _| {
                samples.fill(0.0);
                if callback.stopped.load(Acquire) {
                    return;
                }
                for pair in samples.chunks_exact_mut(2) {
                    let frame = loop {
                        let Some(frame) = rx.try_pop() else { return };
                        if frame.generation == callback.generation.load(Acquire) {
                            break frame;
                        }
                    };
                    pair.copy_from_slice(&frame.monitor);
                    callback.position.store(frame.position.to_bits(), Release);
                    if tap
                        .as_mut()
                        .zip(frame.backing)
                        .is_some_and(|(t, backing)| !t.push(backing))
                        || frame.last
                    {
                        callback.stopped.store(true, Release);
                        break;
                    }
                }
            },
            move |_| {
                errors.failed.store(true, Release);
                errors.stopped.store(true, Release);
            },
            None,
        )?;
        stream.play()?;
        let interval = RATE as f64 * 60.0 / cfg.bpm / cfg.rate;
        Ok(Self {
            stream,
            clock,
            queue,
            renderer,
            cursor: position * RATE as f64,
            drained: false,
            lead: (interval * (cfg.count_in * 4) as f64).round() as usize,
            interval,
        })
    }

    fn position(&self) -> f64 {
        f64::from_bits(self.clock.position.load(Acquire))
    }

    fn reset(&mut self, source: &Source, cfg: &Config, position: f64) {
        self.clock.generation.fetch_add(1, Release);
        self.clock.position.store(position.to_bits(), Release);
        self.cursor = position * RATE as f64;
        self.drained = false;
        self.lead = 0;
        self.renderer = Renderer::new(source, cfg, position);
    }

    fn fill(&mut self, source: &Source, cfg: &Config) {
        let generation = self.clock.generation.load(Acquire);
        let (a, b) = (
            (cfg.start * RATE as f64).round(),
            (cfg.end * RATE as f64).round(),
        );
        let length = source.tracks[0].len() as f64;
        while self.lead > 0 && self.queue.vacant_len() > 0 {
            let remaining = self.lead as f64 / self.interval;
            let age = (remaining.ceil() - remaining) * self.interval / RATE as f64;
            let tick = cfg.tick(8 - remaining.ceil().min(8.0) as usize, age) * cfg.volume;
            let _ = self.queue.try_push(Frame {
                generation,
                position: self.cursor / RATE as f64,
                backing: None,
                monitor: [tick; 2],
                last: false,
            });
            self.lead -= 1;
        }
        while !self.drained && self.queue.vacant_len() >= BLOCK {
            for mut backing in self.renderer.render(source, cfg) {
                if cfg.muted {
                    backing = [0.0; 2];
                }
                let click = cfg.click_at(&source.grid, self.cursor / RATE as f64);
                let monitor = backing.map(|v| ((v + click) * cfg.volume).clamp(-1.0, 1.0));
                self.cursor += cfg.rate;
                if b > a && self.cursor >= b {
                    self.cursor = a + (self.cursor - a) % (b - a);
                }
                self.drained = self.cursor >= length;
                let _ = self.queue.try_push(Frame {
                    generation,
                    position: self.cursor.min(length) / RATE as f64,
                    backing: Some(backing),
                    monitor,
                    last: self.drained,
                });
                if self.drained {
                    break;
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Player {
    pub source: Option<Arc<Source>>,
    pub config: Option<Config>,
    output: Option<Output>,
    position: f64,
    error: Option<String>,
    take: Option<Take>,
    tap: Option<Tap>,
}

impl Player {
    pub fn playing(&self) -> bool {
        self.output.is_some()
    }
    pub fn recording(&self) -> bool {
        self.take.is_some()
    }

    pub fn pump(&mut self) {
        if let Some(output) = &mut self.output {
            if output.clock.stopped.load(Acquire) {
                if output.clock.failed.load(Acquire) {
                    self.error =
                        Some("Audio output disconnected. Reconnect and press Play.".into());
                }
                self.pause();
            } else {
                output.fill(self.source.as_ref().unwrap(), self.config.as_ref().unwrap());
            }
        }
    }

    pub fn status(&mut self) -> Status {
        let (recording, seconds, peak) = self.take.as_ref().map(Take::status).unwrap_or_default();
        Status {
            position: self.output.as_ref().map_or(self.position, Output::position),
            playing: self.playing(),
            error: self.error.take(),
            recording,
            seconds,
            peak,
        }
    }

    fn pause(&mut self) {
        if let Some(output) = self.output.take() {
            let _ = output.stream.pause();
            self.position = output.position();
        }
    }

    pub fn control(&mut self, cfg: Config) -> Result<()> {
        let source = self.source.clone().context("Open audio first")?;
        cfg.validate(&source)?;
        if !cfg.playing {
            self.pause();
        }
        let mut at = cfg
            .seek
            .unwrap_or_else(|| self.output.as_ref().map_or(self.position, Output::position))
            .clamp(0.0, source.duration());
        if cfg.playing {
            if cfg.end > cfg.start && (at < cfg.start || at >= cfg.end) {
                at = cfg.start;
            }
            if at >= source.duration() {
                at = 0.0;
            }
            if let Some(output) = &mut self.output {
                if self.config.as_ref().unwrap().changed_clock(&cfg) {
                    output.reset(&source, &cfg, at);
                }
            } else {
                match Output::open(&source, &cfg, at, self.tap.take()) {
                    Ok(out) => self.output = Some(out),
                    Err(e) => {
                        self.take = None;
                        return Err(e);
                    }
                }
            }
        }
        self.position = at;
        self.config = Some(cfg);
        self.pump();
        Ok(())
    }

    pub fn record(&mut self, device: &str, seconds: u32, folder: PathBuf) -> Result<()> {
        ensure!(
            !self.playing() && !self.recording() && self.source.is_some(),
            "Pause playback before recording"
        );
        let (take, tap) = Take::start(device, seconds, &folder)?;
        self.take = Some(take);
        self.tap = Some(tap);
        Ok(())
    }

    pub fn finish(&mut self) -> Result<PathBuf> {
        self.pause();
        self.tap = None;
        self.take.take().context("No active recording")?.finish()
    }
}
