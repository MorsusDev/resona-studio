/**
 * Pianist Hardware, MIDI Ergonomics & Accessibility Settings (persisted locally).
 * Pure helpers for velocity touch curves, double-note debounce, compact keyboard
 * octave-in folding, pedal polarity/half-pedal mapping, and colorblind-safe hand palettes.
 */

import {
  connectNativeMidiOutput,
  isTauriDesktop,
  sendNativeMidiBytes,
  setNativeLocalControl,
} from "../desktop/tauriBridge";
import { webMidiHub } from "./webMidi";
import type { NoteNamingSystem } from "./theory";

export type AudioLatencyMode = "interactive" | "balanced";
export type VelocityCurveId = "soft" | "linear" | "heavy";
export type HalfPedalCurveId = "linear" | "early" | "late";
export type MidiOutputMode = "off" | "playback" | "guide_lights";
export type KeyboardRangePreset = "88" | "73" | "61" | "49" | "custom";
export type HandPaletteId = "classic" | "colorblind_blue_orange" | "emerald_amber" | "violet_gold"
  | "ice_coral"
  | "rose_brass"
  | "violet_lime"
  | "indigo_sun"
  | "lilac_peach"
  | "pearl_slate"
  | "custom";

export interface HandPalette {
  id: HandPaletteId;
  label: string;
  rhCss: string;
  rhBrightCss: string;
  rhDimCss: string;
  lhCss: string;
  lhBrightCss: string;
  lhDimCss: string;
  rhHex: number;
  rhBrightHex: number;
  lhHex: number;
  lhBrightHex: number;
}

const channels = (css: string): number[] => [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16));
const mix = (css: string, toward: number, amount: number): string =>
  `#${channels(css)
    .map((v) => Math.round(v + (toward - v) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
const luminance = (css: string): number => {
  const [r, g, b] = channels(css).map((v) => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (x: string, y: string): number => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((m, n) => n - m);
  return (hi + 0.05) / (lo + 0.05);
};
const hexNumber = (css: string): number => parseInt(css.slice(1), 16);

/** Full palette from two colours, kept readable on the dark stage and on the darkest light paper. */
function makePalette(id: HandPaletteId, label: string, rh: string, lh: string): HandPalette {
  const onStage = (css: string) => {
    let out = css;
    for (let i = 0; i < 20 && contrast(out, "#190d1e") < 3.5; i++) out = mix(out, 255, 0.08);
    return out;
  };
  const onPaper = (css: string) => {
    let out = mix(css, 0, 0.2);
    for (let i = 0; i < 20 && contrast(out, "#dfdedb") < 3.2; i++) out = mix(out, 0, 0.08);
    return out;
  };
  const r = onStage(rh);
  const l = onStage(lh);
  const rb = mix(r, 255, 0.28);
  const lb = mix(l, 255, 0.28);
  return {
    id,
    label,
    rhCss: r,
    rhBrightCss: rb,
    rhDimCss: onPaper(rh),
    lhCss: l,
    lhBrightCss: lb,
    lhDimCss: onPaper(lh),
    rhHex: hexNumber(r),
    rhBrightHex: hexNumber(rb),
    lhHex: hexNumber(l),
    lhBrightHex: hexNumber(lb),
  };
}

export const HAND_PALETTES: ReadonlyArray<HandPalette> = [
  {
    id: "classic",
    label: "Cerulean / Honey",
    rhCss: "#6fa3d6",
    rhBrightCss: "#8dbbe6",
    rhDimCss: "#4c7ba8",
    lhCss: "#d8964e",
    lhBrightCss: "#ebb06d",
    lhDimCss: "#a66f33",
    rhHex: 0x6fa3d6,
    rhBrightHex: 0x8dbbe6,
    lhHex: 0xd8964e,
    lhBrightHex: 0xebb06d,
  },
  {
    id: "colorblind_blue_orange",
    label: "Okabe Blue / Vermilion",
    rhCss: "#3b8eea",
    rhBrightCss: "#6cb1ff",
    rhDimCss: "#2563ab",
    lhCss: "#e6732a",
    lhBrightCss: "#ff9a57",
    lhDimCss: "#b04f14",
    rhHex: 0x3b8eea,
    rhBrightHex: 0x6cb1ff,
    lhHex: 0xe6732a,
    lhBrightHex: 0xff9a57,
  },
  {
    id: "emerald_amber",
    label: "Teal / Gold",
    rhCss: "#3fb8a8",
    rhBrightCss: "#6fd8c9",
    rhDimCss: "#288578",
    lhCss: "#e2b144",
    lhBrightCss: "#f5cb6e",
    lhDimCss: "#ab8024",
    rhHex: 0x3fb8a8,
    rhBrightHex: 0x6fd8c9,
    lhHex: 0xe2b144,
    lhBrightHex: 0xf5cb6e,
  },
  {
    id: "violet_gold",
    label: "Sky / Rose",
    rhCss: "#5fa8e8",
    rhBrightCss: "#8ec6f7",
    rhDimCss: "#3b79b0",
    lhCss: "#d96c9e",
    lhBrightCss: "#f092bd",
    lhDimCss: "#a34370",
    rhHex: 0x5fa8e8,
    rhBrightHex: 0x8ec6f7,
    lhHex: 0xd96c9e,
    lhBrightHex: 0xf092bd,
  },
  makePalette("ice_coral", "Ice / Coral", "#7fd0ee", "#f0806a"),
  makePalette("rose_brass", "Rose / Brass", "#e58aa8", "#cfa64c"),
  makePalette("violet_lime", "Violet / Lime", "#a58bf0", "#b9d154"),
  makePalette("indigo_sun", "Indigo / Sun", "#7f8cf5", "#f2c94c"),
  makePalette("lilac_peach", "Lilac / Peach", "#b79ae8", "#f0a57a"),
  makePalette("pearl_slate", "Pearl / Slate", "#e8e4da", "#8d93a3"),
];

export const DEFAULT_CUSTOM_HANDS = { rh: "#6fa3d6", lh: "#d8964e" };
let customPalette = makePalette("custom", "Custom", DEFAULT_CUSTOM_HANDS.rh, DEFAULT_CUSTOM_HANDS.lh);

export function setCustomHandColors(rh: string, lh: string): void {
  const valid = /^#[0-9a-f]{6}$/i;
  if (valid.test(rh) && valid.test(lh)) customPalette = makePalette("custom", "Custom", rh, lh);
}

export const KEYBOARD_PRESETS: Record<Exclude<KeyboardRangePreset, "custom">, { low: number; high: number; label: string }> = {
  "88": { low: 21, high: 108, label: "88 keys (A0–C8)" },
  "73": { low: 28, high: 100, label: "73 keys (E1–E7)" },
  "61": { low: 36, high: 96, label: "61 keys (C2–C7)" },
  "49": { low: 36, high: 84, label: "49 keys (C2–C6)" },
};

export interface PianistHardwareSettings {
  latencyMode: AudioLatencyMode;
  liveBypassLimiter: boolean;
  keyboardPreset: KeyboardRangePreset;
  keyboardRangeLow: number;
  keyboardRangeHigh: number;
  octaveInOutOfRange: boolean;
  velocityCurve: VelocityCurveId;
  velocityFloor: number;
  doubleNoteDebounceMs: number;
  invertSustainPedal: boolean;
  halfPedalCurve: HalfPedalCurveId;
  midiInputPort: string | null; // null = Auto (Hardware keyboards only; skips IAC / virtual loopbacks)
  midiOutputPort: string | null;
  midiOutputMode: MidiOutputMode;
  muteInternalOnMidiOut: boolean;
  midiThruToOutput: boolean;
  localControlOff: boolean;
  noteNaming: NoteNamingSystem;
  handPaletteId: HandPaletteId;
  handCustomRh: string;
  handCustomLh: string;
  showHandBadges: boolean;
  pedalTurnerEnabled: boolean;
  pedalTurnerDebounceMs: number;
  cleanAutoRampOnly: boolean;
  a4TuningCents: number; // -60..+60 cents offset from A4=440Hz for acoustic uprights
  // Phase C: Native Rust Synth + WLED UDP DIY LED Strip
  nativeAudioEnabled: boolean;
  nativeAudioDevice: string | null;
  nativeAudioSf2Path: string;
  wledEnabled: boolean;
  wledHost: string;
  wledPort: number;
  wledLedCount: number;
  wledReversed: boolean;
  wledBrightness: number;
}

export const DEFAULT_HARDWARE_SETTINGS: PianistHardwareSettings = {
  latencyMode: "interactive",
  liveBypassLimiter: true,
  keyboardPreset: "88",
  keyboardRangeLow: 21,
  keyboardRangeHigh: 108,
  octaveInOutOfRange: true,
  velocityCurve: "linear",
  velocityFloor: 0,
  doubleNoteDebounceMs: 18,
  invertSustainPedal: false,
  halfPedalCurve: "linear",
  midiInputPort: null,
  midiOutputPort: null,
  midiOutputMode: "off",
  muteInternalOnMidiOut: true,
  midiThruToOutput: false,
  localControlOff: false,
  noteNaming: "english",
  handPaletteId: "classic",
  handCustomRh: DEFAULT_CUSTOM_HANDS.rh,
  handCustomLh: DEFAULT_CUSTOM_HANDS.lh,
  showHandBadges: false,
  pedalTurnerEnabled: true,
  pedalTurnerDebounceMs: 280,
  cleanAutoRampOnly: true,
  a4TuningCents: 0,
  nativeAudioEnabled: false,
  nativeAudioDevice: null,
  nativeAudioSf2Path: "",
  wledEnabled: false,
  wledHost: "192.168.1.50",
  wledPort: 21324,
  wledLedCount: 176,
  wledReversed: false,
  wledBrightness: 0.75,
};

export function centsToA4Hz(cents: number): number {
  return Math.round(440 * Math.pow(2, cents / 1200) * 10) / 10;
}

const STORAGE_KEY = "resona_studio_hardware_v1";

export function loadHardwareSettings(): PianistHardwareSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HARDWARE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PianistHardwareSettings>;
    return { ...DEFAULT_HARDWARE_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_HARDWARE_SETTINGS };
  }
}

export function saveHardwareSettings(settings: PianistHardwareSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function getHandPalette(id: HandPaletteId): HandPalette {
  if (id === "custom") return customPalette;
  return HAND_PALETTES.find((p) => p.id === id) ?? HAND_PALETTES[0];
}

export function applyHandPaletteCss(id: HandPaletteId): void {
  if (typeof document === "undefined") return;
  const pal = getHandPalette(id);
  const root = document.documentElement.style;
  root.setProperty("--color-rh", pal.rhCss);
  root.setProperty("--color-rh-bright", pal.rhBrightCss);
  root.setProperty("--color-rh-dim", pal.rhDimCss);
  root.setProperty("--color-lh", pal.lhCss);
  root.setProperty("--color-lh-bright", pal.lhBrightCss);
  root.setProperty("--color-lh-dim", pal.lhDimCss);
}

/** Shape incoming hardware MIDI velocity with touch curve + light-touch rejection floor. */
export function shapeHardwareVelocity(
  vel: number,
  curve: VelocityCurveId,
  floor: number
): number | null {
  if (vel <= 0) return null;
  if (floor > 0 && vel <= floor) return null;
  const norm = Math.max(0.008, Math.min(1, vel / 127));
  let shaped = norm;
  if (curve === "soft") shaped = Math.pow(norm, 0.72);
  else if (curve === "heavy") shaped = Math.pow(norm, 1.38);
  return Math.max(1, Math.min(127, Math.round(shaped * 127)));
}

/** Map sustain pedal value [0..1] with optional polarity inversion and half-pedal curve. */
export function shapeSustainPedal(
  value01: number,
  invert: boolean,
  curve: HalfPedalCurveId
): number {
  let v = Math.max(0, Math.min(1, invert ? 1 - value01 : value01));
  if (curve === "early") v = Math.pow(v, 0.65);
  else if (curve === "late") v = Math.pow(v, 1.55);
  return Math.max(0, Math.min(1, v));
}

/** Fold an out-of-range pitch by octaves into a compact keyboard's physical range [low..high]. */
export function foldPitchToKeyboardRange(
  pitch: number,
  low: number,
  high: number,
  enabled: boolean
): number {
  let p = Math.max(21, Math.min(108, pitch));
  if (!enabled || (low <= 21 && high >= 108) || high - low < 12) return p;
  while (p < low && p + 12 <= high) p += 12;
  while (p > high && p - 12 >= low) p -= 12;
  return p;
}

export function isVirtualLoopbackMidiPort(portName: string | null | undefined): boolean {
  if (!portName) return false;
  const lower = portName.toLowerCase();
  return (
    lower.includes("iac") ||
    lower.includes("loop") ||
    lower.includes("virtual") ||
    lower.includes("midi through") ||
    lower.includes("gs wavetable")
  );
}

/** Unified MIDI-Out dispatcher (routes through native Rust midir on desktop, WebMIDI in browser). */
class MidiOutputBridge {
  private connectedPort: string | null = null;
  private litGuidePitches = new Set<number>();

  async connect(portName: string | null): Promise<string | null> {
    this.clearGuideLights();
    this.sendAllNotesOff();
    this.connectedPort = portName;
    if (isTauriDesktop()) {
      return await connectNativeMidiOutput(portName);
    }
    return webMidiHub.selectOutput(portName) ? portName : null;
  }

  getConnectedPort(): string | null {
    return this.connectedPort;
  }

  sendRaw(bytes: number[]): void {
    if (!this.connectedPort || bytes.length === 0) return;
    if (isTauriDesktop()) {
      sendNativeMidiBytes(bytes);
    } else {
      webMidiHub.sendBytes(bytes);
    }
  }

  sendNoteOn(channel: number, pitch: number, velocity: number): void {
    const ch = channel & 0x0f;
    const p = Math.max(0, Math.min(127, Math.round(pitch)));
    const v = Math.max(1, Math.min(127, Math.round(velocity)));
    this.sendRaw([0x90 | ch, p, v]);
  }

  sendNoteOff(channel: number, pitch: number): void {
    const ch = channel & 0x0f;
    const p = Math.max(0, Math.min(127, Math.round(pitch)));
    this.sendRaw([0x80 | ch, p, 0]);
  }

  sendCC(channel: number, cc: number, value: number): void {
    const ch = channel & 0x0f;
    const v = Math.max(0, Math.min(127, Math.round(value)));
    this.sendRaw([0xb0 | ch, cc & 0x7f, v]);
  }

  sendAllNotesOff(): void {
    if (!this.connectedPort) return;
    for (let ch = 0; ch < 4; ch++) {
      this.sendRaw([0xb0 | ch, 64, 0]);
      this.sendRaw([0xb0 | ch, 123, 0]);
    }
  }

  async setLocalControl(enabled: boolean): Promise<void> {
    if (!this.connectedPort) return;
    if (isTauriDesktop()) {
      await setNativeLocalControl(enabled);
    } else {
      webMidiHub.setLocalControl(enabled);
    }
  }

  /** Sync lighted-keyboard guide LEDs (only sends diffs to avoid MIDI bus spam). */
  syncGuideLights(targetPitches: Set<number>, channel = 0): void {
    if (!this.connectedPort) return;
    for (const oldP of this.litGuidePitches) {
      if (!targetPitches.has(oldP)) {
        this.sendNoteOff(channel, oldP);
        this.litGuidePitches.delete(oldP);
      }
    }
    for (const p of targetPitches) {
      if (!this.litGuidePitches.has(p)) {
        // Velocity 1 lights key LEDs silently on Casio/generic lighted keyboards without loud synth strikes
        this.sendNoteOn(channel, p, 1);
        this.litGuidePitches.add(p);
      }
    }
  }

  clearGuideLights(channel = 0): void {
    if (this.litGuidePitches.size === 0) return;
    for (const p of this.litGuidePitches) {
      this.sendNoteOff(channel, p);
    }
    this.litGuidePitches.clear();
  }
}

export const midiOutputBridge = new MidiOutputBridge();
