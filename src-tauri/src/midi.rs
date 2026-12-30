//! Low-latency native hardware MIDI hub powered by `midir` + `tauri::ipc::Channel`.
//!
//! - Input: streams USB/Bluetooth piano note, high-res velocity (CC88), and pedal events
//!   directly from OS MIDI callbacks into the frontend without browser WebMIDI jitter.
//! - Output: routes playback, lighted-keyboard guide notes, or Local Control (CC122)
//!   messages to external digital pianos, Pianoteq/DAW virtual ports, or LED controllers.

use std::sync::{Arc, Mutex};

use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::Serialize;
use tauri::ipc::Channel;

use crate::native_audio::{NativeAudioState, SynthCmd};

#[derive(Clone, Serialize)]
pub struct MidiDeviceDescriptor {
    pub name: String,
    pub transport: String, // "usb" | "ble" | "midi2" | "virtual"
    pub direction: String, // "in" | "out"
}

pub fn classify_midi_transport(port_name: &str) -> &'static str {
    let lower = port_name.to_lowercase();
    if lower.contains("ump") || lower.contains("midi 2") || lower.contains("midi2") {
        "midi2"
    } else if lower.contains("ble")
        || lower.contains("bluetooth")
        || lower.contains("widi")
        || lower.contains("wireless")
    {
        "ble"
    } else if lower.contains("loop")
        || lower.contains("iac")
        || lower.contains("virtual")
        || lower.contains("gs wavetable")
    {
        "virtual"
    } else {
        "usb"
    }
}

pub fn is_loopback_port(port_name: &str) -> bool {
    let lower = port_name.to_lowercase();
    classify_midi_transport(port_name) == "virtual" || lower.contains("midi through")
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NativeMidiEvent {
    NoteOn { pitch: u8, velocity: u8 },
    NoteOff { pitch: u8 },
    Pedal { cc: u8, value: f32 },
    Devices { names: Vec<String> },
    OutputDevices { names: Vec<String> },
}

pub struct NativeMidiState {
    connections: Mutex<Vec<MidiInputConnection<()>>>,
    output: Mutex<Option<(String, MidiOutputConnection)>>,
    local_control_disabled: Mutex<bool>,
}

impl Default for NativeMidiState {
    fn default() -> Self {
        Self {
            connections: Mutex::new(Vec::new()),
            output: Mutex::new(None),
            local_control_disabled: Mutex::new(false),
        }
    }
}

impl NativeMidiState {
    pub fn list_outputs(&self) -> Result<Vec<String>, String> {
        let probe = MidiOutput::new("Resona Studio Out Probe").map_err(|e| e.to_string())?;
        let mut names = Vec::new();
        for (idx, port) in probe.ports().iter().enumerate() {
            let name = probe
                .port_name(port)
                .unwrap_or_else(|_| format!("MIDI Output {}", idx + 1));
            names.push(name);
        }
        Ok(names)
    }

    pub fn connect_output(&self, port_name: Option<String>) -> Result<Option<String>, String> {
        let mut out_guard = self
            .output
            .lock()
            .map_err(|_| "MIDI output lock poisoned".to_string())?;

        // Cleanly silence any previously connected output before switching
        if let Some((_, ref mut prev_conn)) = *out_guard {
            for ch in 0..16u8 {
                let _ = prev_conn.send(&[0xB0 | ch, 64, 0]);
                let _ = prev_conn.send(&[0xB0 | ch, 123, 0]);
            }
        }
        *out_guard = None;

        let Some(target) = port_name.filter(|s| !s.trim().is_empty()) else {
            return Ok(None);
        };

        let midi_out = MidiOutput::new("Resona Studio Out").map_err(|e| e.to_string())?;
        let ports = midi_out.ports();
        let matched = ports.into_iter().find(|p| {
            midi_out
                .port_name(p)
                .map(|n| n == target)
                .unwrap_or(false)
        });

        let Some(port) = matched else {
            return Err(format!("MIDI output port '{}' not found", target));
        };

        let conn = midi_out
            .connect(&port, "resona-midi-out")
            .map_err(|e| e.to_string())?;
        *out_guard = Some((target.clone(), conn));
        Ok(Some(target))
    }

    pub fn send_bytes(&self, bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() {
            return Ok(());
        }
        let mut out_guard = self
            .output
            .lock()
            .map_err(|_| "MIDI output lock poisoned".to_string())?;
        if let Some((_, ref mut conn)) = *out_guard {
            conn.send(bytes).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_local_control(&self, enabled: bool) -> Result<(), String> {
        let val: u8 = if enabled { 127 } else { 0 };
        {
            let mut out_guard = self
                .output
                .lock()
                .map_err(|_| "MIDI output lock poisoned".to_string())?;
            if let Some((_, ref mut conn)) = *out_guard {
                for ch in 0..16u8 {
                    let _ = conn.send(&[0xB0 | ch, 122, val]);
                }
            }
        }
        if let Ok(mut flag) = self.local_control_disabled.lock() {
            *flag = !enabled;
        }
        Ok(())
    }

    pub fn shutdown(&self) {
        let restore_local = self
            .local_control_disabled
            .lock()
            .map(|g| *g)
            .unwrap_or(false);
        if let Ok(mut out_guard) = self.output.lock() {
            if let Some((_, ref mut conn)) = *out_guard {
                for ch in 0..16u8 {
                    let _ = conn.send(&[0xB0 | ch, 64, 0]);
                    let _ = conn.send(&[0xB0 | ch, 123, 0]);
                    if restore_local {
                        let _ = conn.send(&[0xB0 | ch, 122, 127]);
                    }
                }
            }
            *out_guard = None;
        }
        if let Ok(mut in_guard) = self.connections.lock() {
            in_guard.clear();
        }
    }

    pub fn list_device_descriptors(&self) -> Result<Vec<MidiDeviceDescriptor>, String> {
        let mut out = Vec::new();
        if let Ok(probe_in) = MidiInput::new("Resona Studio Desc In") {
            for (idx, p) in probe_in.ports().iter().enumerate() {
                let name = probe_in
                    .port_name(p)
                    .unwrap_or_else(|_| format!("MIDI Input {}", idx + 1));
                out.push(MidiDeviceDescriptor {
                    transport: classify_midi_transport(&name).to_string(),
                    name,
                    direction: "in".to_string(),
                });
            }
        }
        if let Ok(probe_out) = MidiOutput::new("Resona Studio Desc Out") {
            for (idx, p) in probe_out.ports().iter().enumerate() {
                let name = probe_out
                    .port_name(p)
                    .unwrap_or_else(|_| format!("MIDI Output {}", idx + 1));
                out.push(MidiDeviceDescriptor {
                    transport: classify_midi_transport(&name).to_string(),
                    name,
                    direction: "out".to_string(),
                });
            }
        }
        Ok(out)
    }

    pub fn connect_all(
        &self,
        channel: Channel<NativeMidiEvent>,
        native_audio: Arc<NativeAudioState>,
        preferred_input: Option<String>,
        excluded_output: Option<String>,
    ) -> Result<Vec<String>, String> {
        let mut guard = self
            .connections
            .lock()
            .map_err(|_| "MIDI state lock poisoned".to_string())?;
        guard.clear();

        let active_out_name: Option<String> = excluded_output
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.output
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|(name, _)| name.clone()))
            });
        let wanted_in = preferred_input.filter(|s| !s.trim().is_empty());

        let probe = MidiInput::new("Resona Studio Probe").map_err(|e| e.to_string())?;
        let probe_ports = probe.ports();
        let mut all_input_names: Vec<String> = Vec::new();
        for (idx, p) in probe_ports.iter().enumerate() {
            let name = probe
                .port_name(p)
                .unwrap_or_else(|_| format!("MIDI Piano {}", idx + 1));
            all_input_names.push(name);
        }

        // In Auto mode (`wanted_in == None`), prefer physical hardware inputs and skip virtual
        // loopback buses (macOS IAC Driver, Windows loopMIDI) so MIDI-Out never echoes back in.
        let has_hardware_input = all_input_names.iter().any(|name| {
            !is_loopback_port(name) && active_out_name.as_deref() != Some(name.as_str())
        });

        let mut connected_names: Vec<String> = Vec::new();

        for (idx, port_name) in all_input_names.iter().enumerate() {
            // Never listen to the exact same port we are transmitting MIDI Out to (prevents IAC loopback storms)
            if active_out_name.as_deref() == Some(port_name.as_str()) {
                continue;
            }
            if let Some(ref target) = wanted_in {
                if port_name != target {
                    continue;
                }
            } else if is_loopback_port(port_name) {
                // Skip virtual loopback buses automatically when hardware inputs exist or any MIDI output is active
                if has_hardware_input || active_out_name.is_some() {
                    continue;
                }
            }

            let mut midi_in = MidiInput::new("Resona Studio").map_err(|e| e.to_string())?;
            midi_in.ignore(Ignore::SysexAndTime);
            let ports = midi_in.ports();
            let Some(port) = ports.get(idx) else {
                continue;
            };

            let tx = channel.clone();
            let audio_ref = Arc::clone(&native_audio);
            let mut last_cc88: u8 = 0;
            if let Ok(conn) = midi_in.connect(
                port,
                "resona-midi-in",
                move |_stamp, msg, _| {
                    if msg.len() < 3 {
                        return;
                    }
                    let status = msg[0] & 0xF0;
                    let d1 = msg[1];
                    let d2 = msg[2];
                    if status == 0xB0 && d1 == 88 {
                        // MIDI 1.0 High-Resolution Velocity Prefix (CC88)
                        last_cc88 = d2;
                    } else if status == 0x90 && d2 > 0 {
                        // Round high-res prefix cleanly into MIDI 1..127 if present
                        let vel = if last_cc88 >= 64 && d2 < 127 {
                            d2.saturating_add(1)
                        } else {
                            d2
                        };
                        last_cc88 = 0;
                        // Zero-IPC direct Rust MIDI -> Rust Synth fast-path when Native Audio is enabled
                        if audio_ref.is_active() {
                            audio_ref.send_cmd(SynthCmd::NoteOn {
                                ch: 1,
                                key: d1 as i32,
                                vel: vel as i32,
                                delay_ms: 0.0,
                            });
                        }
                        let _ = tx.send(NativeMidiEvent::NoteOn {
                            pitch: d1,
                            velocity: vel,
                        });
                    } else if status == 0x80 || (status == 0x90 && d2 == 0) {
                        last_cc88 = 0;
                        if audio_ref.is_active() {
                            audio_ref.send_cmd(SynthCmd::NoteOff {
                                ch: 1,
                                key: d1 as i32,
                                delay_ms: 0.0,
                            });
                        }
                        let _ = tx.send(NativeMidiEvent::NoteOff { pitch: d1 });
                    } else if status == 0xB0 && (d1 == 64 || d1 == 66 || d1 == 67) {
                        if audio_ref.is_active() {
                            audio_ref.send_cmd(SynthCmd::Cc {
                                ch: 1,
                                cc: d1 as i32,
                                val: d2 as i32,
                                delay_ms: 0.0,
                            });
                        }
                        let _ = tx.send(NativeMidiEvent::Pedal {
                            cc: d1,
                            value: (d2 as f32) / 127.0,
                        });
                    }
                },
                (),
            ) {
                connected_names.push(port_name.clone());
                guard.push(conn);
            }
        }

        let _ = channel.send(NativeMidiEvent::Devices {
            names: connected_names.clone(),
        });
        if let Ok(out_names) = self.list_outputs() {
            let _ = channel.send(NativeMidiEvent::OutputDevices { names: out_names });
        }
        Ok(connected_names)
    }
}
