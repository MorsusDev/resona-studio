mod backend;
mod midi;
mod native_audio;
mod updater;
mod wled;

use std::sync::Arc;

use backend::{BackendState, BackendStatus};
use midi::{MidiDeviceDescriptor, NativeMidiEvent, NativeMidiState};
use native_audio::{NativeAudioState, NativeAudioStatus, SynthCmd};
use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State};
use updater::UpdateCheckResult;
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
fn retry_backend_bootstrap(backend: State<'_, BackendState>) -> BackendStatus {
    backend.retry()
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
    delay_ms: Option<f32>,
) {
    audio_state.send_cmd(SynthCmd::NoteOn {
        ch: channel,
        key: pitch,
        vel: velocity,
        delay_ms: delay_ms.unwrap_or(0.0),
    });
}

#[tauri::command]
fn native_audio_note_off(
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: i32,
    pitch: i32,
    delay_ms: Option<f32>,
) {
    audio_state.send_cmd(SynthCmd::NoteOff {
        ch: channel,
        key: pitch,
        delay_ms: delay_ms.unwrap_or(0.0),
    });
}

#[tauri::command]
fn native_audio_cc(
    audio_state: State<'_, Arc<NativeAudioState>>,
    channel: i32,
    cc: i32,
    value: i32,
    delay_ms: Option<f32>,
) {
    audio_state.send_cmd(SynthCmd::Cc {
        ch: channel,
        cc,
        val: value,
        delay_ms: delay_ms.unwrap_or(0.0),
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

#[derive(serde::Serialize)]
struct SaveExportResult {
    saved: bool,
    cancelled: bool,
    path: Option<String>,
}

fn decode_header_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
async fn save_export_file(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<SaveExportResult, String> {
    use tauri_plugin_dialog::DialogExt;

    let filename = request
        .headers()
        .get("x-export-filename")
        .and_then(|v| v.to_str().ok())
        .map(decode_header_component)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "resona_export.bin".to_string());

    let filter_name = request
        .headers()
        .get("x-export-filter-name")
        .and_then(|v| v.to_str().ok())
        .map(decode_header_component)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Export File".to_string());

    let filter_ext = request
        .headers()
        .get("x-export-ext")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_start_matches('.')
        .to_string();

    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary payload for save_export_file".to_string());
        }
    };

    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app.dialog().file().set_file_name(&filename);
    if !filter_ext.is_empty() {
        builder = builder.add_filter(&filter_name, &[filter_ext.as_str()]);
    }
    builder.save_file(move |picked| {
        let _ = tx.send(picked);
    });

    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("Save dialog task failed: {e}"))?
        .map_err(|e| format!("Save dialog closed unexpectedly: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(SaveExportResult {
            saved: false,
            cancelled: true,
            path: None,
        });
    };

    let dest = file_path
        .into_path()
        .map_err(|e| format!("Unsupported destination path: {e}"))?;
    let dest_str = dest.to_string_lossy().into_owned();

    tauri::async_runtime::spawn_blocking(move || std::fs::write(&dest, &bytes))
        .await
        .map_err(|e| format!("File write task failed: {e}"))?
        .map_err(|e| format!("Could not write exported file: {e}"))?;

    Ok(SaveExportResult {
        saved: true,
        cancelled: false,
        path: Some(dest_str),
    })
}

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || updater::check_latest_release(&current_version))
        .await
        .map_err(|e| format!("Update check task failed: {e}"))?
}

#[tauri::command]
fn open_update_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    if !updater::is_allowed_update_url(&url) {
        return Err("Refused to open URL outside the official Resona Studio repository".to_string());
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("Could not open browser: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let native_audio = Arc::new(NativeAudioState::default());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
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
            retry_backend_bootstrap,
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
            test_wled_strip,
            save_export_file,
            get_app_version,
            check_for_update,
            open_update_url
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

#[cfg(test)]
mod tests {
    use serde_json::Value;

    #[test]
    fn default_capability_allows_webview_print() {
        let raw = include_str!("../capabilities/default.json");
        let parsed: Value = serde_json::from_str(raw).expect("valid default.json");
        let perms = parsed["permissions"]
            .as_array()
            .expect("permissions array");
        assert!(
            perms.iter().any(|p| p.as_str() == Some("core:webview:allow-print")),
            "macOS window.print() requires core:webview:allow-print in capabilities/default.json"
        );
    }

    #[test]
    fn macos_window_config_preserves_base_fields_and_enables_overlay_titlebar() {
        let base: Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid tauri.conf.json");
        let macos: Value = serde_json::from_str(include_str!("../tauri.macos.conf.json"))
            .expect("valid tauri.macos.conf.json");

        assert_eq!(
            base["bundle"]["macOS"]["minimumSystemVersion"].as_str(),
            Some("11.0"),
            "WKWebView printOperationWithPrintInfo requires macOS 11.0+"
        );

        let base_win = &base["app"]["windows"][0];
        let mac_win = &macos["app"]["windows"][0];

        assert_eq!(base_win["decorations"].as_bool(), Some(false));
        assert_eq!(mac_win["decorations"].as_bool(), Some(true));
        assert_eq!(mac_win["titleBarStyle"].as_str(), Some("Overlay"));
        assert_eq!(mac_win["hiddenTitle"].as_bool(), Some(true));
        assert!(
            mac_win["theme"].is_null(),
            "a fixed window theme stops Appearance > System from following macOS light mode"
        );
        assert!(mac_win["trafficLightPosition"]["x"].as_f64().is_some());
        assert!(mac_win["trafficLightPosition"]["y"].as_f64().is_some());

        // RFC 7396 replaces app.windows as a whole, so all shared fields must stay synced.
        for key in [
            "label",
            "title",
            "width",
            "height",
            "minWidth",
            "minHeight",
            "center",
            "resizable",
            "dragDropEnabled",
            "backgroundColor",
        ] {
            assert_eq!(
                mac_win[key], base_win[key],
                "tauri.macos.conf.json window field `{key}` drifted from tauri.conf.json"
            );
        }
    }
}
