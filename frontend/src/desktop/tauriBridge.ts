/**
 * Tauri 2 Native Desktop Bridge (graceful no-op in standard browser mode).
 *
 * - Resolves the Rust-managed local backend URL (`http://127.0.0.1:8742`)
 * - Connects low-latency native Rust `midir` USB/Bluetooth MIDI Input & Output
 * - Exposes frameless window controls (Minimize, Maximize/Restore, Close)
 */

import type { MidiDevicesCallback, MidiNoteCallback, MidiPedalCallback } from "../midi/webMidi";

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isMacOSPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    "";
  return /mac/i.test(plat) || /macintosh|mac os x/i.test(navigator.userAgent || "");
}

/** Shortcut text for the current system, e.g. `modKey("Z")` is "⌘Z" on a Mac and "Ctrl+Z" elsewhere. */
export function modKey(key: string): string {
  return isMacOSPlatform() ? `⌘${key}` : `Ctrl+${key}`;
}

export function isMacOSDesktop(): boolean {
  return isTauriDesktop() && isMacOSPlatform();
}

type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
let cachedInvoke: TauriInvokeFn | null = null;
let invokeLoader: Promise<TauriInvokeFn> | null = null;

function getInvoke(): Promise<TauriInvokeFn> {
  if (cachedInvoke) return Promise.resolve(cachedInvoke);
  if (!invokeLoader) {
    invokeLoader = import("@tauri-apps/api/core").then((mod) => {
      cachedInvoke = mod.invoke as TauriInvokeFn;
      return cachedInvoke;
    });
  }
  return invokeLoader;
}

function fireAndForgetInvoke(cmd: string, args?: Record<string, unknown>): void {
  if (!isTauriDesktop()) return;
  if (cachedInvoke) {
    void cachedInvoke(cmd, args).catch(() => {});
    return;
  }
  void getInvoke().then((inv) => {
    void inv(cmd, args).catch(() => {});
  });
}

export interface DesktopBackendStatus {
  state: "starting" | "bootstrapping" | "ready" | "error";
  message: string;
  url: string;
}

export async function resolveDesktopBackendUrl(): Promise<string> {
  if (!isTauriDesktop()) return "";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const url = await invoke<string>("get_backend_url");
    return (url || "").replace(/\/+$/, "");
  } catch {
    return "http://127.0.0.1:8742";
  }
}

export async function getDesktopBackendStatus(): Promise<DesktopBackendStatus | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<DesktopBackendStatus>("get_backend_status");
  } catch {
    return null;
  }
}

export async function retryDesktopBackendBootstrap(): Promise<DesktopBackendStatus | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<DesktopBackendStatus>("retry_backend_bootstrap");
  } catch {
    return null;
  }
}

type NativeMidiEvent =
  | { kind: "note_on"; pitch: number; velocity: number }
  | { kind: "note_off"; pitch: number }
  | { kind: "pedal"; cc: number; value: number }
  | { kind: "devices"; names: string[] }
  | { kind: "output_devices"; names: string[] };

export async function startNativeMidiBridge(
  onNote: MidiNoteCallback,
  onPedal: MidiPedalCallback,
  onDevices: MidiDevicesCallback,
  onOutputs?: MidiDevicesCallback,
  opts?: { preferredInput?: string | null; excludedOutput?: string | null }
): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { Channel, invoke } = await import("@tauri-apps/api/core");
    cachedInvoke = invoke as TauriInvokeFn;
    const ch = new Channel<NativeMidiEvent>();
    ch.onmessage = (ev) => {
      if (!ev) return;
      const recvMs = performance.now();
      if (ev.kind === "note_on") onNote("on", ev.pitch, ev.velocity, recvMs);
      else if (ev.kind === "note_off") onNote("off", ev.pitch, 0, recvMs);
      else if (ev.kind === "pedal") onPedal(ev.cc, ev.value);
      else if (ev.kind === "devices") onDevices(ev.names);
      else if (ev.kind === "output_devices") onOutputs?.(ev.names);
    };
    const names = await invoke<string[]>("start_native_midi", {
      channel: ch,
      preferredInput: opts?.preferredInput ?? null,
      excludedOutput: opts?.excludedOutput ?? null,
    });
    onDevices(names ?? []);
    if (onOutputs) {
      const outs = await invoke<string[]>("list_native_midi_outputs").catch(() => []);
      onOutputs(outs ?? []);
    }
    return true;
  } catch (err) {
    console.warn("Native Rust MIDI bridge unavailable, falling back to WebMIDI:", err);
    return false;
  }
}

export async function listNativeMidiOutputs(): Promise<string[]> {
  if (!isTauriDesktop()) return [];
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string[]>("list_native_midi_outputs")) ?? [];
  } catch {
    return [];
  }
}

export async function connectNativeMidiOutput(portName: string | null): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<string | null>("connect_native_midi_output", { portName });
  } catch {
    return null;
  }
}

export function sendNativeMidiBytes(bytes: number[]): void {
  if (bytes.length === 0) return;
  fireAndForgetInvoke("send_native_midi", { bytes });
}

export async function setNativeLocalControl(enabled: boolean): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_native_local_control", { enabled });
  } catch {
    // No-op when no output port is connected
  }
}

export interface MidiDeviceDescriptor {
  name: string;
  transport: "usb" | "ble" | "midi2" | "virtual" | string;
  direction: "in" | "out" | string;
}

export async function listNativeMidiDescriptors(): Promise<MidiDeviceDescriptor[]> {
  if (!isTauriDesktop()) return [];
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<MidiDeviceDescriptor[]>("list_native_midi_descriptors")) ?? [];
  } catch {
    return [];
  }
}

// --- Native Rust Low-Latency SoundFont Audio (`rustysynth` + `cpal`) ---
export interface NativeAudioStatus {
  active: boolean;
  device_name: string | null;
  soundfont_name: string | null;
  sample_rate: number;
  buffer_frames: number;
  estimated_latency_ms: number;
  error: string | null;
}

export async function listNativeAudioDevices(): Promise<string[]> {
  if (!isTauriDesktop()) return [];
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string[]>("list_native_audio_devices")) ?? [];
  } catch {
    return [];
  }
}

export async function getNativeAudioStatus(): Promise<NativeAudioStatus | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<NativeAudioStatus>("get_native_audio_status");
  } catch {
    return null;
  }
}

export async function startNativeAudio(
  sf2Path?: string | null,
  deviceName?: string | null
): Promise<NativeAudioStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<NativeAudioStatus>("start_native_audio", {
    sf2Path: sf2Path ?? null,
    deviceName: deviceName ?? null,
  });
}

export async function stopNativeAudio(): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("stop_native_audio");
  } catch {
    // ignore
  }
}

export function nativeAudioNoteOn(channel: number, pitch: number, velocity: number, delayMs = 0): void {
  fireAndForgetInvoke("native_audio_note_on", {
    channel,
    pitch,
    velocity,
    ...(delayMs > 0 ? { delayMs } : {}),
  });
}

export function nativeAudioNoteOff(channel: number, pitch: number, delayMs = 0): void {
  fireAndForgetInvoke("native_audio_note_off", {
    channel,
    pitch,
    ...(delayMs > 0 ? { delayMs } : {}),
  });
}

export function nativeAudioCc(channel: number, cc: number, value: number, delayMs = 0): void {
  fireAndForgetInvoke("native_audio_cc", {
    channel,
    cc,
    value,
    ...(delayMs > 0 ? { delayMs } : {}),
  });
}

export function nativeAudioAllNotesOff(): void {
  fireAndForgetInvoke("native_audio_all_notes_off");
}

// --- Native WLED UDP LED Strip Output ---
export interface WledConfig {
  enabled: boolean;
  host: string;
  port: number;
  led_count: number;
  start_led: number;
  end_led: number;
  reversed: boolean;
  brightness: number;
}

export interface WledKeyLight {
  pitch: number;
  r: number;
  g: number;
  b: number;
}

export async function configureWled(config: WledConfig): Promise<WledConfig | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<WledConfig>("configure_wled", { config });
  } catch {
    return null;
  }
}

export function sendWledKeys(keys: WledKeyLight[]): void {
  fireAndForgetInvoke("send_wled_keys", { keys });
}

export async function testWledStrip(): Promise<void> {
  if (!isTauriDesktop()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("test_wled_strip");
}

export interface SaveExportResult {
  saved: boolean;
  cancelled: boolean;
  path: string | null;
}

/**
 * Open the native OS Save As dialog in Tauri v2 (macOS WKWebView & Windows WebView2)
 * and stream raw binary bytes directly to disk with zero JSON/base64 overhead.
 */
export async function saveExportBytesNative(
  bytes: Uint8Array,
  filename: string,
  filterName = "Export File",
  extension = ""
): Promise<SaveExportResult | null> {
  if (!isTauriDesktop()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<SaveExportResult>("save_export_file", bytes, {
    headers: {
      "x-export-filename": encodeURIComponent(filename),
      "x-export-filter-name": encodeURIComponent(filterName),
      "x-export-ext": extension.replace(/^\.+/, ""),
    },
  });
}

export async function desktopMinimize(): Promise<void> {
  if (!isTauriDesktop()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().minimize();
}

export async function desktopToggleMaximize(): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  await win.toggleMaximize();
  return win.isMaximized();
}

export async function desktopClose(): Promise<void> {
  if (!isTauriDesktop()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close();
}

export async function desktopIsFullscreen(): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return await getCurrentWindow().isFullscreen();
  } catch {
    return false;
  }
}

export function subscribeDesktopFullscreen(onChange: (fullscreen: boolean) => void): () => void {
  if (!isTauriDesktop()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;

  void (async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const sync = async () => {
        try {
          const fs = await win.isFullscreen();
          if (!disposed) onChange(fs);
        } catch {
          // Ignore transient window queries during teardown
        }
      };
      await sync();
      if (disposed) return;
      unlisten = await win.onResized(() => {
        void sync();
      });
      if (disposed && unlisten) {
        unlisten();
        unlisten = null;
      }
    } catch {
      // Browser / non-Tauri fallback
    }
  })();

  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

// --- Lightweight GitHub Releases Update Notifier ---
export interface AppUpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  download_url: string | null;
  notes: string | null;
  pub_date: string | null;
  platform: "windows" | "macos" | "linux" | string;
  arch: string;
}

export async function getAppVersion(): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<string>("get_app_version");
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(): Promise<AppUpdateInfo> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<AppUpdateInfo>("check_for_update");
}

export async function openExternalUpdateUrl(url: string): Promise<void> {
  if (!isTauriDesktop()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_update_url", { url });
}
