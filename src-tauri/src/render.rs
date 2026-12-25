use crate::library::Source;
use anyhow::{ensure, Result};
use serde::Deserialize;
use signalsmith_stretch::Stretch;
use std::{
    f64::consts::TAU,
    io::{BufReader, BufWriter, Read, Seek, Write},
    path::Path,
};

pub const RATE: usize = 44_100;
pub const BLOCK: usize = 256;
pub type Stereo = [f32; 2];

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub playing: bool,
    pub seek: Option<f64>,
    pub rate: f64,
    pub pitch: i8,
    pub start: f64,
    pub end: f64,
    pub gains: Vec<f32>,
    pub volume: f32,
    pub muted: bool,
    pub click: bool,
    pub click_volume: f32,
    pub beat: usize,
    pub count_in: usize,
    pub bpm: f64,
    pub fixed_grid: bool,
}

impl Config {
    pub fn validate(&self, source: &Source) -> Result<()> {
        ensure!(
            (20.0..=360.0).contains(&self.bpm) && self.count_in <= 2,
            "Invalid BPM or count-in"
        );
        ensure!(
            self.gains.len() == source.tracks.len() && self.gains.iter().all(|g| g.abs() <= 8.0),
            "Invalid mix"
        );
        ensure!(
            (0.25..=1.5).contains(&self.rate) && (-12..=12).contains(&self.pitch),
            "Invalid speed or pitch"
        );
        ensure!(
            self.start >= 0.0
                && self.end >= self.start
                && self.end <= source.duration() + 1.0 / RATE as f64,
            "Invalid loop"
        );
        Ok(())
    }

    pub fn changed_clock(&self, next: &Config) -> bool {
        next.seek.is_some()
            || self.rate != next.rate
            || self.pitch != next.pitch
            || self.start != next.start
            || self.end != next.end
    }

    pub fn click_at(&self, grid: &[f64], t: f64) -> f32 {
        if !self.click {
            return 0.0;
        }
        if self.fixed_grid {
            let beat = t * self.bpm / 60.0;
            return self.tick(beat as usize, beat.fract() * 60.0 / self.bpm / self.rate);
        }
        let Some(i) = grid.partition_point(|&beat| beat <= t).checked_sub(1) else {
            return 0.0;
        };
        self.tick(i, (t - grid[i]) / self.rate)
    }

    pub fn tick(&self, i: usize, age: f64) -> f32 {
        if age > 0.052 || (self.beat != 0 && i % 4 + 1 != self.beat) {
            return 0.0;
        }
        let (frequency, gain) = if i.is_multiple_of(4) {
            (1650.0, 0.62)
        } else {
            (1120.0, 0.46)
        };
        let phase = frequency * TAU * age;
        self.click_volume
            * (gain * (-110.0 * age).exp() * (phase.sin() + 0.24 * (phase * 1.48).sin())) as f32
    }
}

impl Source {
    pub fn duration(&self) -> f64 {
        self.tracks[0].len() as f64 / RATE as f64
    }
}

// Use an integer output counter. Round the accumulated input, not each block's ratio.
pub struct Renderer {
    stretch: Option<Stretch>,
    first: i64,
    width: i64,
    origin: i64,
    consumed: i64,
    produced: i64,
    gains: Vec<f32>,
}

impl Renderer {
    pub fn new(source: &Source, cfg: &Config, at: f64) -> Self {
        let first = frames(cfg.start);
        let width = frames(cfg.end) - first;
        let origin = frames(at);
        let mut s = Self {
            stretch: None,
            first,
            width,
            origin,
            consumed: 0,
            produced: 0,
            gains: cfg.gains.clone(),
        };
        if cfg.rate != 1.0 || cfg.pitch != 0 {
            let mut dsp = Stretch::new(2, 4234, 1058);
            dsp.set_transpose_factor_semitones(cfg.pitch as f32, None);
            // Feed context on both sides of the cue so the first audible sample is at the playhead.
            let warmup = (dsp.input_latency() as f64 / cfg.rate).ceil() as usize
                + dsp.output_latency()
                + 2 * BLOCK;
            let blocks = warmup.div_ceil(BLOCK);
            s.produced = -((blocks * BLOCK) as i64);
            s.consumed = (s.produced as f64 * cfg.rate).round() as i64;
            s.origin += dsp.input_latency() as i64
                + (dsp.output_latency() as f64 * cfg.rate).round() as i64;
            s.stretch = Some(dsp);
            for _ in 0..blocks {
                s.render(source, cfg);
            }
        }
        s
    }

    pub fn render(&mut self, source: &Source, cfg: &Config) -> [Stereo; BLOCK] {
        self.produced += BLOCK as i64;
        let next = (self.produced as f64 * cfg.rate).round() as i64;
        let size = (next - self.consumed) as usize;
        let mut input = [[0.0; 2]; BLOCK * 3 / 2];
        let pos = self.origin + self.consumed;
        for ((track, prev), &gain) in source.tracks.iter().zip(&mut self.gains).zip(&cfg.gains) {
            if gain == 0.0 && *prev == 0.0 {
                continue;
            }
            let step = (gain - *prev) / size as f32;
            for (i, sample) in input[..size].iter_mut().enumerate() {
                let mut index = pos + i as i64;
                if self.width > 0 {
                    index = self.first + (index - self.first).rem_euclid(self.width);
                }
                if let Some(&[l, r]) = track.get(index as usize) {
                    let scale = (*prev + step * i as f32) / 32768.0;
                    sample[0] += l as f32 * scale;
                    sample[1] += r as f32 * scale;
                }
            }
            *prev = gain;
        }
        self.consumed = next;
        let mut out = [[0.0; 2]; BLOCK];
        if let Some(stretch) = &mut self.stretch {
            stretch.process(input[..size].as_flattened(), out.as_flattened_mut());
        } else {
            out.copy_from_slice(&input[..BLOCK]);
        }
        out
    }
}

fn frames(t: f64) -> i64 {
    (t * RATE as f64).round() as i64
}

pub fn export(source: &Source, mut cfg: Config, start: f64, end: f64, path: &Path) -> Result<()> {
    ensure!(
        start >= 0.0 && end <= source.duration() + 1.0 / RATE as f64 && frames(end) > frames(start),
        "Invalid export range"
    );
    let count = ((frames(end) - frames(start)) as f64 / cfg.rate).round() as usize;
    ensure!(
        count <= (u32::MAX as usize - 68) / 6,
        "Choose a shorter range for WAV export"
    );
    let wrap = start > 0.0 || end < source.duration() || cfg.end > cfg.start;
    cfg.start = if wrap { start } else { 0.0 };
    cfg.end = if wrap { end } else { 0.0 };
    let mut renderer = Renderer::new(source, &cfg, start);
    let mut scratch = BufWriter::new(tempfile::tempfile()?);
    let mut peak = 0.0f32;
    for offset in (0..count).step_by(BLOCK) {
        let block = renderer.render(source, &cfg);
        for (i, frame) in block[..(count - offset).min(BLOCK)].iter().enumerate() {
            let edge = (offset + i).min(count - 1 - offset - i).min(96);
            let fade = (0.5 - 0.5 * (TAU * edge as f64 / 192.0).cos()) as f32;
            for &value in frame {
                let sample = value * fade;
                peak = peak.max(sample.abs());
                scratch.write_all(&sample.to_le_bytes())?;
            }
        }
    }
    scratch.rewind()?;
    let mut input = BufReader::new(scratch.into_inner()?);
    let gain = 8_388_607.0 * (0.965 / peak).min(1.0);
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE as u32,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    let temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    let mut wav = hound::WavWriter::new(BufWriter::new(temp.as_file()), spec)?;
    for _ in 0..count * 2 {
        let mut bytes = [0; 4];
        input.read_exact(&mut bytes)?;
        wav.write_sample((f32::from_le_bytes(bytes) * gain).round() as i32)?;
    }
    wav.finalize()?;
    temp.persist(path)?;
    Ok(())
}
