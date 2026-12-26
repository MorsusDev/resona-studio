mod backend;
mod midi;
mod native_audio;
mod wled;

use std::sync::Arc;

use backend::{BackendState, BackendStatus};
use midi::{MidiDeviceDescriptor, NativeMidiEvent, NativeMidiState};
use native_audio::{NativeAudioState, NativeAudioStatus, SynthCmd};
use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State};
use wled::{WledConfig, WledKeyLight, WledState};

#[tauri::command]
fn get_backend_url(backend: State<'_, BackendState>) -> String {
    backend.url.clone()
}

#[tauri::command]
fn get_backend_status(backend: State<'_, BackendState>) -> BackendStatus {
    backend.get_status()
}

#[tauri::command]
fn start_native_midi(
    midi_state: State<'_, NativeMidiState>,
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: Channel<NativeMidiEvent>,
    preferred_input: Option<String>,
    excluded_output: Option<String>,
) -> Result<Vec<String>, String> {
    midi_state.connect_all(channel, Arc::clone(&audio_state), preferred_input, excluded_output)
}

#[tauri::command]
fn list_native_midi_outputs(midi_state: State<'_, NativeMidiState>) -> Result<Vec<String>, String> {
    midi_state.list_outputs()
}

#[tauri::command]
fn list_native_midi_descriptors(
    midi_state: State<'_, NativeMidiState>,
) -> Result<Vec<MidiDeviceDescriptor>, String> {
    midi_state.list_device_descriptors()
}

#[tauri::command]
fn connect_native_midi_output(
    midi_state: State<'_, NativeMidiState>,
    port_name: Option<String>,
) -> Result<Option<String>, String> {
    midi_state.connect_output(port_name)
}

#[tauri::command]
fn send_native_midi(midi_state: State<'_, NativeMidiState>, bytes: Vec<u8>) -> Result<(), String> {
    midi_state.send_bytes(&bytes)
}

#[tauri::command]
fn set_native_local_control(
    midi_state: State<'_, NativeMidiState>,
    enabled: bool,
) -> Result<(), String> {
    midi_state.set_local_control(enabled)
}

// --- Native Rust SoundFont Audio Commands (`rustysynth` + `cpal`) ---
#[tauri::command]
fn list_native_audio_devices(
    audio_state: State<'_, Arc<NativeAudioState>>,
) -> Result<Vec<String>, String> {
    audio_state.list_devices()
}

#[tauri::command]
fn get_native_audio_status(audio_state: State<'_, Arc<NativeAudioState>>) -> NativeAudioStatus {
    audio_state.get_status()
}

#[tauri::command]
fn start_native_audio(
    audio_state: State<'_, Arc<NativeAudioState>>,
    sf2_path: Option<String>,
    device_name: Option<String>,
) -> Result<NativeAudioStatus, String> {
    audio_state.start(sf2_path, device_name)
}

#[tauri::command]
fn stop_native_audio(audio_state: State<'_, Arc<NativeAudioState>>) {
    audio_state.stop();
}

#[tauri::command]
fn native_audio_note_on(
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: i32,
    pitch: i32,
    velocity: i32,
) {
    audio_state.send_cmd(SynthCmd::NoteOn {
        ch: channel,
        key: pitch,
        vel: velocity,
    });
}

#[tauri::command]
fn native_audio_note_off(
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: i32,
    pitch: i32,
) {
    audio_state.send_cmd(SynthCmd::NoteOff {
        ch: channel,
        key: pitch,
    });
}

#[tauri::command]
fn native_audio_cc(
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: i32,
    cc: i32,
    value: i32,
) {
    audio_state.send_cmd(SynthCmd::Cc {
        ch: channel,
        cc,
        val: value,
    });
}

#[tauri::command]
fn native_audio_all_notes_off(audio_state: State<'_, Arc<NativeAudioState>>) {
    audio_state.send_cmd(SynthCmd::AllNotesOff);
}

// --- WLED UDP LED Strip Commands ---
#[tauri::command]
fn configure_wled(
    wled_state: State<'_, WledState>,
    config: WledConfig,
) -> Result<WledConfig, String> {
    wled_state.configure(config)
}

#[tauri::command]
fn send_wled_keys(
    wled_state: State<'_, WledState>,
    keys: Vec<WledKeyLight>,
) -> Result<(), String> {
    wled_state.send_keys(&keys)
}

#[tauri::command]
fn test_wled_strip(wled_state: State<'_, WledState>) -> Result<(), String> {
    wled_state.test_strip()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let native_audio = Arc::new(NativeAudioState::default());
    let app = tauri::Builder::default()
        .manage(NativeMidiState::default())
        .manage(native_audio)
        .manage(WledState::default())
        .setup(|app| {
            let res_dir = app.path().resource_dir().ok();
            app.manage(BackendState::start_in_background(res_dir));

            if let Some(win) = app.get_webview_window("main") {
                // Apply subtle native dark Mica backdrop on Windows 11 (safe no-op on older Windows)
                #[cfg(target_os = "windows")]
                {
                    let _ = window_vibrancy::apply_mica(&win, Some(true));
                }
                #[cfg(target_os = "macos")]
                {
                    let _ = window_vibrancy::apply_vibrancy(
                        &win,
                        window_vibrancy::NSVisualEffectMaterial::Sidebar,
                        None,
                        None,
                    );
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_url,
            get_backend_status,
            start_native_midi,
            list_native_midi_outputs,
            list_native_midi_descriptors,
            connect_native_midi_output,
            send_native_midi,
            set_native_local_control,
            list_native_audio_devices,
            get_native_audio_status,
            start_native_audio,
            stop_native_audio,
            native_audio_note_on,
            native_audio_note_off,
            native_audio_cc,
            native_audio_all_notes_off,
            configure_wled,
            send_wled_keys,
            test_wled_strip
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build Resona Studio desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(audio) = app_handle.try_state::<Arc<NativeAudioState>>() {
                audio.stop();
            }
            if let Some(midi) = app_handle.try_state::<NativeMidiState>() {
                midi.shutdown();
            }
            if let Some(backend) = app_handle.try_state::<BackendState>() {
                backend.shutdown();
            }
        }
    });
}
