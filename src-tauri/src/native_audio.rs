//! Native Rust Low-Latency SoundFont Synthesizer (`rustysynth` + `cpal`).
//!
//! Delivers 3–10 ms key-to-speaker latency directly on WASAPI (Windows) / CoreAudio (macOS)
//! without browser WebAudio or Chromium AudioWorklet buffering overhead.
//! Uses a non-blocking MPSC channel drained per audio callback so MIDI events never stall DSP.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{BufferSize, SampleFormat, Stream, StreamConfig};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::Serialize;

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub enum SynthCmd {
    NoteOn { ch: i32, key: i32, vel: i32, delay_ms: f32 },
    NoteOff { ch: i32, key: i32, delay_ms: f32 },
    Cc { ch: i32, cc: i32, val: i32, delay_ms: f32 },
    Program { ch: i32, program: i32 },
    AllNotesOff,
    MasterGain(f32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ImmediateSynthEvent {
    NoteOn { ch: i32, key: i32, vel: i32 },
    NoteOff { ch: i32, key: i32 },
    Cc { ch: i32, cc: i32, val: i32 },
    Program { ch: i32, program: i32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ScheduledEvent {
    frames_remaining: usize,
    seq: u64,
    event: ImmediateSynthEvent,
}

#[derive(Default)]
struct SampleScheduler {
    queue: Vec<ScheduledEvent>,
    next_seq: u64,
}

impl SampleScheduler {
    fn delay_ms_to_frames(delay_ms: f32, sample_rate: u32) -> usize {
        if !delay_ms.is_finite() || delay_ms <= 0.0 {
            return 0;
        }
        let clamped = delay_ms.min(2000.0);
        ((clamped / 1000.0) * (sample_rate.max(8000) as f32)).round() as usize
    }

    fn enqueue(&mut self, frames_remaining: usize, event: ImmediateSynthEvent) {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        self.queue.push(ScheduledEvent {
            frames_remaining,
            seq,
            event,
        });
    }

    fn clear(&mut self) {
        self.queue.clear();
    }

    /// Pop all events due within `[0, block_frames)` in chronological `(offset, seq)` order,
    /// and decrement remaining future events by `block_frames`.
    fn take_due_for_block(&mut self, block_frames: usize) -> Vec<ScheduledEvent> {
        let mut due = Vec::new();
        let mut future = Vec::with_capacity(self.queue.len());
        for mut item in self.queue.drain(..) {
            if item.frames_remaining < block_frames {
                due.push(item);
            } else {
                item.frames_remaining -= block_frames;
                future.push(item);
            }
        }
        self.queue = future;
        due.sort_by_key(|e| (e.frames_remaining, e.seq));
        due
    }
}

#[derive(Clone, Serialize)]
pub struct NativeAudioStatus {
    pub active: bool,
    pub device_name: Option<String>,
    pub soundfont_name: Option<String>,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub estimated_latency_ms: f32,
    pub error: Option<String>,
}

impl Default for NativeAudioStatus {
    fn default() -> Self {
        Self {
            active: false,
            device_name: None,
            soundfont_name: None,
            sample_rate: 44100,
            buffer_frames: 256,
            estimated_latency_ms: 0.0,
            error: None,
        }
    }
}

enum AudioThreadMsg {
    Stop,
}

struct AudioHandle {
    tx: Sender<SynthCmd>,
    ctrl_tx: Sender<AudioThreadMsg>,
}

pub struct NativeAudioState {
    handle: Mutex<Option<AudioHandle>>,
    status: Mutex<NativeAudioStatus>,
}

impl Default for NativeAudioState {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
            status: Mutex::new(NativeAudioStatus::default()),
        }
    }
}

impl NativeAudioState {
    pub fn list_devices(&self) -> Result<Vec<String>, String> {
        let host = cpal::default_host();
        let devices = host.output_devices().map_err(|e| e.to_string())?;
        let mut names = Vec::new();
        for dev in devices {
            if let Ok(name) = dev.name() {
                names.push(name);
            }
        }
        Ok(names)
    }

    pub fn get_status(&self) -> NativeAudioStatus {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn is_active(&self) -> bool {
        self.handle
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false)
    }

    pub fn send_cmd(&self, cmd: SynthCmd) {
        if let Ok(guard) = self.handle.lock() {
            if let Some(ref h) = *guard {
                let _ = h.tx.send(cmd);
            }
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.handle.lock() {
            if let Some(h) = guard.take() {
                let _ = h.tx.send(SynthCmd::AllNotesOff);
                let _ = h.ctrl_tx.send(AudioThreadMsg::Stop);
            }
        }
        if let Ok(mut st) = self.status.lock() {
            st.active = false;
            st.estimated_latency_ms = 0.0;
        }
    }

    pub fn start(
        &self,
        sf2_path: Option<String>,
        device_name: Option<String>,
    ) -> Result<NativeAudioStatus, String> {
        self.stop();

        let resolved_sf2 = resolve_sf2_path(sf2_path.as_deref())
            .ok_or_else(|| "No .sf2 SoundFont found. Choose a .sf2 file (e.g., SalamanderGrandPiano.sf2) to enable Native Rust Audio.".to_string())?;
        let sf_name = resolved_sf2
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("SoundFont.sf2")
            .to_string();

        let mut file = File::open(&resolved_sf2)
            .map_err(|e| format!("Failed to open SoundFont '{}': {e}", resolved_sf2.display()))?;
        let sound_font = Arc::new(
            SoundFont::new(&mut file)
                .map_err(|e| format!("Invalid .sf2 SoundFont (Note: Native Rust synth requires uncompressed .sf2): {e}"))?,
        );

        let (cmd_tx, cmd_rx) = mpsc::channel::<SynthCmd>();
        let (ctrl_tx, ctrl_rx) = mpsc::channel::<AudioThreadMsg>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<NativeAudioStatus, String>>();

        let sf_name_clone = sf_name.clone();
        std::thread::spawn(move || {
            let host = cpal::default_host();
            let device = if let Some(ref target) = device_name {
                host.output_devices()
                    .ok()
                    .and_then(|mut ds| ds.find(|d| d.name().ok().as_deref() == Some(target.as_str())))
                    .or_else(|| host.default_output_device())
            } else {
                host.default_output_device()
            };

            let Some(device) = device else {
                let _ = ready_tx.send(Err("No audio output device available.".to_string()));
                return;
            };
            let dev_name = device.name().unwrap_or_else(|_| "Default Output".to_string());

            let default_cfg = match device.default_output_config() {
                Ok(c) => c,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("Failed to query audio output config: {e}")));
                    return;
                }
            };

            let sample_rate = default_cfg.sample_rate().0;
            let channels = default_cfg.channels().max(2) as usize;
            let sample_format = default_cfg.sample_format();

            // Prefer low-latency fixed buffer (256 frames ~= 5.8ms @ 44.1kHz) with automatic default fallback
            let mut chosen_frames: u32 = 256;
            let mut stream_cfg: StreamConfig = default_cfg.clone().into();
            stream_cfg.buffer_size = BufferSize::Fixed(256);

            let mut synth_settings = SynthesizerSettings::new(sample_rate as i32);
            synth_settings.enable_reverb_and_chorus = true;
            let synth = match Synthesizer::new(&sound_font, &synth_settings) {
                Ok(s) => s,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("Failed to initialize RustySynth: {e}")));
                    return;
                }
            };

            let synth_state = Arc::new(Mutex::new((synth, 1.0f32, SampleScheduler::default())));
            let cmd_rx = Arc::new(Mutex::new(cmd_rx));

            let build_stream = |cfg: &StreamConfig| -> Result<Stream, cpal::BuildStreamError> {
                let ss = Arc::clone(&synth_state);
                let rx = Arc::clone(&cmd_rx);
                let err_fn = |err| {
                    let _ = err;
                };
                match sample_format {
                    SampleFormat::F32 => device.build_output_stream(
                        cfg,
                        move |data: &mut [f32], _| {
                            render_block_f32(data, channels, sample_rate, &ss, &rx);
                        },
                        err_fn,
                        None,
                    ),
                    SampleFormat::I16 => device.build_output_stream(
                        cfg,
                        move |data: &mut [i16], _| {
                            let frames = data.len() / channels;
                            let mut tmp = vec![0.0f32; frames * channels];
                            render_block_f32(&mut tmp, channels, sample_rate, &ss, &rx);
                            for (o, s) in data.iter_mut().zip(tmp.iter()) {
                                *o = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                            }
                        },
                        err_fn,
                        None,
                    ),
                    _ => device.build_output_stream(
                        cfg,
                        move |data: &mut [f32], _| {
                            render_block_f32(data, channels, sample_rate, &ss, &rx);
                        },
                        err_fn,
                        None,
                    ),
                }
            };

            let stream = match build_stream(&stream_cfg) {
                Ok(s) => s,
                Err(_) => {
                    chosen_frames = 512;
                    let mut fallback_cfg: StreamConfig = default_cfg.into();
                    fallback_cfg.buffer_size = BufferSize::Default;
                    match build_stream(&fallback_cfg) {
                        Ok(s) => s,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("Failed to open audio stream: {e}")));
                            return;
                        }
                    }
                }
            };

            if let Err(e) = stream.play() {
                let _ = ready_tx.send(Err(format!("Failed to start audio playback: {e}")));
                return;
            }

            let est_ms = ((chosen_frames as f32 / sample_rate as f32) * 1000.0 * 10.0).round() / 10.0;
            let status = NativeAudioStatus {
                active: true,
                device_name: Some(dev_name),
                soundfont_name: Some(sf_name_clone),
                sample_rate,
                buffer_frames: chosen_frames,
                estimated_latency_ms: est_ms,
                error: None,
            };
            let _ = ready_tx.send(Ok(status));

            // Keep stream alive on this dedicated thread until Stop arrives
            let _keep_alive = stream;
            let _ = ctrl_rx.recv();
        });

        let result = ready_rx
            .recv()
            .map_err(|_| "Audio worker terminated unexpectedly".to_string())??;

        if let Ok(mut guard) = self.handle.lock() {
            *guard = Some(AudioHandle {
                tx: cmd_tx,
                ctrl_tx,
            });
        }
        if let Ok(mut st) = self.status.lock() {
            *st = result.clone();
        }
        Ok(result)
    }
}

fn apply_immediate_event(synth: &mut Synthesizer, event: ImmediateSynthEvent) {
    match event {
        ImmediateSynthEvent::NoteOn { ch, key, vel } => synth.note_on(ch, key, vel),
        ImmediateSynthEvent::NoteOff { ch, key } => synth.note_off(ch, key),
        ImmediateSynthEvent::Cc { ch, cc, val } => synth.process_midi_message(ch, 0xB0, cc, val),
        ImmediateSynthEvent::Program { ch, program } => synth.process_midi_message(ch, 0xC0, program, 0),
    }
}

fn render_block_f32(
    data: &mut [f32],
    channels: usize,
    sample_rate: u32,
    synth_state: &Arc<Mutex<(Synthesizer, f32, SampleScheduler)>>,
    cmd_rx: &Arc<Mutex<mpsc::Receiver<SynthCmd>>>,
) {
    let frames = data.len() / channels.max(1);
    if frames == 0 {
        return;
    }

    let Ok(mut guard) = synth_state.try_lock() else {
        data.fill(0.0);
        return;
    };

    let (ref mut synth, ref mut gain_ref, ref mut scheduler) = *guard;

    if let Ok(rx) = cmd_rx.try_lock() {
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                SynthCmd::NoteOn { ch, key, vel, delay_ms } => {
                    let offset = SampleScheduler::delay_ms_to_frames(delay_ms, sample_rate);
                    scheduler.enqueue(offset, ImmediateSynthEvent::NoteOn { ch, key, vel });
                }
                SynthCmd::NoteOff { ch, key, delay_ms } => {
                    let offset = SampleScheduler::delay_ms_to_frames(delay_ms, sample_rate);
                    scheduler.enqueue(offset, ImmediateSynthEvent::NoteOff { ch, key });
                }
                SynthCmd::Cc { ch, cc, val, delay_ms } => {
                    let offset = SampleScheduler::delay_ms_to_frames(delay_ms, sample_rate);
                    scheduler.enqueue(offset, ImmediateSynthEvent::Cc { ch, cc, val });
                }
                SynthCmd::Program { ch, program } => {
                    scheduler.enqueue(0, ImmediateSynthEvent::Program { ch, program });
                }
                SynthCmd::AllNotesOff => {
                    scheduler.clear();
                    synth.note_off_all(false);
                }
                SynthCmd::MasterGain(g) => *gain_ref = g.clamp(0.0, 2.0),
            }
        }
    }

    let due_events = scheduler.take_due_for_block(frames);
    let mut left = vec![0.0f32; frames];
    let mut right = vec![0.0f32; frames];

    // Slice-render the block so scheduled playback notes fire at exact sample offsets
    // while live MIDI keystrokes (delay_ms = 0) still trigger immediately at sample 0.
    let mut cursor = 0usize;
    for item in due_events {
        let target = item.frames_remaining.min(frames);
        if target > cursor {
            synth.render(&mut left[cursor..target], &mut right[cursor..target]);
            cursor = target;
        }
        apply_immediate_event(synth, item.event);
    }
    if cursor < frames {
        synth.render(&mut left[cursor..frames], &mut right[cursor..frames]);
    }
    let gain = *gain_ref;

    for i in 0..frames {
        let l = (left[i] * gain).tanh();
        let r = (right[i] * gain).tanh();
        let base = i * channels;
        data[base] = l;
        if channels > 1 {
            data[base + 1] = r;
        }
        for c in 2..channels {
            data[base + c] = 0.0;
        }
    }
}

fn resolve_sf2_path(explicit: Option<&str>) -> Option<PathBuf> {
    if let Some(p) = explicit.filter(|s| !s.trim().is_empty()) {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    let home = {
        #[cfg(target_os = "windows")]
        {
            std::env::var_os("USERPROFILE").map(PathBuf::from)
        }
        #[cfg(not(target_os = "windows"))]
        {
            std::env::var_os("HOME").map(PathBuf::from)
        }
    }?;
    let sf_dir = home.join(".resona-studio").join("soundfonts");
    if let Ok(entries) = std::fs::read_dir(&sf_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("sf2"))
                .unwrap_or(false)
            {
                return Some(p);
            }
        }
    }
    let fallback = Path::new("SalamanderGrandPiano.sf2");
    if fallback.exists() {
        return Some(fallback.to_path_buf());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_scheduler_partitions_across_blocks_and_clears_on_all_notes_off() {
        let sr = 48_000u32;
        assert_eq!(SampleScheduler::delay_ms_to_frames(0.0, sr), 0);
        assert_eq!(SampleScheduler::delay_ms_to_frames(-5.0, sr), 0);
        assert_eq!(SampleScheduler::delay_ms_to_frames(10.0, sr), 480);

        let mut sched = SampleScheduler::default();
        sched.enqueue(
            300,
            ImmediateSynthEvent::NoteOn {
                ch: 0,
                key: 64,
                vel: 90,
            },
        );
        sched.enqueue(
            120,
            ImmediateSynthEvent::NoteOn {
                ch: 0,
                key: 60,
                vel: 100,
            },
        );
        sched.enqueue(
            0,
            ImmediateSynthEvent::NoteOn {
                ch: 1,
                key: 72,
                vel: 110,
            },
        );

        // First 256-frame block fires immediate live note (offset 0) and scheduled note (offset 120)
        let block1 = sched.take_due_for_block(256);
        assert_eq!(block1.len(), 2);
        assert_eq!(block1[0].frames_remaining, 0);
        assert_eq!(
            block1[0].event,
            ImmediateSynthEvent::NoteOn {
                ch: 1,
                key: 72,
                vel: 110
            }
        );
        assert_eq!(block1[1].frames_remaining, 120);
        assert_eq!(
            block1[1].event,
            ImmediateSynthEvent::NoteOn {
                ch: 0,
                key: 60,
                vel: 100
            }
        );

        // Second 256-frame block fires the remaining note at exact offset 300 - 256 = 44
        let block2 = sched.take_due_for_block(256);
        assert_eq!(block2.len(), 1);
        assert_eq!(block2[0].frames_remaining, 44);
        assert_eq!(
            block2[0].event,
            ImmediateSynthEvent::NoteOn {
                ch: 0,
                key: 64,
                vel: 90
            }
        );

        // Clear (AllNotesOff) purges queued future events
        sched.enqueue(
            600,
            ImmediateSynthEvent::NoteOff { ch: 0, key: 60 },
        );
        sched.clear();
        assert!(sched.take_due_for_block(256).is_empty());
    }
}
