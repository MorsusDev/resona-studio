/**
 * Resona Studio Audio & Practice Engine:
 * - SpessaSynth WorkletSynthesizer + local MuseScore_General.sf3 (100% offline multi-tone piano)
 *   • Concert Grand, Soft Felt, Bright Studio, Electric Piano (Rhodes), Harpsichord + Custom .sf2/.sf3
 *   • Authentic CC64 sustain-pedal resonance + automatic fallback to SplendidGrandPiano
 * - Signalsmith Stretch WASM AudioWorklet (25%-150% time-stretch + -12..+12 st pitch shift)
 * - One-Hand Wait Mode (`both` | `R` | `L`) + 1/2-Bar Metronome Count-In
 * - Precision Metronome + Dual-Phase Polyrhythm Trainer (3:2, 4:3, 5:4, 5:3, 7:4)
 * - Real-Time Play-Along Accuracy Scoring + Bar-by-Bar Mastery Tracking
 * - Live USB / On-Screen MIDI Take Recorder
 */

import { SplendidGrandPiano } from "smplr";
import { Sequencer, WorkletSynthesizer } from "spessasynth_lib";
import { api, type MeasureMeta, type NoteEvent, type PedalSample } from "../api/client";
import {
  nativeAudioAllNotesOff,
  nativeAudioCc,
  nativeAudioNoteOff,
  nativeAudioNoteOn,
  sendWledKeys,
  type WledKeyLight,
} from "../desktop/tauriBridge";
import {
  foldPitchToKeyboardRange,
  getHandPalette,
  midiOutputBridge,
  type HandPaletteId,
  type MidiOutputMode,
} from "../midi/midiSettings";
import {
  applyRhythmicVariationToNotes,
  simplifySongArrangement,
  type ArrangementMode,
  type RhythmicVariationMode,
} from "../midi/songAnalytics";
import { masterClock } from "./masterClock";

export type WaitHandMode = "both" | "R" | "L";

export type PianoToneId =
  | "concert_grand"
  | "soft_felt"
  | "bright_studio"
  | "electric_piano"
  | "harpsichord"
  | "custom";

export const PIANO_TONES: ReadonlyArray<{
  id: PianoToneId;
  label: string;
  program: number;
}> = [
  { id: "concert_grand", label: "Concert Grand", program: 0 },
  { id: "soft_felt", label: "Soft Felt Piano", program: 0 },
  { id: "bright_studio", label: "Bright Studio", program: 1 },
  { id: "electric_piano", label: "Electric Piano", program: 4 },
  { id: "harpsichord", label: "Harpsichord", program: 6 },
];

export function pianoToneToProgram(tone: PianoToneId): number {
  return PIANO_TONES.find((t) => t.id === tone)?.program ?? 0;
}

interface PlaybackConfig {
  notes: NoteEvent[];
  pedals: PedalSample[];
  measures: MeasureMeta[];
  rhEnabled: boolean;
  lhEnabled: boolean;
  rhVolume: number;
  lhVolume: number;
  masterVolume: number;
  crossfade: number; // 0 = original audio only, 1 = synthesized piano only
  audioSyncOffsetMs: number; // -150..+150 ms micro-trim for original audio vs notes/synth
  transpose: number;
  metronomeEnabled: boolean;
  bpm: number;
  beatsPerBar: number;
  timeSignature: string;
  metronomeSubdiv: number;
  waitMode: boolean;
  waitHand: WaitHandMode;
  countInBars: 0 | 1 | 2;
  liveBypassLimiter: boolean;
  keyboardRangeLow: number;
  keyboardRangeHigh: number;
  octaveInOutOfRange: boolean;
  midiOutputMode: MidiOutputMode;
  midiOutputConnected: boolean;
  muteInternalOnMidiOut: boolean;
  midiThruToOutput: boolean;
  a4TuningCents: number;
  rhythmicVariation: RhythmicVariationMode;
  arrangementMode: ArrangementMode;
  reviewPlaybackMode: "score" | "take" | "both";
  reviewTakeNotes: NoteEvent[];
  nativeAudioActive: boolean;
  wledEnabled: boolean;
  handPaletteId: HandPaletteId;
}

export interface LatencyDiagnostics {
  midiHandlerMs: number;
  limiterDelayMs: number;
  audioBaseMs: number;
  audioOutputMs: number;
  totalEstimatedMs: number;
  bypassActive: boolean;
  latencyHint: string;
}

function createZeroDelaySoftClipCurve(samples = 4096): Float32Array<ArrayBuffer> {
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Transparent linear response up to ~0.75, silky tanh saturation near +/-1.0 (0.0 ms look-ahead)
    curve[i] = Math.tanh(x * 1.15) / Math.tanh(1.15);
  }
  return curve;
}

export interface PlayAlongMetrics {
  hits: number;
  misses: number;
  streak: number;
  bestStreak: number;
  accuracyPct: number;
  avgTimingMs: number;
}

interface StretchNodeLike extends AudioNode {
  addBuffers: (channelBuffers: Float32Array[]) => Promise<number>;
  schedule: (opts: {
    active?: boolean;
    input?: number;
    rate?: number;
    semitones?: number;
    loopStart?: number;
    loopEnd?: number;
    outputTime?: number;
  }) => Promise<void>;
  start: (when?: number, offset?: number, duration?: number, rate?: number, semitones?: number) => Promise<void>;
  stop: (when?: number) => Promise<void>;
}

/**
 * What the listener really hears, so the UI can say when a chosen tone can't play:
 *   "backup"       = no SoundFont loaded; the simple fallback piano plays every tone
 *   "missing_bank" = the chosen tone needs the studio bank, which isn't installed
 */
export type SoundStatus = "ok" | "backup" | "missing_bank";

export function isAcousticPianoTone(tone: PianoToneId): boolean {
  return tone === "concert_grand" || tone === "soft_felt" || tone === "bright_studio";
}

/**
 * Generates a natural stereo recital-hall impulse response (early reflections + warm damped tail).
 * Eliminates the metallic synthetic GM reverb and gives acoustic piano samples real room bloom.
 */
export function createConcertHallIR(ctx: BaseAudioContext, durationSec = 1.55): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(sr * durationSec));
  const ir = ctx.createBuffer(2, len, sr);
  // Deterministic PRNG so live playback and offline exports produce identical warm acoustic space
  let seed = 0x51a7f31d;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    // Warm early reflections (14ms..58ms) with stereo spread
    const earlyMs = ch === 0 ? [14, 23, 34, 46, 57] : [17, 27, 38, 49, 61];
    earlyMs.forEach((ms, idx) => {
      const s = Math.floor((ms / 1000) * sr);
      if (s < len) {
        data[s] += (0.28 / (idx + 1)) * (idx % 2 === 0 ? 1 : -1);
      }
    });

    // Diffused tail with progressive 1-pole lowpass damping (air/wood absorbs highs faster than lows)
    let lp = 0;
    const preDelay = Math.floor(0.018 * sr);
    for (let i = preDelay; i < len; i++) {
      const tNorm = (i - preDelay) / Math.max(1, len - preDelay);
      const decay = Math.pow(1 - tNorm, 2.35) * Math.exp(-3.4 * tNorm);
      // Cutoff gets warmer over time (alpha decreases as tail decays)
      const alpha = 0.28 - 0.19 * tNorm;
      lp = lp + alpha * (rand() - lp);
      data[i] += lp * decay * 0.42;
    }
  }
  return ir;
}

/**
 * Builds a minimal SMF Type-0 MIDI binary containing every unique (pitch, velocity) used by a piece
 * after a long initial rest. Passing it to SpessaSynth's Sequencer triggers `preloadSynth()` to
 * decode all needed SF3 Ogg Vorbis samples silently in RAM before playback starts — zero clicks.
 */
function buildPreloadMidi(program: number, pairs: Array<{ pitch: number; vel: number }>): ArrayBuffer {
  const track: number[] = [];
  // Program Change on channel 0 at tick 0
  track.push(0x00, 0xc0, program & 0x7f);
  // Long initial rest (VLQ 0x82, 0xf7, 0x00 = 48000 ticks = 100s @ 120 BPM) so notes never sound
  let first = true;
  for (const { pitch, vel } of pairs) {
    if (first) {
      track.push(0x82, 0xf7, 0x00);
      first = false;
    } else {
      track.push(0x00);
    }
    track.push(0x90, pitch & 0x7f, Math.max(1, Math.min(127, vel)) & 0x7f);
    track.push(0x01, 0x80, pitch & 0x7f, 0x00);
  }
  // End of track
  track.push(0x00, 0xff, 0x2f, 0x00);

  const len = track.length;
  const out = new Uint8Array(14 + 8 + len);
  // MThd header (format 0, 1 track, 480 TPQ)
  out.set([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0], 0);
  // MTrk header
  out.set([0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff], 14);
  out.set(track, 22);
  return out.buffer;
}

class PianoAudioEngine {
  private spessa: WorkletSynthesizer | null = null;
  private preloaderSeq: Sequencer | null = null;
  private spessaReady = false;
  private pianoBankReady = false;
  private gmBankReady = false;
  private gmBankLoading: Promise<void> | null = null;
  private gmBankMissing = false;
  private soundStatus: SoundStatus = "ok";
  private nativeVolumes: [number, number] | null = null;
  private spessaFilter: BiquadFilterNode | null = null;
  private spessaDryGain: GainNode | null = null;
  private spessaWetGain: GainNode | null = null;
  private spessaReverb: ConvolverNode | null = null;
  private spessaGain: GainNode | null = null;
  private spessaLimiter: DynamicsCompressorNode | null = null;
  private spessaSoftClip: WaveShaperNode | null = null;
  private bypassWired = false;
  private lastMidiHandlerMs = 0;
  private activeMidiOutOffs: Array<{ channel: number; pitch: number; offSongTime: number }> = [];
  private loopRoundHits = 0;
  private loopRoundMisses = 0;
  private loopRoundAttempted = false;
  private cachedSoundFont: ArrayBuffer | null = null;
  private customSoundFontName: string | null = null;
  private activeTone: PianoToneId = "concert_grand";
  private lastPedalMidi = -1;

  private piano: SplendidGrandPiano | null = null;
  private pianoReady = false;
  private loadingPromise: Promise<void> | null = null;
  private playSessionToken = 0;

  private stretchNode: StretchNodeLike | null = null;
  private stretchGain: GainNode | null = null;
  private stretchReady = false;
  private stretchWasActive = false;
  private stretchLoadingToken = -1;
  private origBufferSource: AudioBufferSourceNode | null = null;
  private origGainNode: GainNode | null = null;
  private origBufferReady = false;
  private origBufferLoadingToken = -1;
  private audioLoadToken = 0;
  private audioEl: HTMLAudioElement | null = null;
  private originalAudioUrl: string | null = null;
  private decodedAudioCache = new Map<string, AudioBuffer>();
  private warmedZones = new Set<string>();
  private isWarmingSamples = false;
  private activePreloadPromise: Promise<void> | null = null;

  private schedulerTimer: number | null = null;
  private schedulerWorker: Worker | null = null;
  private schedulerWorkerUrl: string | null = null;
  private countInTimers: number[] = [];
  private scheduledIds = new Set<string>();
  private waitedNoteIds = new Set<string>();
  private activeSongNoteOffs: Array<{ pitch: number; offSongTime: number }> = [];
  private lastScheduledTime = -1;
  private lastMetroStep = -1;
  private waitPausedForTime: number | null = null;
  private expectedWaitPitches = new Set<number>();
  private pendingWaitChord: NoteEvent[] = [];
  private waitTriggeredMidiOutOffs = new Map<number, { channel: number; pitch: number }>();
  private userPressedPitches = new Set<number>();
  // Edge-triggered fresh key strikes (pitch -> performance.now() ms) consumed 1-for-1 in Wait Mode
  // so holding a key down can never satisfy repeated occurrences of the same pitch.
  private unconsumedUserStrikes = new Map<number, number>();

  // Play-Along Accuracy & Bar-by-Bar Mastery
  private scoredNoteIds = new Set<string>();
  private recentHitPitches = new Map<number, number>();
  private hits = 0;
  private misses = 0;
  private streak = 0;
  private bestStreak = 0;
  private timingErrorSumMs = 0;
  private barStats = new Map<number, { hits: number; total: number }>();
  private metricsListener: ((m: PlayAlongMetrics) => void) | null = null;
  private countInListener: ((label: string | null) => void) | null = null;
  private barMasteryListener: ((measureNum: number, pct: number) => void) | null = null;
  private soundStatusListener: ((status: SoundStatus) => void) | null = null;

  // Live USB / On-screen MIDI Take Recorder
  private isRecordingTake = false;
  private takeStartMs = 0;
  private takeOpenNotes = new Map<number, { onset: number; velocity: number }>();
  private takeFinishedNotes: NoteEvent[] = [];

  // Silent Practice-Stage Run Capture (notes + CC64 sustain pedals for Post-Run DTW Review)
  private isCapturingPractice = false;
  private practiceCaptureStartSongSec = 0;
  private practiceCaptureStartMs = 0;
  private practiceOpenNotes = new Map<number, { onset: number; velocity: number }>();
  private practiceFinishedNotes: NoteEvent[] = [];
  private practicePedalSamples: PedalSample[] = [];
  private effectiveNotesCache: NoteEvent[] = [];
  private scheduledReviewIds = new Set<string>();
  private lastWledSig = "";

  private cfg: PlaybackConfig = {
    notes: [],
    pedals: [],
    measures: [],
    rhEnabled: true,
    lhEnabled: true,
    rhVolume: 1.0,
    lhVolume: 0.9,
    masterVolume: 0.95,
    crossfade: 1.0,
    audioSyncOffsetMs: 0,
    transpose: 0,
    metronomeEnabled: false,
    bpm: 120,
    beatsPerBar: 4,
    timeSignature: "4/4",
    metronomeSubdiv: 1,
    waitMode: false,
    waitHand: "both",
    countInBars: 0,
    liveBypassLimiter: true,
    keyboardRangeLow: 21,
    keyboardRangeHigh: 108,
    octaveInOutOfRange: true,
    midiOutputMode: "off",
    midiOutputConnected: false,
    muteInternalOnMidiOut: true,
    midiThruToOutput: false,
    a4TuningCents: 0,
    rhythmicVariation: "straight",
    arrangementMode: "original",
    reviewPlaybackMode: "score",
    reviewTakeNotes: [],
    nativeAudioActive: false,
    wledEnabled: false,
    handPaletteId: "classic",
  };

  // Standalone metronome & Polyrhythm trainer
  private freeMetroTimer: number | null = null;
  private freeMetroNextTime = 0;
  private freeMetroStep = 0;
  private freeMetroBeatCallback: ((beatIdx: number, isAccent: boolean) => void) | null = null;

  private polyTimer: number | null = null;
  private polyNextA = 0;
  private polyNextB = 0;
  private polyStepA = 0;
  private polyStepB = 0;

  setListeners(opts: {
    onMetrics?: (m: PlayAlongMetrics) => void;
    onCountIn?: (label: string | null) => void;
    onBarMastery?: (measureNum: number, pct: number) => void;
    onSoundStatus?: (status: SoundStatus) => void;
  }): void {
    if (opts.onMetrics) this.metricsListener = opts.onMetrics;
    if (opts.onCountIn) this.countInListener = opts.onCountIn;
    if (opts.onBarMastery) this.barMasteryListener = opts.onBarMastery;
    if (opts.onSoundStatus) this.soundStatusListener = opts.onSoundStatus;
  }

  getMetrics(): PlayAlongMetrics {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      streak: this.streak,
      bestStreak: this.bestStreak,
      accuracyPct: total > 0 ? Math.round((this.hits / total) * 1000) / 10 : 100,
      avgTimingMs: this.hits > 0 ? Math.round(this.timingErrorSumMs / this.hits) : 0,
    };
  }

  resetMetrics(): void {
    this.scoredNoteIds.clear();
    this.recentHitPitches.clear();
    this.barStats.clear();
    this.hits = 0;
    this.misses = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.timingErrorSumMs = 0;
    this.loopRoundHits = 0;
    this.loopRoundMisses = 0;
    this.loopRoundAttempted = false;
    this.emitMetrics();
  }

  recordMidiInputLatency(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0 && ms < 250) {
      this.lastMidiHandlerMs = Math.round(ms * 10) / 10;
    }
  }

  getLatencyDiagnostics(): LatencyDiagnostics {
    const audio = masterClock.getAudioLatencyBreakdown();
    const limiterDelayMs = this.cfg.liveBypassLimiter ? 0 : 6.0;
    const workletBlockMs = 2.9; // 128 samples @ 44.1 kHz
    const total =
      Math.round((this.lastMidiHandlerMs + workletBlockMs + limiterDelayMs + audio.totalMs) * 10) / 10;
    return {
      midiHandlerMs: this.lastMidiHandlerMs,
      limiterDelayMs,
      audioBaseMs: audio.baseMs,
      audioOutputMs: audio.outputMs,
      totalEstimatedMs: total,
      bypassActive: this.cfg.liveBypassLimiter,
      latencyHint: masterClock.getPreferredLatencyHint(),
    };
  }

  /** Evaluates whether the just-finished loop round was clean (<=1 miss/extra) and resets counters. */
  consumeLoopRoundWasClean(requirePlayed = true): boolean {
    const clean = (!requirePlayed || this.loopRoundAttempted || this.loopRoundHits > 0) && this.loopRoundMisses <= 1;
    this.loopRoundHits = 0;
    this.loopRoundMisses = 0;
    this.loopRoundAttempted = false;
    return clean;
  }

  private mapPlayablePitch(rawPitch: number): number | null {
    const transposed = Math.max(21, Math.min(108, rawPitch + this.cfg.transpose));
    const low = this.cfg.keyboardRangeLow;
    const high = this.cfg.keyboardRangeHigh;
    if (transposed >= low && transposed <= high) return transposed;
    if (this.cfg.octaveInOutOfRange) {
      return foldPitchToKeyboardRange(transposed, low, high, true);
    }
    return null; // Physically unreachable on user's compact keyboard -> skip in Wait Mode
  }

  getEffectiveNotes(): NoteEvent[] {
    return this.effectiveNotesCache;
  }

  private rebuildEffectiveNotes(): void {
    const activeOnly = this.cfg.notes.filter((n) => !n.deactivated);
    const arranged = simplifySongArrangement(
      activeOnly,
      this.cfg.measures,
      this.cfg.arrangementMode,
      this.cfg.timeSignature
    );
    this.effectiveNotesCache = applyRhythmicVariationToNotes(
      arranged,
      this.cfg.rhythmicVariation,
      this.cfg.measures,
      this.cfg.bpm
    );
  }

  private pushWledFrame(nowSong: number): void {
    if (!this.cfg.wledEnabled) return;
    const pal = getHandPalette(this.cfg.handPaletteId);
    const hexToRgb = (hex: number): [number, number, number] => [
      (hex >> 16) & 0xff,
      (hex >> 8) & 0xff,
      hex & 0xff,
    ];
    const [rhR, rhG, rhB] = hexToRgb(pal.rhBrightHex);
    const [lhR, lhG, lhB] = hexToRgb(pal.lhBrightHex);
    const lights: WledKeyLight[] = [];
    const seen = new Set<number>();

    // Live pressed keys glow emerald
    this.userPressedPitches.forEach((p) => {
      if (p >= 21 && p <= 108 && !seen.has(p)) {
        seen.add(p);
        lights.push({ pitch: p, r: 92, g: 232, b: 164 });
      }
    });
    // Wait-mode targets glow warm white-emerald
    this.expectedWaitPitches.forEach((p) => {
      if (p >= 21 && p <= 108 && !seen.has(p)) {
        seen.add(p);
        lights.push({ pitch: p, r: 120, g: 245, b: 190 });
      }
    });
    // Active / imminent notes glow in RH / LH hand palette
    const notes = this.effectiveNotesCache;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.onset > nowSong + 0.12) break;
      if (n.offset < nowSong) continue;
      if ((n.hand === "L" && !this.cfg.lhEnabled) || (n.hand === "R" && !this.cfg.rhEnabled)) continue;
      const p = Math.max(21, Math.min(108, n.pitch + this.cfg.transpose));
      if (seen.has(p)) continue;
      seen.add(p);
      lights.push(
        n.hand === "L"
          ? { pitch: p, r: lhR, g: lhG, b: lhB }
          : { pitch: p, r: rhR, g: rhG, b: rhB }
      );
    }
    const sig = lights.map((l) => `${l.pitch}:${l.r}`).join(",");
    if (sig !== this.lastWledSig) {
      this.lastWledSig = sig;
      sendWledKeys(lights);
    }
  }

  /** Returns the target pitches expected at or just ahead of `nowSec` for the Practice Stage chord bar. */
  getNextTargetPitches(nowSec: number): number[] {
    if (this.expectedWaitPitches.size > 0) {
      return Array.from(this.expectedWaitPitches).sort((a, b) => a - b);
    }
    const notes = this.effectiveNotesCache;
    if (!notes.length) return [];
    // Find first active or upcoming chord cluster within [-0.08s, +1.5s]
    let anchor: number | null = null;
    const out = new Set<number>();
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if ((n.hand === "L" && !this.cfg.lhEnabled) || (n.hand === "R" && !this.cfg.rhEnabled)) continue;
      if (n.onset < nowSec - 0.08) continue;
      if (n.onset > nowSec + 1.5) break;
      if (anchor === null) anchor = n.onset;
      if (n.onset - anchor <= 0.045) {
        const mapped = this.mapPlayablePitch(n.pitch);
        if (mapped !== null) out.add(mapped);
      } else {
        break;
      }
    }
    return Array.from(out).sort((a, b) => a - b);
  }

  // --- Silent Practice-Stage Run Capture (for automatic Post-Run Piano Roll Review) ---
  startPracticeRunCapture(songStartSec: number): void {
    this.isCapturingPractice = true;
    this.practiceCaptureStartSongSec = songStartSec;
    this.practiceCaptureStartMs = performance.now();
    this.practiceOpenNotes.clear();
    this.practiceFinishedNotes = [];
    this.practicePedalSamples = [];
  }

  recordPracticePedal(cc64: number): void {
    if (!this.isCapturingPractice) return;
    const tSec = Math.max(0, (performance.now() - this.practiceCaptureStartMs) / 1000);
    const prev = this.practicePedalSamples[this.practicePedalSamples.length - 1];
    if (prev && tSec - prev.time < 0.04 && Math.abs(prev.cc64 - cc64) < 0.05) return;
    this.practicePedalSamples.push({
      time: Math.round(tSec * 1000) / 1000,
      cc64: Math.round(cc64 * 1000) / 1000,
      cc66: 0,
      cc67: 0,
    });
  }

  stopPracticeRunCapture(): {
    startSongSec: number;
    endSongSec: number;
    notes: NoteEvent[];
    pedals: PedalSample[];
  } {
    this.isCapturingPractice = false;
    const nowRelSec = Math.max(0.08, (performance.now() - this.practiceCaptureStartMs) / 1000);
    this.practiceOpenNotes.forEach((info, pitch) => {
      this.practiceFinishedNotes.push({
        id: `pr_${Math.random().toString(36).slice(2, 9)}`,
        pitch,
        onset: info.onset,
        offset: Math.max(info.onset + 0.07, nowRelSec),
        velocity: info.velocity,
        hand: pitch < 60 ? "L" : "R",
      });
    });
    this.practiceOpenNotes.clear();
    const notes = [...this.practiceFinishedNotes].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
    const pedals = [...this.practicePedalSamples];
    const endSongSec = Math.max(this.practiceCaptureStartSongSec + 0.5, masterClock.getTime());
    return {
      startSongSec: this.practiceCaptureStartSongSec,
      endSongSec,
      notes,
      pedals,
    };
  }

  /** Step forward (+1) or backward (-1) by one chord cluster and audition it briefly. */
  stepThrough(direction: 1 | -1): number | null {
    const notes = this.effectiveNotesCache;
    if (!notes || notes.length === 0) return null;

    // Group active-hand notes into simultaneous chord events (<= 40ms)
    const clusters: Array<{ time: number; notes: NoteEvent[] }> = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if ((n.hand === "L" && !this.cfg.lhEnabled) || (n.hand === "R" && !this.cfg.rhEnabled)) continue;
      const last = clusters[clusters.length - 1];
      if (last && n.onset - last.time <= 0.04) {
        last.notes.push(n);
      } else {
        clusters.push({ time: n.onset, notes: [n] });
      }
    }
    if (clusters.length === 0) return null;

    const now = masterClock.getTime();
    let targetIdx = 0;
    if (direction > 0) {
      const idx = clusters.findIndex((c) => c.time > now + 0.025);
      targetIdx = idx === -1 ? clusters.length - 1 : idx;
    } else {
      targetIdx = 0;
      for (let i = clusters.length - 1; i >= 0; i--) {
        if (clusters[i].time < now - 0.025) {
          targetIdx = i;
          break;
        }
      }
    }

    const target = clusters[targetIdx];
    this.pauseTransport();
    this.seekTransport(target.time);

    void (this.isExternalPlaybackMuted() ? Promise.resolve() : this.ensurePianoLoaded()).then(() => {
      const ctx = masterClock.ensureContext();
      const base = ctx.currentTime + 0.005;
      const guidePitches = new Set<number>();
      for (const n of target.notes) {
        const eff = Math.max(21, Math.min(108, n.pitch + this.cfg.transpose));
        const vel = this.computeScheduledVelocity(n);
        if (!this.isExternalPlaybackMuted()) {
          this.playLiveNote(eff, vel, 0.55, base, 1);
        }
        if (this.cfg.midiOutputMode === "playback" && this.cfg.midiOutputConnected) {
          const ch = n.hand === "L" ? 1 : 0;
          midiOutputBridge.sendNoteOn(ch, eff, vel);
          window.setTimeout(() => midiOutputBridge.sendNoteOff(ch, eff), 520);
        } else if (this.cfg.midiOutputMode === "guide_lights") {
          guidePitches.add(eff);
        }
      }
      if (this.cfg.midiOutputMode === "guide_lights") {
        midiOutputBridge.syncGuideLights(guidePitches);
      }
    });

    return target.time;
  }

  private emitMetrics(): void {
    this.metricsListener?.(this.getMetrics());
  }

  private recordBarResult(timeSec: number, isHit: boolean): void {
    const m = this.cfg.measures.find((x) => timeSec >= x.start_sec && timeSec < x.end_sec);
    if (!m) return;
    const prev = this.barStats.get(m.number) ?? { hits: 0, total: 0 };
    const next = { hits: prev.hits + (isHit ? 1 : 0), total: prev.total + 1 };
    this.barStats.set(m.number, next);
    const pct = Math.round((next.hits / next.total) * 100);
    this.barMasteryListener?.(m.number, pct);
  }

  // --- USB / On-screen MIDI Take Recorder ---
  startMidiTake(): void {
    this.isRecordingTake = true;
    this.takeStartMs = performance.now();
    this.takeOpenNotes.clear();
    this.takeFinishedNotes = [];
  }

  stopMidiTake(): NoteEvent[] {
    this.isRecordingTake = false;
    const nowSec = (performance.now() - this.takeStartMs) / 1000;
    this.takeOpenNotes.forEach((info, pitch) => {
      this.takeFinishedNotes.push({
        id: `tk_${Math.random().toString(36).slice(2, 9)}`,
        pitch,
        onset: info.onset,
        offset: Math.max(info.onset + 0.08, nowSec),
        velocity: info.velocity,
        hand: pitch < 60 ? "L" : "R",
      });
    });
    this.takeOpenNotes.clear();
    return [...this.takeFinishedNotes].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  }

  isPitchRecentlyHit(pitch: number): boolean {
    const exp = this.recentHitPitches.get(pitch);
    if (!exp) return false;
    if (performance.now() > exp) {
      this.recentHitPitches.delete(pitch);
      return false;
    }
    return true;
  }

  getActiveTone(): PianoToneId {
    return this.activeTone;
  }

  getCustomSoundFontName(): string | null {
    return this.customSoundFontName;
  }

  getSoundFontEngineLabel(): string {
    if (this.spessaReady) {
      if (this.activeTone === "custom" && this.customSoundFontName) return this.customSoundFontName;
      if (this.pianoBankReady && isAcousticPianoTone(this.activeTone)) return "Salamander C5 Grand";
      return "SpessaSynth SF3";
    }
    if (this.pianoReady) return "Splendid Grand";
    return "Loading...";
  }

  async getCachedSoundFontBuffer(tone?: PianoToneId): Promise<ArrayBuffer | null> {
    const targetTone = tone ?? this.activeTone;
    if (targetTone === "custom" && this.cachedSoundFont) {
      return this.cachedSoundFont;
    }
    if (isAcousticPianoTone(targetTone)) {
      const pianoBuf = await this.getCachedPianoSoundFontBuffer();
      if (pianoBuf && pianoBuf.byteLength > 100_000) return pianoBuf;
    }
    try {
      const res = await fetch(api.defaultSoundFontUrl());
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }

  async getCachedPianoSoundFontBuffer(): Promise<ArrayBuffer | null> {
    try {
      const res = await fetch(api.pianoSoundFontUrl());
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }

  private async ensureGmBankLoaded(): Promise<void> {
    if (this.gmBankReady || !this.spessa || !this.spessaReady) return;
    if (this.gmBankLoading) return this.gmBankLoading;
    this.gmBankLoading = (async () => {
      try {
        const gmBuf = await this.getCachedSoundFontBuffer("electric_piano");
        if (gmBuf && gmBuf.byteLength > 100_000 && this.spessa) {
          await this.spessa.soundBankManager.addSoundBank(gmBuf, "main", 0);
          this.gmBankReady = true;
          this.applyToneVoicing();
        }
      } finally {
        this.gmBankLoading = null;
        this.gmBankMissing = !this.gmBankReady;
        this.updateSoundStatus();
      }
    })();
    return this.gmBankLoading;
  }

  private updateSoundBankPriority(): void {
    if (!this.spessa || !this.spessaReady) return;
    const loaded = new Set(this.spessa.soundBankManager.priorityOrder);
    let order: string[];
    if (this.activeTone === "custom" && loaded.has("custom")) {
      order = ["custom", "piano", "main"];
    } else if (isAcousticPianoTone(this.activeTone) && this.pianoBankReady && loaded.has("piano")) {
      order = ["piano", "main", "custom"];
    } else {
      order = ["main", "piano", "custom"];
    }
    const filtered = order.filter((id) => loaded.has(id));
    if (filtered.length > 0) {
      this.spessa.soundBankManager.priorityOrder = filtered;
    }
  }

  private connectSpessaAudioChain(ctx: AudioContext, synth: WorkletSynthesizer): void {
    const filter = ctx.createBiquadFilter();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const reverb = ctx.createConvolver();
    reverb.buffer = createConcertHallIR(ctx, 1.55);

    const gain = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.5;
    limiter.knee.value = 8;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;

    const softClip = ctx.createWaveShaper();
    softClip.curve = createZeroDelaySoftClipCurve();
    softClip.oversample = "none"; // 0.0 ms latency soft saturation

    synth.connect(filter);
    filter.connect(dryGain);
    filter.connect(reverb);
    reverb.connect(wetGain);
    dryGain.connect(gain);
    wetGain.connect(gain);

    this.spessa = synth;
    try {
      const seq = new Sequencer(synth);
      seq.skipToFirstNoteOn = false;
      seq.pause();
      this.preloaderSeq = seq;
    } catch {
      this.preloaderSeq = null;
    }
    this.spessaFilter = filter;
    this.spessaDryGain = dryGain;
    this.spessaWetGain = wetGain;
    this.spessaReverb = reverb;
    this.spessaGain = gain;
    this.spessaLimiter = limiter;
    this.spessaSoftClip = softClip;
    this.spessaReady = true;
    this.applyOutputLimiterRouting(ctx);
  }

  private applyOutputLimiterRouting(ctx: AudioContext): void {
    if (!this.spessaGain || !this.spessaLimiter || !this.spessaSoftClip) return;
    try {
      this.spessaGain.disconnect();
      this.spessaLimiter.disconnect();
      this.spessaSoftClip.disconnect();
    } catch {
      // ignore if not connected yet
    }
    if (this.cfg.liveBypassLimiter) {
      this.spessaGain.connect(this.spessaSoftClip);
      this.spessaSoftClip.connect(ctx.destination);
      this.bypassWired = true;
    } else {
      this.spessaGain.connect(this.spessaLimiter);
      this.spessaLimiter.connect(ctx.destination);
      this.bypassWired = false;
    }
  }

  private updateSoundStatus(): void {
    const needsGm = !isAcousticPianoTone(this.activeTone) && this.activeTone !== "custom";
    const next: SoundStatus = !this.spessaReady
      ? "backup"
      : needsGm && !this.gmBankReady && this.gmBankMissing
      ? "missing_bank"
      : "ok";
    if (next === this.soundStatus) return;
    this.soundStatus = next;
    this.soundStatusListener?.(next);
  }

  private getActiveProgram(): number {
    const useSalamander = this.pianoBankReady && isAcousticPianoTone(this.activeTone);
    return this.activeTone === "custom" || useSalamander ? 0 : pianoToneToProgram(this.activeTone);
  }

  private applyToneVoicing(): void {
    const prog = this.getActiveProgram();
    if (this.spessa && this.spessaReady) {
      this.updateSoundBankPriority();
      this.spessa.stopAll(false);
      // Ch 0 = Song playback (CC7 tracks crossfade), Ch 1 = Live user keyboard/USB MIDI (always full volume)
      for (const ch of [0, 1]) {
        this.spessa.programChange(ch, prog);
        this.spessa.controllerChange(ch, 11, 127);
        this.spessa.controllerChange(ch, 91, 0);
        this.spessa.controllerChange(ch, 93, 0);
      }
      this.spessa.controllerChange(1, 7, 127);
      this.syncPlaybackChannelVolume();
      this.applyMasterFineTuning();
    }
    const ctx = masterClock.getContext();
    if (this.spessaFilter && this.spessaGain && ctx) {
      const now = ctx.currentTime;
      if (this.activeTone === "soft_felt") {
        this.spessaFilter.type = "lowpass";
        this.spessaFilter.frequency.setTargetAtTime(1650, now, 0.02);
        this.spessaFilter.Q.setTargetAtTime(0.55, now, 0.02);
      } else if (this.activeTone === "bright_studio") {
        this.spessaFilter.type = "highshelf";
        this.spessaFilter.frequency.setTargetAtTime(2600, now, 0.02);
        this.spessaFilter.gain.setTargetAtTime(3.0, now, 0.02);
      } else if (this.activeTone === "concert_grand") {
        this.spessaFilter.type = "lowshelf";
        this.spessaFilter.frequency.setTargetAtTime(190, now, 0.02);
        this.spessaFilter.gain.setTargetAtTime(1.6, now, 0.02);
      } else {
        this.spessaFilter.type = "allpass";
        this.spessaFilter.frequency.setTargetAtTime(1000, now, 0.02);
      }
      if (this.spessaDryGain && this.spessaWetGain) {
        const wetAmt =
          this.activeTone === "concert_grand"
            ? 0.24
            : this.activeTone === "soft_felt"
            ? 0.18
            : this.activeTone === "bright_studio"
            ? 0.16
            : 0.12;
        this.spessaDryGain.gain.setTargetAtTime(1.0, now, 0.02);
        this.spessaWetGain.gain.setTargetAtTime(wetAmt, now, 0.02);
      }
      this.syncSpessaOutputGain();
    }
  }

  private applyMasterFineTuning(): void {
    if (!this.spessa || !this.spessaReady) return;
    // MIDI RPN 0,1 (Master Fine Tuning): 8192 = 0 cents, +/-8192 = +/-100 cents
    const cents = Math.max(-60, Math.min(60, this.cfg.a4TuningCents || 0));
    const val14 = Math.max(0, Math.min(16383, Math.round(8192 + (cents / 100) * 8192)));
    const msb = (val14 >> 7) & 0x7f;
    const lsb = val14 & 0x7f;
    for (const ch of [0, 1] as const) {
      this.spessa.controllerChange(ch, 101, 0);
      this.spessa.controllerChange(ch, 100, 1);
      this.spessa.controllerChange(ch, 6, msb);
      this.spessa.controllerChange(ch, 38, lsb);
      this.spessa.controllerChange(ch, 101, 127);
      this.spessa.controllerChange(ch, 100, 127);
    }
  }

  /** The native synth has its own output, so the mix fader and master volume reach it as CC7 (squared by the synth). */
  private syncNativeVolumes(): void {
    if (!this.cfg.nativeAudioActive) {
      this.nativeVolumes = null;
      return;
    }
    const master = Math.sqrt(Math.max(0, Math.min(1, this.cfg.masterVolume)));
    const next: [number, number] = [
      Math.round(127 * master * Math.pow(this.cfg.crossfade, 0.7)), // Ch 0 = song playback
      Math.round(127 * master), // Ch 1 = live keyboard
    ];
    for (const ch of [0, 1] as const) {
      if (this.nativeVolumes?.[ch] !== next[ch]) nativeAudioCc(ch, 7, next[ch]);
    }
    this.nativeVolumes = next;
  }

  private syncPlaybackChannelVolume(): void {
    if (!this.spessa || !this.spessaReady) return;
    // Scale song playback volume smoothly via CC7 so note velocities & cached SF3 velocity layers never shift!
    const cc7 = Math.max(0, Math.min(127, Math.round(127 * Math.pow(this.cfg.crossfade, 0.7))));
    this.spessa.controllerChange(0, 7, cc7);
  }

  private syncSpessaOutputGain(): void {
    this.syncPlaybackChannelVolume();
    const ctx = masterClock.getContext();
    if (!this.spessaGain || !ctx || this.isWarmingSamples) return;
    const useSalamander = this.pianoBankReady && isAcousticPianoTone(this.activeTone);
    // Dedicated Salamander C5 samples are hotter than MuseScore GM; calibrate both to match Full Mix cleanly
    const voicingMakeup = useSalamander
      ? this.activeTone === "soft_felt"
        ? 2.85
        : this.activeTone === "bright_studio"
        ? 2.55
        : 2.65
      : this.activeTone === "soft_felt"
      ? 4.0
      : this.activeTone === "bright_studio"
      ? 3.7
      : 3.6;
    const targetGain = Math.max(0, voicingMakeup * this.cfg.masterVolume);
    this.spessaGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.015);
  }

  setPianoTone(tone: PianoToneId): void {
    this.activeTone = tone;
    if (!isAcousticPianoTone(tone) && tone !== "custom" && !this.gmBankReady && this.spessaReady) {
      void this.ensureGmBankLoaded();
    }
    this.applyToneVoicing();
    if (this.spessaReady) this.updateSoundStatus();
  }

  async loadCustomSoundFont(file: File): Promise<string> {
    await this.ensurePianoLoaded();
    const buf = await file.arrayBuffer();
    this.cachedSoundFont = buf.slice(0);
    if (!this.spessa || !this.spessaReady) {
      const ctx = masterClock.ensureContext();
      await ctx.audioWorklet.addModule("/spessasynth_processor.min.js");
      const synth = new WorkletSynthesizer(ctx);
      await synth.isReady;
      this.connectSpessaAudioChain(ctx, synth);
    }
    await this.spessa!.soundBankManager.addSoundBank(buf, "custom", 0);
    this.customSoundFontName = file.name.replace(/\.(sf2|sf3|dls)$/i, "");
    this.activeTone = "custom";
    this.applyToneVoicing();
    this.updateSoundStatus();
    return this.customSoundFontName;
  }

  private isExternalPlaybackMuted(): boolean {
    return (
      this.cfg.midiOutputMode === "playback" &&
      this.cfg.midiOutputConnected &&
      this.cfg.muteInternalOnMidiOut
    );
  }

  sendSustainPedal(value01: number, channel: 0 | 1 | "both" = "both", nativeDelayMs = 0): void {
    const midiVal = Math.max(0, Math.min(127, Math.round(value01 * 127)));
    const crossedGate = (midiVal >= 64) !== (this.lastPedalMidi >= 64);
    const significantChange =
      crossedGate || Math.abs(midiVal - this.lastPedalMidi) >= 4 || midiVal === 0 || midiVal === 127;

    if (this.cfg.midiOutputMode === "playback" && (channel === 0 || channel === "both") && significantChange) {
      midiOutputBridge.sendCC(0, 64, midiVal);
      midiOutputBridge.sendCC(1, 64, midiVal);
    }
    if (this.isExternalPlaybackMuted()) {
      if (channel === 0 || channel === "both") {
        this.lastPedalMidi = midiVal;
      }
      return;
    }

    if (this.cfg.nativeAudioActive) {
      if (channel === 0 && significantChange) nativeAudioCc(0, 64, midiVal, nativeDelayMs);
      else if (channel === "both") {
        nativeAudioCc(0, 64, midiVal, nativeDelayMs);
        nativeAudioCc(1, 64, midiVal, 0);
      } else if (channel === 1) {
        nativeAudioCc(1, 64, midiVal, 0);
      }
    }
    if (channel === 0 && !significantChange) return;
    if (channel === 0 || channel === "both") {
      this.lastPedalMidi = midiVal;
      if (this.spessa && this.spessaReady) {
        this.spessa.controllerChange(0, 64, midiVal, { time: 0 });
      }
    }
    if ((channel === 1 || channel === "both") && this.spessa && this.spessaReady) {
      this.spessa.controllerChange(1, 64, midiVal, { time: 0 });
    }
  }

  playChordPreview(pitches: number[], arpeggiateMs = 24, durationSec = 1.15): void {
    const ctx = masterClock.ensureContext();
    void this.ensurePianoLoaded().then(() => {
      if (ctx.state === "suspended") void ctx.resume();
      const base = ctx.currentTime + 0.015;
      pitches.forEach((p, idx) => {
        this.playLiveNote(p, 88, durationSec, base + (idx * arpeggiateMs) / 1000);
      });
    });
  }

  async ensurePianoLoaded(): Promise<void> {
    if (this.spessaReady || this.pianoReady) return;
    if (this.loadingPromise) return this.loadingPromise;
    const ctx = masterClock.ensureContext();
    this.loadingPromise = (async () => {
      // 1. Primary: Offline local SpessaSynth + Dedicated Salamander C5 Concert Grand (.sf3)
      // Lazy-load the 40 MB GM bank only if Salamander isn't installed or user picks Electric Piano / Harpsichord
      try {
        const pianoBuf = await this.getCachedPianoSoundFontBuffer();
        const hasPiano = Boolean(pianoBuf && pianoBuf.byteLength > 100_000);
        const needGmNow = !hasPiano || (!isAcousticPianoTone(this.activeTone) && this.activeTone !== "custom");
        const gmBuf = needGmNow ? await this.getCachedSoundFontBuffer("electric_piano") : null;
        const hasGm = Boolean(gmBuf && gmBuf.byteLength > 100_000);
        if (hasPiano || hasGm) {
          await ctx.audioWorklet.addModule("/spessasynth_processor.min.js");
          const synth = new WorkletSynthesizer(ctx);
          await synth.isReady;
          if (hasGm && gmBuf) {
            await synth.soundBankManager.addSoundBank(gmBuf, "main", 0);
            this.gmBankReady = true;
          }
          this.gmBankMissing = needGmNow && !hasGm;
          if (hasPiano && pianoBuf) {
            await synth.soundBankManager.addSoundBank(pianoBuf, "piano", 0);
            this.pianoBankReady = true;
          }
          this.connectSpessaAudioChain(ctx, synth);
          this.applyToneVoicing();
          this.updateSoundStatus();
          // Immediately warm the loaded song's opening samples in the background so Play starts instantly
          void this.preloadInBackground();
          return;
        }
      } catch (err) {
        console.warn("SpessaSynth SF3 init fell back to SplendidGrandPiano:", err);
        this.spessaReady = false;
      }

      // 2. Automatic Fallback: SplendidGrandPiano sampler
      try {
        const inst = new SplendidGrandPiano(ctx, { volume: 100 });
        await inst.load;
        this.piano = inst;
        this.pianoReady = true;
      } catch {
        this.pianoReady = false;
        this.loadingPromise = null;
      }
      this.updateSoundStatus();
    })();
    return this.loadingPromise;
  }

  /** Hot-load newly downloaded local SoundFonts after clicking Install in AI -> Local Add-Ons. */
  async reloadSoundFonts(): Promise<void> {
    this.warmedZones.clear();
    if (this.spessa && this.spessaReady) {
      const pianoBuf = await this.getCachedPianoSoundFontBuffer();
      if (pianoBuf && pianoBuf.byteLength > 100_000) {
        await this.spessa.soundBankManager.addSoundBank(pianoBuf, "piano", 0);
        this.pianoBankReady = true;
      } else {
        const gmBuf = await this.getCachedSoundFontBuffer("electric_piano");
        if (gmBuf && gmBuf.byteLength > 100_000) {
          await this.spessa.soundBankManager.addSoundBank(gmBuf, "main", 0);
          this.gmBankReady = true;
        }
      }
      // A tone picked before its bank was installed starts working without picking it again
      if (!isAcousticPianoTone(this.activeTone) && this.activeTone !== "custom") await this.ensureGmBankLoaded();
      this.applyToneVoicing();
      this.updateSoundStatus();
      void this.preloadInBackground();
      return;
    }
    this.pianoReady = false;
    this.loadingPromise = null;
    await this.ensurePianoLoaded();
  }

  updateConfig(partial: Partial<PlaybackConfig>): void {
    const prevTranspose = this.cfg.transpose;
    const prevCrossfade = this.cfg.crossfade;
    const prevSyncOffset = this.cfg.audioSyncOffsetMs;
    const prevBypass = this.cfg.liveBypassLimiter;
    const prevOutMode = this.cfg.midiOutputMode;
    const prevExtMuted = this.isExternalPlaybackMuted();
    const prevCents = this.cfg.a4TuningCents;
    const prevNotes = this.cfg.notes;
    const prevRhythm = this.cfg.rhythmicVariation;
    const prevArr = this.cfg.arrangementMode;
    const prevMeasures = this.cfg.measures;
    const prevBpm = this.cfg.bpm;
    const prevTs = this.cfg.timeSignature;
    const prevWaitMode = this.cfg.waitMode;
    this.cfg = { ...this.cfg, ...partial };
    if (
      prevNotes !== this.cfg.notes ||
      prevRhythm !== this.cfg.rhythmicVariation ||
      prevArr !== this.cfg.arrangementMode ||
      prevMeasures !== this.cfg.measures ||
      prevBpm !== this.cfg.bpm ||
      prevTs !== this.cfg.timeSignature
    ) {
      this.rebuildEffectiveNotes();
      if (prevRhythm !== this.cfg.rhythmicVariation || prevArr !== this.cfg.arrangementMode) {
        this.scheduledIds.clear();
        this.waitedNoteIds.clear();
        this.unconsumedUserStrikes.clear();
        this.stopAllPianoVoices();
      }
    }
    if (prevWaitMode !== this.cfg.waitMode) {
      this.waitedNoteIds.clear();
      this.unconsumedUserStrikes.clear();
      if (!this.cfg.waitMode && this.waitPausedForTime !== null) {
        this.waitPausedForTime = null;
        this.expectedWaitPitches.clear();
        this.clearWaitTriggerOutputs();
      }
    }
    this.syncOriginalAudioParams();
    if (prevCents !== this.cfg.a4TuningCents) {
      this.applyMasterFineTuning();
    }
    if (prevBypass !== this.cfg.liveBypassLimiter || this.bypassWired !== this.cfg.liveBypassLimiter) {
      const ctx = masterClock.getContext();
      if (ctx) this.applyOutputLimiterRouting(ctx);
    }
    if (prevOutMode !== this.cfg.midiOutputMode) {
      midiOutputBridge.clearGuideLights();
      midiOutputBridge.sendAllNotesOff();
    }
    if (!prevExtMuted && this.isExternalPlaybackMuted()) {
      // Immediately silence internal voices when user switches to external MIDI-Out playback
      if (this.cfg.nativeAudioActive) nativeAudioAllNotesOff();
      if (this.spessa && this.spessaReady) {
        this.spessa.controllerChange(0, 64, 0, { time: 0 });
        this.spessa.controllerChange(1, 64, 0, { time: 0 });
        this.spessa.stopAll(false);
      }
      if (this.piano && this.pianoReady) this.piano.stop();
      this.activeSongNoteOffs = [];
    }
    if (prevTranspose !== this.cfg.transpose) {
      this.stopAllPianoVoices();
    }
    if (prevCrossfade > 0.01 && this.cfg.crossfade <= 0.01) {
      this.stopAllPianoVoices();
    }
    // If user drags slider toward Original while already playing, start sample-locked original audio immediately
    if (masterClock.getIsPlaying() && prevCrossfade >= 0.99 && this.cfg.crossfade < 0.99) {
      this.resumeOriginalAudioAt(masterClock.getTime());
    } else if (masterClock.getIsPlaying() && prevCrossfade < 0.99 && this.cfg.crossfade >= 0.99) {
      this.pauseOriginalAudio();
    } else if (
      masterClock.getIsPlaying() &&
      this.cfg.crossfade < 0.99 &&
      prevSyncOffset !== this.cfg.audioSyncOffsetMs
    ) {
      this.resumeOriginalAudioAt(masterClock.getTime());
    }
  }

  clearAudioCache(): void {
    this.decodedAudioCache.clear();
  }

  private needsTimeStretch(): boolean {
    return (
      Math.abs(masterClock.getSpeed() - 1.0) > 0.005 ||
      this.cfg.transpose !== 0 ||
      Math.abs(this.cfg.a4TuningCents) >= 1
    );
  }

  private stopOrigBufferSource(): void {
    if (this.origBufferSource) {
      try {
        this.origBufferSource.stop();
        this.origBufferSource.disconnect();
      } catch {
        // ignore already-stopped node
      }
      this.origBufferSource = null;
    }
  }

  private async ensureDecodedOriginalAudio(url: string, token: number): Promise<AudioBuffer | null> {
    const cached = this.decodedAudioCache.get(url);
    if (cached) {
      this.origBufferReady = true;
      return cached;
    }
    const ctx = masterClock.getContext();
    if (!ctx) return null;
    if (this.origBufferLoadingToken === token) return null;
    this.origBufferLoadingToken = token;
    try {
      const res = await fetch(url);
      if (!res.ok || token !== this.audioLoadToken) return null;
      const arr = await res.arrayBuffer();
      if (token !== this.audioLoadToken) return null;
      const buf = await ctx.decodeAudioData(arr);
      if (token !== this.audioLoadToken) return null;
      if (this.decodedAudioCache.size >= 2) {
        const oldest = this.decodedAudioCache.keys().next().value;
        if (oldest) this.decodedAudioCache.delete(oldest);
      }
      this.decodedAudioCache.set(url, buf);
      this.origBufferReady = true;

      // Seamlessly hand off from fallback HTMLAudioElement to sample-locked AudioBufferSourceNode
      if (
        masterClock.getIsPlaying() &&
        !this.needsTimeStretch() &&
        !this.stretchReady &&
        this.cfg.crossfade < 0.99
      ) {
        this.resumeOriginalAudioAt(masterClock.getTime());
      }
      return buf;
    } catch {
      if (this.origBufferLoadingToken === token) this.origBufferLoadingToken = -1;
      return null;
    }
  }

  loadOriginalAudio(url: string | null): void {
    this.audioLoadToken += 1;
    const myToken = this.audioLoadToken;
    this.originalAudioUrl = url;
    this.stretchReady = false;
    this.stretchWasActive = false;
    this.stretchLoadingToken = -1;
    this.origBufferReady = false;
    this.origBufferLoadingToken = -1;

    this.stopOrigBufferSource();
    if (this.stretchNode) {
      try {
        void this.stretchNode.schedule({ active: false });
        this.stretchNode.disconnect();
      } catch {
        // ignore teardown errors
      }
      this.stretchNode = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = "";
      this.audioEl = null;
    }
    if (!url) return;

    const el = new Audio(url);
    el.preload = "auto";
    el.preservesPitch = true;
    (el as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    this.audioEl = el;
    if (this.decodedAudioCache.has(url)) {
      this.origBufferReady = true;
    } else if (masterClock.getContext()) {
      void this.ensureDecodedOriginalAudio(url, myToken);
    }
    this.syncOriginalAudioParams();
    if (masterClock.getIsPlaying()) {
      this.resumeOriginalAudioAt(masterClock.getTime());
    }
    if (this.cfg.crossfade < 0.99 && this.needsTimeStretch()) {
      void this.initSignalsmithForUrl(url, myToken);
    }
  }

  private async initSignalsmithForUrl(url: string, token: number): Promise<void> {
    if (this.stretchLoadingToken === token || this.stretchReady) return;
    this.stretchLoadingToken = token;
    try {
      const ctx = masterClock.getContext();
      if (!ctx) {
        this.stretchLoadingToken = -1;
        return;
      }
      let audioBuf = this.decodedAudioCache.get(url);
      if (!audioBuf) {
        const res = await fetch(url);
        if (!res.ok || token !== this.audioLoadToken) return;
        const arr = await res.arrayBuffer();
        if (token !== this.audioLoadToken) return;
        audioBuf = await ctx.decodeAudioData(arr);
        if (token !== this.audioLoadToken) return;
        if (this.decodedAudioCache.size >= 2) {
          const oldest = this.decodedAudioCache.keys().next().value;
          if (oldest) this.decodedAudioCache.delete(oldest);
        }
        this.decodedAudioCache.set(url, audioBuf);
      }

      // Load untouched ESM module from /public so Vite minification never breaks its Blob AudioWorklet toString()
      const stretchUrl = "/signalsmith-stretch.js";
      const mod = (await import(/* @vite-ignore */ stretchUrl)) as {
        default: (ac: AudioContext, opts?: { channels?: number }) => Promise<StretchNodeLike>;
      };
      const createStretch = mod.default;
      const node = await createStretch(ctx, { channels: Math.min(2, audioBuf.numberOfChannels) });
      if (token !== this.audioLoadToken) {
        node.disconnect();
        return;
      }

      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, audioBuf.numberOfChannels); c++) {
        channels.push(audioBuf.getChannelData(c));
      }
      await node.addBuffers(channels);

      if (!this.stretchGain) {
        this.stretchGain = ctx.createGain();
        this.stretchGain.gain.value = 0;
        this.stretchGain.connect(ctx.destination);
      }
      node.connect(this.stretchGain);
      this.stretchNode = node;
      this.stretchReady = true;

      if (masterClock.getIsPlaying()) {
        this.stopOrigBufferSource();
        if (this.audioEl) this.audioEl.pause();
        this.stretchGain.gain.setValueAtTime(0, ctx.currentTime);
        const origGainNow = Math.max(0, Math.min(1, (1 - this.cfg.crossfade) * this.cfg.masterVolume));
        const wantActive = origGainNow > 0.005;
        this.stretchWasActive = wantActive;
        void this.stretchNode.schedule({
          active: wantActive,
          input: Math.max(0, masterClock.getTime() + this.cfg.audioSyncOffsetMs / 1000),
          rate: masterClock.getSpeed(),
          semitones: this.cfg.transpose + this.cfg.a4TuningCents / 100,
        });
      }
      this.syncOriginalAudioParams();
    } catch {
      this.stretchReady = false;
      if (this.stretchLoadingToken === token) this.stretchLoadingToken = -1;
    }
  }

  private syncOriginalAudioParams(): void {
    this.syncSpessaOutputGain();
    this.syncNativeVolumes();
    const origGain = Math.max(0, Math.min(1, (1 - this.cfg.crossfade) * this.cfg.masterVolume));
    const ctx = masterClock.getContext();
    if (
      origGain > 0.01 &&
      !this.needsTimeStretch() &&
      !this.origBufferReady &&
      this.originalAudioUrl &&
      this.origBufferLoadingToken !== this.audioLoadToken &&
      ctx
    ) {
      void this.ensureDecodedOriginalAudio(this.originalAudioUrl, this.audioLoadToken);
    }
    if (
      origGain > 0.01 &&
      this.needsTimeStretch() &&
      !this.stretchReady &&
      this.originalAudioUrl &&
      this.stretchLoadingToken !== this.audioLoadToken &&
      ctx
    ) {
      void this.initSignalsmithForUrl(this.originalAudioUrl, this.audioLoadToken);
    }

    if (this.stretchReady && this.stretchNode && this.stretchGain) {
      this.stopOrigBufferSource();
      if (ctx) {
        this.stretchGain.gain.setTargetAtTime(origGain, ctx.currentTime, 0.015);
      }
      if (masterClock.getIsPlaying()) {
        const wantActive = origGain > 0.005;
        const scheduleOpts: {
          active: boolean;
          input?: number;
          rate: number;
          semitones: number;
        } = {
          active: wantActive,
          rate: masterClock.getSpeed(),
          semitones: this.cfg.transpose + this.cfg.a4TuningCents / 100,
        };
        if (wantActive && !this.stretchWasActive) {
          scheduleOpts.input = Math.max(0, masterClock.getTime() + this.cfg.audioSyncOffsetMs / 1000);
        }
        this.stretchWasActive = wantActive;
        void this.stretchNode.schedule(scheduleOpts);
      }
      if (this.audioEl && !this.audioEl.paused) this.audioEl.pause();
      return;
    }

    if (this.origGainNode && ctx) {
      this.origGainNode.gain.setTargetAtTime(origGain, ctx.currentTime, 0.015);
    }
    if (this.origBufferSource) {
      if (this.needsTimeStretch() && ctx) {
        this.origBufferSource.playbackRate.setValueAtTime(masterClock.getSpeed(), ctx.currentTime);
      }
      if (this.audioEl && !this.audioEl.paused) this.audioEl.pause();
      return;
    }

    if (this.audioEl) {
      this.audioEl.volume = this.cfg.transpose === 0 ? origGain : 0;
      this.audioEl.playbackRate = masterClock.getSpeed();
    }
  }

  private computeScheduledVelocity(n: NoteEvent): number {
    const handVol = n.hand === "L" ? this.cfg.lhVolume : this.cfg.rhVolume;
    const liftedVel = Math.pow(Math.max(0.08, n.velocity / 127), 0.72) * 127;
    return Math.max(1, Math.min(127, Math.round(liftedVel * handVol)));
  }

  playLiveNote(pitch: number, velocity = 90, duration?: number, audioTime?: number, channel: 0 | 1 = 1): void {
    if (this.cfg.nativeAudioActive) {
      nativeAudioNoteOn(channel, pitch, Math.max(1, Math.min(127, Math.round(velocity))));
      if (duration !== undefined) {
        window.setTimeout(() => nativeAudioNoteOff(channel, pitch), Math.round(Math.max(0.06, duration) * 1000));
      }
      return;
    }
    const ctx = masterClock.ensureContext();
    const t = audioTime ?? ctx.currentTime;
    const feltScale = this.activeTone === "soft_felt" ? 0.9 : 1.0;

    if (this.spessa && this.spessaReady) {
      // ALWAYS pass `{ time: 0 }` (immediate render quantum) instead of `ctx.currentTime`!
      // SpessaSynth's AudioWorklet internal `currentTime` permanently falls behind `ctx.currentTime`
      // during SF3 soundbank/Ogg-Vorbis loading, which otherwise traps `{ time: ctx.currentTime }`
      // notes in `eventQueue` for 0.3–2.0s and causes a huge delay against Original Audio.
      const spessaVel = Math.max(1, Math.min(127, Math.round(velocity * feltScale)));
      const delayMs = Math.max(0, Math.round((t - ctx.currentTime) * 1000));
      const fireOn = () => {
        if (!this.spessa || !this.spessaReady) return;
        this.spessa.noteOn(channel, pitch, spessaVel, { time: 0 });
      };
      if (delayMs <= 4) {
        fireOn();
      } else {
        window.setTimeout(fireOn, delayMs);
      }
      if (duration !== undefined) {
        const durMs = Math.round(Math.max(0.06, duration) * 1000);
        window.setTimeout(() => {
          if (!this.spessa || !this.spessaReady) return;
          this.spessa.noteOff(channel, pitch, { time: 0 });
        }, delayMs + durMs);
      }
      return;
    }

    // The fallback piano has one shared output, so song notes (Ch 0) follow the mix fader through their velocity
    const mixScale = channel === 0 ? Math.pow(this.cfg.crossfade, 0.7) : 1;
    const scaledVel = Math.max(1, Math.min(127, Math.round(velocity * this.cfg.masterVolume * feltScale * mixScale)));
    if (this.piano && this.pianoReady) {
      this.piano.start({
        note: pitch,
        velocity: scaledVel,
        time: t,
        duration: duration ? Math.max(0.06, duration) : undefined,
      });
      return;
    }

    // Warm low-pass fallback (only reached if offline & sampler couldn't load)
    const freq = 440 * Math.pow(2, (pitch - 69 + (this.cfg.a4TuningCents || 0) / 100) / 12);
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const subGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc2.type = "sine";
    osc.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 2, t);
    subGain.gain.setValueAtTime(0.18, t);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(2600, Math.max(420, freq * 3.5)), t);
    const peak = (scaledVel / 127) * 0.2;
    const dur = duration ? Math.max(0.12, duration) : 0.75;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filter);
    osc2.connect(subGain);
    subGain.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.03);
    osc2.stop(t + dur + 0.03);
  }

  stopLiveNote(pitch: number): void {
    if (this.cfg.nativeAudioActive) {
      nativeAudioNoteOff(1, pitch);
      return;
    }
    if (this.spessa && this.spessaReady) {
      this.spessa.noteOff(1, pitch, { time: 0 });
    }
    if (this.piano && this.pianoReady) {
      this.piano.stop(pitch);
    }
  }

  stopAllPianoVoices(): void {
    if (this.cfg.nativeAudioActive) {
      nativeAudioAllNotesOff();
    }
    if (this.cfg.wledEnabled) {
      this.lastWledSig = "";
      sendWledKeys([]);
    }
    this.activeSongNoteOffs = [];
    if (this.activeMidiOutOffs.length > 0) {
      for (const entry of this.activeMidiOutOffs) {
        midiOutputBridge.sendNoteOff(entry.channel, entry.pitch);
      }
      this.activeMidiOutOffs = [];
    }
    if (this.cfg.midiOutputMode === "playback") {
      midiOutputBridge.sendAllNotesOff();
    } else if (this.cfg.midiOutputMode === "guide_lights") {
      midiOutputBridge.clearGuideLights();
    }
    if (this.spessa && this.spessaReady) {
      this.spessa.controllerChange(0, 64, 0, { time: 0 });
      this.spessa.controllerChange(1, 64, 0, { time: 0 });
      this.lastPedalMidi = 0;
      this.spessa.stopAll(false);
    }
    if (this.piano && this.pianoReady) {
      this.piano.stop();
    }
  }

  notifyUserKey(type: "on" | "off", pitch: number, velocity = 92): void {
    // Capture into silent Practice-Stage run buffer if active
    if (this.isCapturingPractice) {
      const tSec = Math.max(0, (performance.now() - this.practiceCaptureStartMs) / 1000);
      if (type === "on") {
        this.practiceOpenNotes.set(pitch, { onset: tSec, velocity });
      } else {
        const open = this.practiceOpenNotes.get(pitch);
        if (open) {
          this.practiceFinishedNotes.push({
            id: `pr_${Math.random().toString(36).slice(2, 9)}`,
            pitch,
            onset: open.onset,
            offset: Math.max(open.onset + 0.06, tSec),
            velocity: open.velocity,
            hand: pitch < 60 ? "L" : "R",
          });
          this.practiceOpenNotes.delete(pitch);
        }
      }
    }

    // Capture into MIDI take recorder if armed
    if (this.isRecordingTake) {
      const tSec = Math.max(0, (performance.now() - this.takeStartMs) / 1000);
      if (type === "on") {
        this.takeOpenNotes.set(pitch, { onset: tSec, velocity });
      } else {
        const open = this.takeOpenNotes.get(pitch);
        if (open) {
          this.takeFinishedNotes.push({
            id: `tk_${Math.random().toString(36).slice(2, 9)}`,
            pitch,
            onset: open.onset,
            offset: Math.max(open.onset + 0.06, tSec),
            velocity: open.velocity,
            hand: pitch < 60 ? "L" : "R",
          });
          this.takeOpenNotes.delete(pitch);
        }
      }
    }

    if (type === "on") {
      this.userPressedPitches.add(pitch);
      if (this.waitPausedForTime !== null && this.expectedWaitPitches.size > 0) {
        this.loopRoundAttempted = true;
        if (this.expectedWaitPitches.has(pitch)) {
          this.expectedWaitPitches.delete(pitch);
          // If external MIDI-Out (e.g. Pianoteq via IAC) is active without Live MIDI Thru,
          // sound the matched waited note immediately with the user's touch so Wait Mode is never silent.
          const wantMidiOut = this.cfg.midiOutputMode === "playback" && this.cfg.midiOutputConnected;
          if (wantMidiOut && !this.cfg.midiThruToOutput) {
            const matched = this.pendingWaitChord.filter((n) => this.mapPlayablePitch(n.pitch) === pitch);
            const targetNote = matched[0];
            if (targetNote) {
              const outCh = targetNote.hand === "L" ? 1 : 0;
              const effPitch = Math.max(21, Math.min(108, targetNote.pitch + this.cfg.transpose));
              const outVel = Math.max(24, Math.min(127, Math.round(velocity)));
              const prev = this.waitTriggeredMidiOutOffs.get(pitch);
              if (prev) {
                midiOutputBridge.sendNoteOff(prev.channel, prev.pitch);
              }
              midiOutputBridge.sendNoteOn(outCh, effPitch, outVel);
              this.waitTriggeredMidiOutOffs.set(pitch, { channel: outCh, pitch: effPitch });
            }
          }
          this.hits += 1;
          this.loopRoundHits += 1;
          this.streak += 1;
          this.bestStreak = Math.max(this.bestStreak, this.streak);
          this.recentHitPitches.set(pitch, performance.now() + 280);
          this.recordBarResult(this.waitPausedForTime, true);
          this.emitMetrics();
          if (this.cfg.midiOutputMode === "guide_lights") {
            midiOutputBridge.syncGuideLights(this.expectedWaitPitches);
          }
          if (this.expectedWaitPitches.size === 0) {
            this.waitPausedForTime = null;
            this.pendingWaitChord = [];
            masterClock.play();
            this.resumeOriginalAudioAt(masterClock.getTime());
          }
          return;
        } else {
          this.misses += 1;
          this.loopRoundMisses += 1;
          this.streak = 0;
          this.emitMetrics();
          return;
        }
      }

      if (masterClock.getIsPlaying() && this.effectiveNotesCache.length > 0) {
        if (this.cfg.waitMode) {
          // Record a single fresh keystroke eligible for early-hit matching in Wait Mode
          this.unconsumedUserStrikes.set(pitch, performance.now());
        }
        this.loopRoundAttempted = true;
        const now = masterClock.getTime();
        const win = 0.16;
        let matched: NoteEvent | null = null;
        let bestErr = 999;
        for (let i = 0; i < this.effectiveNotesCache.length; i++) {
          const n = this.effectiveNotesCache[i];
          if (n.onset > now + win) break;
          if (n.onset < now - win) continue;
          if (this.scoredNoteIds.has(n.id)) continue;
          const effPitch = this.mapPlayablePitch(n.pitch);
          if (effPitch === null || effPitch !== pitch) continue;
          const err = Math.abs(n.onset - now);
          if (err < bestErr) {
            bestErr = err;
            matched = n;
          }
        }
        if (matched) {
          this.scoredNoteIds.add(matched.id);
          this.hits += 1;
          this.loopRoundHits += 1;
          this.streak += 1;
          this.bestStreak = Math.max(this.bestStreak, this.streak);
          this.timingErrorSumMs += bestErr * 1000;
          this.recentHitPitches.set(pitch, performance.now() + 280);
          this.recordBarResult(matched.onset, true);
        } else {
          this.misses += 1;
          this.loopRoundMisses += 1;
          this.streak = 0;
          this.recordBarResult(now, false);
        }
        this.emitMetrics();
      }
    } else {
      this.userPressedPitches.delete(pitch);
      const waitOut = this.waitTriggeredMidiOutOffs.get(pitch);
      if (waitOut) {
        midiOutputBridge.sendNoteOff(waitOut.channel, waitOut.pitch);
        this.waitTriggeredMidiOutOffs.delete(pitch);
      }
    }
  }

  getExpectedWaitPitches(): Set<number> {
    return this.expectedWaitPitches;
  }

  private clearCountIn(): void {
    this.countInTimers.forEach((id) => window.clearTimeout(id));
    this.countInTimers = [];
    this.countInListener?.(null);
  }

  private resumeOriginalAudioAt(sec: number): void {
    this.stopOrigBufferSource();
    if (this.cfg.crossfade >= 0.99) {
      if (this.audioEl && !this.audioEl.paused) this.audioEl.pause();
      if (this.stretchReady && this.stretchNode) {
        this.stretchWasActive = false;
        void this.stretchNode.schedule({ active: false });
      }
      return;
    }

    const offsetSec = this.cfg.audioSyncOffsetMs / 1000;
    const origSec = sec + offsetSec;

    if (this.stretchReady && this.stretchNode) {
      if (this.audioEl && !this.audioEl.paused) this.audioEl.pause();
      this.stretchWasActive = true;
      void this.stretchNode.schedule({
        active: true,
        input: Math.max(0, origSec),
        rate: masterClock.getSpeed(),
        semitones: this.cfg.transpose + this.cfg.a4TuningCents / 100,
      });
      this.syncOriginalAudioParams();
      return;
    }

    // Primary path at 100% speed / 0st: sample-locked WebAudio AudioBufferSourceNode (0ms drift vs Grand Piano)
    const ctx = masterClock.getContext();
    const cachedBuf = this.originalAudioUrl ? this.decodedAudioCache.get(this.originalAudioUrl) : undefined;
    if (ctx && cachedBuf && !this.needsTimeStretch()) {
      if (this.audioEl && !this.audioEl.paused) this.audioEl.pause();
      if (!this.origGainNode) {
        this.origGainNode = ctx.createGain();
        this.origGainNode.connect(ctx.destination);
      }
      const origGain = Math.max(0, Math.min(1, (1 - this.cfg.crossfade) * this.cfg.masterVolume));
      this.origGainNode.gain.setValueAtTime(origGain, ctx.currentTime);
      const startWhen = origSec < 0 ? ctx.currentTime + -origSec : ctx.currentTime;
      const offset = Math.max(0, Math.min(cachedBuf.duration - 0.01, origSec));
      if (offset < cachedBuf.duration - 0.02) {
        const src = ctx.createBufferSource();
        src.buffer = cachedBuf;
        src.connect(this.origGainNode);
        src.start(startWhen, offset);
        this.origBufferSource = src;
      }
      return;
    }

    // Brief fallback only while initial decodeAudioData finishes
    if (this.originalAudioUrl && !this.needsTimeStretch() && ctx) {
      void this.ensureDecodedOriginalAudio(this.originalAudioUrl, this.audioLoadToken);
    }
    if (this.audioEl && this.cfg.transpose === 0) {
      this.audioEl.currentTime = Math.max(0, origSec);
      this.syncOriginalAudioParams();
      void this.audioEl.play().catch(() => {});
    }
  }

  private pauseOriginalAudio(): void {
    this.stopOrigBufferSource();
    this.stretchWasActive = false;
    if (this.stretchReady && this.stretchNode) {
      void this.stretchNode.schedule({ active: false });
    }
    if (this.audioEl) this.audioEl.pause();
  }

  private startSchedulerLoop(): void {
    this.stopSchedulerLoop();
    // Use a lightweight Web Worker ticker so macOS WKWebView never throttles MIDI-Out
    // playback timers when an external synth window (e.g. Pianoteq) has focus.
    if (typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      try {
        if (!this.schedulerWorkerUrl) {
          const code = "let id=null;self.onmessage=(e)=>{if(e.data==='start'){if(id!==null)clearInterval(id);id=setInterval(()=>self.postMessage(0),8);}else if(e.data==='stop'){if(id!==null){clearInterval(id);id=null;}}};";
          this.schedulerWorkerUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
        }
        const worker = new Worker(this.schedulerWorkerUrl);
        worker.onmessage = () => this.schedulerTick();
        worker.postMessage("start");
        this.schedulerWorker = worker;
        return;
      } catch {
        // Fall through to standard window.setInterval
      }
    }
    this.schedulerTimer = window.setInterval(() => this.schedulerTick(), 8);
  }

  private stopSchedulerLoop(): void {
    if (this.schedulerWorker) {
      try {
        this.schedulerWorker.postMessage("stop");
        this.schedulerWorker.terminate();
      } catch {
        // ignore
      }
      this.schedulerWorker = null;
    }
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private clearWaitTriggerOutputs(): void {
    if (this.waitTriggeredMidiOutOffs.size > 0) {
      this.waitTriggeredMidiOutOffs.forEach((entry) => {
        midiOutputBridge.sendNoteOff(entry.channel, entry.pitch);
      });
      this.waitTriggeredMidiOutOffs.clear();
    }
    this.pendingWaitChord = [];
  }

  private beginActivePlayback(): void {
    this.waitPausedForTime = null;
    this.expectedWaitPitches.clear();
    this.unconsumedUserStrikes.clear();
    this.clearWaitTriggerOutputs();
    this.scheduledIds.clear();
    this.waitedNoteIds.clear();
    this.scheduledReviewIds.clear();
    this.activeSongNoteOffs = [];
    this.lastScheduledTime = masterClock.getTime() - 0.01;
    this.lastMetroStep = -1;

    masterClock.play();
    this.resumeOriginalAudioAt(masterClock.getTime());
    this.startSchedulerLoop();
  }

  /**
   * Non-blocking full-song background preloader triggered as soon as a song is selected or soundfont loads.
   * Decodes every unique (exact pitch, velocity) sample across the whole piece in the background so
   * playback is 100% crackle-free from 00:00 to the end AND Play/Pause/Resume starts in <5ms!
   */
  preloadInBackground(): void {
    if (!this.spessaReady || !this.preloaderSeq || masterClock.getIsPlaying()) return;
    if (this.activePreloadPromise) return;
    void this.warmUpUpcomingSamples(0, this.playSessionToken, 99999);
  }

  /**
   * Uses SpessaSynth's native Sequencer `preloadSynth()` to silently decode every needed SF3 Ogg
   * Vorbis sample into RAM using exact pitches (zero key-zone boundary misses -> zero crackles).
   */
  private async warmUpUpcomingSamples(startSec: number, token: number, windowSec = 99999): Promise<void> {
    if (!this.spessa || !this.spessaReady || !this.preloaderSeq) return;
    if (this.activePreloadPromise) {
      await this.activePreloadPromise;
    }

    const prog = this.getActiveProgram();
    const useSalamander = this.pianoBankReady && isAcousticPianoTone(this.activeTone);
    const bankKey =
      this.activeTone === "custom" ? "custom" : useSalamander ? "piano" : `gm_${prog}`;

    const feltScale = this.activeTone === "soft_felt" ? 0.9 : 1.0;
    const pairs: Array<{ pitch: number; vel: number; key: string }> = [];
    const seen = new Set<string>();
    const notes = this.cfg.notes;
    const endSec = startSec + windowSec;

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.onset < startSec - 0.5) continue;
      if (n.onset > endSec) break;
      const effPitch = Math.max(21, Math.min(108, n.pitch + this.cfg.transpose));
      const exactVel = Math.max(1, Math.min(127, Math.round(this.computeScheduledVelocity(n) * feltScale)));
      const velBucket = Math.min(15, Math.floor((exactVel - 1) / 8));
      const key = `${bankKey}:${effPitch}:${velBucket}`;
      if (this.warmedZones.has(key) || seen.has(key)) continue;
      seen.add(key);
      pairs.push({ pitch: effPitch, vel: exactVel, key });
    }

    if (pairs.length === 0) return;

    const midiBuf = buildPreloadMidi(prog, pairs);
    const seq = this.preloaderSeq;
    const evtId = `preload_${token}_${Date.now()}`;

    const runPreload = (async () => {
      this.isWarmingSamples = true;
      try {
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            try {
              seq.eventHandler.removeEvent("songChange", evtId);
            } catch {
              // ignore
            }
            seq.pause();
            resolve();
          };
          const timer = window.setTimeout(finish, 12000);
          seq.eventHandler.addEvent("songChange", evtId, () => {
            window.clearTimeout(timer);
            finish();
          });
          seq.loadNewSongList([{ binary: midiBuf }]);
        });
        pairs.forEach((p) => this.warmedZones.add(p.key));
      } finally {
        seq.pause();
        this.isWarmingSamples = false;
        this.applyToneVoicing();
      }
    })();

    this.activePreloadPromise = runPreload;
    try {
      await runPreload;
    } finally {
      if (this.activePreloadPromise === runPreload) {
        this.activePreloadPromise = null;
      }
    }
  }

  startTransport(): void {
    this.playSessionToken += 1;
    const myToken = this.playSessionToken;
    const ctx = masterClock.ensureContext();
    this.clearCountIn();

    const launch = async () => {
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      // Wait for SpessaSynth SF3 (or fallback sampler) only when internal synth is actually audible
      const needInternalAudio = this.cfg.crossfade > 0.01 && !this.isExternalPlaybackMuted();
      if (!this.spessaReady && !this.pianoReady && needInternalAudio) {
        await Promise.race([
          this.ensurePianoLoaded(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
        ]);
      }
      if (myToken !== this.playSessionToken) return;

      // Ensure full song is decoded in RAM (0ms when background preload already finished!)
      if (this.spessaReady && needInternalAudio) {
        await this.warmUpUpcomingSamples(0, myToken, 99999);
      }
      if (myToken !== this.playSessionToken) return;

      if (this.originalAudioUrl && !this.origBufferReady && !this.needsTimeStretch()) {
        if (this.cfg.crossfade < 0.99) {
          await Promise.race([
            this.ensureDecodedOriginalAudio(this.originalAudioUrl, this.audioLoadToken),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2500)),
          ]);
          if (myToken !== this.playSessionToken) return;
        } else {
          // Decode in background even when starting at 100% Grand Piano so sliding toward Original is instant & phase-locked
          void this.ensureDecodedOriginalAudio(this.originalAudioUrl, this.audioLoadToken);
        }
      }
      if (this.cfg.crossfade < 0.99 && this.needsTimeStretch() && !this.stretchReady && this.originalAudioUrl) {
        void this.initSignalsmithForUrl(this.originalAudioUrl, this.audioLoadToken);
      }

      const bars = this.cfg.countInBars;
      if (bars > 0 && this.cfg.bpm > 20) {
        const speed = masterClock.getSpeed();
        const beatAudioSec = 60 / (this.cfg.bpm * speed);
        const totalBeats = bars * this.cfg.beatsPerBar;
        const startAudioTime = ctx.currentTime + 0.05;

        for (let i = 0; i < totalBeats; i++) {
          const isAccent = i % this.cfg.beatsPerBar === 0;
          const t = startAudioTime + i * beatAudioSec;
          this.playClick(t, isAccent, false);
          const beatInBar = (i % this.cfg.beatsPerBar) + 1;
          const barLeft = bars - Math.floor(i / this.cfg.beatsPerBar);
          const label = bars > 1 ? `${barLeft}·${beatInBar}` : `${beatInBar}`;
          const delayMs = Math.max(0, (t - ctx.currentTime) * 1000);
          this.countInTimers.push(window.setTimeout(() => this.countInListener?.(label), delayMs));
        }

        const launchMs = Math.max(0, (startAudioTime + totalBeats * beatAudioSec - ctx.currentTime) * 1000);
        this.countInTimers.push(
          window.setTimeout(() => {
            if (myToken !== this.playSessionToken) return;
            this.countInListener?.(null);
            this.beginActivePlayback();
          }, launchMs)
        );
        return;
      }

      this.beginActivePlayback();
    };

    void launch();
  }

  pauseTransport(): void {
    this.playSessionToken += 1;
    this.clearCountIn();
    masterClock.pause();
    this.waitPausedForTime = null;
    this.expectedWaitPitches.clear();
    this.unconsumedUserStrikes.clear();
    this.clearWaitTriggerOutputs();
    this.pauseOriginalAudio();
    this.stopSchedulerLoop();
    this.stopAllPianoVoices();
    // Silently warm the next 45s while paused so resuming is instant and crackle-free
    window.setTimeout(() => this.preloadInBackground(), 120);
  }

  seekTransport(sec: number): void {
    this.clearCountIn();
    masterClock.seek(sec);
    this.scheduledIds.clear();
    this.waitedNoteIds.clear();
    this.scheduledReviewIds.clear();
    this.lastScheduledTime = sec - 0.01;
    this.lastMetroStep = -1;
    this.waitPausedForTime = null;
    this.expectedWaitPitches.clear();
    this.unconsumedUserStrikes.clear();
    this.clearWaitTriggerOutputs();
    this.stopAllPianoVoices();
    if (masterClock.getIsPlaying()) {
      this.resumeOriginalAudioAt(sec);
    } else {
      if (this.audioEl) this.audioEl.currentTime = sec;
      window.setTimeout(() => this.preloadInBackground(), 80);
    }
  }

  syncSpeed(speed: number): void {
    masterClock.setSpeed(speed);
    this.syncOriginalAudioParams();
  }

  private playClick(audioTime: number, isAccent: boolean, isSubdiv = false): void {
    const ctx = masterClock.getContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    const freq = isAccent ? 1280 : isSubdiv ? 640 : 920;
    osc.frequency.setValueAtTime(freq, audioTime);
    const vol = (isAccent ? 0.22 : isSubdiv ? 0.09 : 0.14) * this.cfg.masterVolume;
    gain.gain.setValueAtTime(0.0001, audioTime);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), audioTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioTime + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(audioTime);
    osc.stop(audioTime + 0.05);
  }

  private schedulerTick(): void {
    const ctx = masterClock.getContext();
    if (!ctx || !masterClock.getIsPlaying()) return;

    const nowSong = masterClock.getTime();
    const speed = masterClock.getSpeed();

    if (nowSong < this.lastScheduledTime - 0.25) {
      this.scheduledIds.clear();
      this.waitedNoteIds.clear();
      this.scheduledReviewIds.clear();
      this.unconsumedUserStrikes.clear();
      this.lastScheduledTime = nowSong - 0.01;
      this.lastMetroStep = -1;
      this.stopAllPianoVoices();
      this.resumeOriginalAudioAt(nowSong);
    }

    if (
      !this.stretchReady &&
      !this.origBufferSource &&
      this.audioEl &&
      this.cfg.crossfade < 0.99 &&
      this.cfg.transpose === 0
    ) {
      const targetOrig = Math.max(0, nowSong + this.cfg.audioSyncOffsetMs / 1000);
      if (this.audioEl.paused) void this.audioEl.play().catch(() => {});
      if (Math.abs(this.audioEl.currentTime - targetOrig) > 0.03) {
        this.audioEl.currentTime = targetOrig;
      }
    }

    // One-Hand or Two-Hand Wait Mode (edge-triggered via `unconsumedUserStrikes` & decoupled `waitedNoteIds`)
    if (this.cfg.waitMode && this.waitPausedForTime === null) {
      const waitFloor = this.lastScheduledTime - 0.02;
      const due: NoteEvent[] = [];
      for (let i = 0; i < this.effectiveNotesCache.length; i++) {
        const n = this.effectiveNotesCache[i];
        if (n.onset > nowSong + 0.025) break;
        if (n.onset < waitFloor) continue;
        if (this.waitedNoteIds.has(n.id)) continue;
        if (n.onset < nowSong - 0.2) {
          this.waitedNoteIds.add(n.id);
          continue;
        }
        const handEnabled = n.hand === "L" ? this.cfg.lhEnabled : this.cfg.rhEnabled;
        const matchesWaitTarget = this.cfg.waitHand === "both" || n.hand === this.cfg.waitHand;
        if (handEnabled && matchesWaitTarget) {
          due.push(n);
        }
      }
      if (due.length > 0) {
        const firstOnset = due[0].onset;
        // Tight 28ms chord clustering so fast 16th/32nd passages (e.g. Burgmüller L'Orage) never merge sequential notes
        const chord = due.filter((n) => Math.abs(n.onset - firstOnset) <= 0.028);

        // Expire stale early keystrokes (>160ms old) and consume matching fresh strikes 1-for-1
        const nowPerf = performance.now();
        const EARLY_HIT_WINDOW_MS = 160;
        this.unconsumedUserStrikes.forEach((ts, p) => {
          if (nowPerf - ts > EARLY_HIT_WINDOW_MS) {
            this.unconsumedUserStrikes.delete(p);
          }
        });

        const requiredPitches = new Set<number>();
        for (const n of chord) {
          const mapped = this.mapPlayablePitch(n.pitch);
          if (mapped !== null) requiredPitches.add(mapped);
        }
        const unmet: number[] = [];
        const preSatisfiedPitches = new Set<number>();
        requiredPitches.forEach((p) => {
          if (this.unconsumedUserStrikes.has(p)) {
            // Consume this keystroke so holding the key can NEVER satisfy a repeated note of the same pitch
            this.unconsumedUserStrikes.delete(p);
            preSatisfiedPitches.add(p);
          } else {
            unmet.push(p);
          }
        });

        chord.forEach((n) => {
          this.waitedNoteIds.add(n.id);
          this.scheduledIds.add(n.id);
        });

        if (unmet.length > 0) {
          // When waiting on a single hand (RH or LH), still sound the accompaniment hand at this beat
          if (this.cfg.waitHand !== "both") {
            const accomp = this.effectiveNotesCache.filter((n) => {
              const handEnabled = n.hand === "L" ? this.cfg.lhEnabled : this.cfg.rhEnabled;
              return (
                handEnabled &&
                n.hand !== this.cfg.waitHand &&
                Math.abs(n.onset - firstOnset) <= 0.028 &&
                !this.scheduledIds.has(n.id)
              );
            });
            const wantMidiOutNow = this.cfg.midiOutputMode === "playback" && this.cfg.midiOutputConnected;
            const wantInternalNow = this.cfg.crossfade > 0.01 && !this.isExternalPlaybackMuted();
            for (const an of accomp) {
              const vel = this.computeScheduledVelocity(an);
              const effPitch = Math.max(21, Math.min(108, an.pitch + this.cfg.transpose));
              const outCh = an.hand === "L" ? 1 : 0;
              if (wantMidiOutNow) {
                midiOutputBridge.sendNoteOn(outCh, effPitch, vel);
                this.activeMidiOutOffs.push({
                  channel: outCh,
                  pitch: effPitch,
                  offSongTime: Math.max(an.onset + 0.05 * speed, an.offset),
                });
              }
              if (wantInternalNow) {
                this.playLiveNote(effPitch, vel, Math.max(0.08, (an.offset - an.onset) / speed), undefined, 0);
              }
              this.scheduledIds.add(an.id);
            }
          }
          this.waitPausedForTime = firstOnset;
          this.expectedWaitPitches = new Set(unmet);
          this.pendingWaitChord = chord;
          if (this.cfg.midiOutputMode === "guide_lights") {
            midiOutputBridge.syncGuideLights(this.expectedWaitPitches);
          }
          masterClock.seek(firstOnset);
          masterClock.pause();
          this.pauseOriginalAudio();
          return;
        } else if (preSatisfiedPitches.size > 0) {
          // User struck the exact chord just before pause: if external MIDI-Out is active without Thru,
          // sound the early-hit chord cleanly on external MIDI-Out so Pianoteq stays audible.
          const wantMidiOutNow = this.cfg.midiOutputMode === "playback" && this.cfg.midiOutputConnected;
          if (wantMidiOutNow && !this.cfg.midiThruToOutput) {
            for (const n of chord) {
              const effPitch = Math.max(21, Math.min(108, n.pitch + this.cfg.transpose));
              const outCh = n.hand === "L" ? 1 : 0;
              const vel = this.computeScheduledVelocity(n);
              midiOutputBridge.sendNoteOn(outCh, effPitch, vel);
              this.activeMidiOutOffs.push({
                channel: outCh,
                pitch: effPitch,
                offSongTime: Math.max(n.onset + 0.05 * speed, n.offset),
              });
            }
          }
        }
      }
    }

    // Lighted Keyboard Guide Lights (250ms lookahead during live playback)
    if (this.cfg.midiOutputMode === "guide_lights" && this.effectiveNotesCache.length > 0) {
      const lookahead = 0.25 * speed;
      const guideTargets = new Set<number>();
      for (let i = 0; i < this.effectiveNotesCache.length; i++) {
        const n = this.effectiveNotesCache[i];
        if (n.onset > nowSong + lookahead) break;
        if (n.offset < nowSong) continue;
        const matchesHand =
          (n.hand === "L" ? this.cfg.lhEnabled : this.cfg.rhEnabled) &&
          (!this.cfg.waitMode || this.cfg.waitHand === "both" || n.hand === this.cfg.waitHand);
        if (!matchesHand) continue;
        const mapped = this.mapPlayablePitch(n.pitch);
        if (mapped !== null) guideTargets.add(mapped);
      }
      midiOutputBridge.syncGuideLights(guideTargets);
    }

    // Release finished external MIDI-Out notes in lockstep with masterClock
    if (this.activeMidiOutOffs.length > 0) {
      let wIdx = 0;
      for (let i = 0; i < this.activeMidiOutOffs.length; i++) {
        const entry = this.activeMidiOutOffs[i];
        if (nowSong >= entry.offSongTime) {
          midiOutputBridge.sendNoteOff(entry.channel, entry.pitch);
        } else {
          this.activeMidiOutOffs[wIdx++] = entry;
        }
      }
      this.activeMidiOutOffs.length = wIdx;
    }

    const metroWindowEnd = nowSong + 0.14 * speed;
    const spessaWindowEnd = nowSong + 0.006 * speed;
    const nativeWindowEnd = nowSong + 0.045 * speed;
    const synthGain = this.cfg.crossfade;
    const wantMidiOut = this.cfg.midiOutputMode === "playback" && this.cfg.midiOutputConnected;
    const wantInternalSynth = synthGain > 0.01 && !this.isExternalPlaybackMuted();

    // Compensate WebAudio output latency vs ultra-low-latency cpal (5.8ms) for scheduled playback notes
    // so Native Audio aligns with the visual strike line & original audio (live keystrokes stay 0ms delay).
    const webAudioOutMs = masterClock.getAudioLatencyBreakdown().outputMs;
    const nativeSyncCompMs =
      this.cfg.nativeAudioActive && webAudioOutMs > 8 && webAudioOutMs < 60
        ? Math.max(0, Math.min(35, webAudioOutMs - 6))
        : 0;

    // Sync continuous CC64 sustain pedal curve BEFORE releasing noteOffs so notes never cut prematurely
    if (
      (wantInternalSynth || wantMidiOut) &&
      (this.spessaReady || this.cfg.nativeAudioActive || wantMidiOut) &&
      this.cfg.pedals.length > 0
    ) {
      let cc64 = 0;
      let lo = 0;
      let hi = this.cfg.pedals.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (this.cfg.pedals[mid].time <= nowSong) {
          cc64 = this.cfg.pedals[mid].cc64;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      this.sendSustainPedal(cc64, 0, nativeSyncCompMs);
    }

    // Release finished channel-0 SpessaSynth / Native Rust notes in exact lockstep with masterClock
    if ((this.cfg.nativeAudioActive || (this.spessa && this.spessaReady)) && this.activeSongNoteOffs.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.activeSongNoteOffs.length; i++) {
        const entry = this.activeSongNoteOffs[i];
        if (this.cfg.nativeAudioActive && entry.offSongTime <= nativeWindowEnd) {
          const offDelayMs = Math.max(0, ((entry.offSongTime - nowSong) / speed) * 1000) + nativeSyncCompMs;
          nativeAudioNoteOff(0, entry.pitch, offDelayMs);
        } else if (!this.cfg.nativeAudioActive && nowSong >= entry.offSongTime) {
          this.spessa?.noteOff(0, entry.pitch, { time: 0 });
        } else {
          this.activeSongNoteOffs[writeIdx++] = entry;
        }
      }
      this.activeSongNoteOffs.length = writeIdx;
    }

    if (wantInternalSynth || wantMidiOut) {
      const notes = this.effectiveNotesCache;
      const playRefScore = this.cfg.reviewPlaybackMode !== "take";
      const useImmediateSpessa = Boolean(this.spessa && this.spessaReady);
      const noteWindowEnd = this.cfg.nativeAudioActive
        ? nativeWindowEnd
        : useImmediateSpessa || wantMidiOut
        ? spessaWindowEnd
        : metroWindowEnd;
      // Binary search to first note >= lastScheduledTime - 0.02 (O(log N) per 8ms tick)
      const searchFloor = this.lastScheduledTime - 0.02;
      let startIdx = 0;
      let hi = notes.length;
      while (startIdx < hi) {
        const mid = (startIdx + hi) >> 1;
        if (notes[mid].onset < searchFloor) startIdx = mid + 1;
        else hi = mid;
      }

      const feltScale = this.activeTone === "soft_felt" ? 0.9 : 1.0;
      if (playRefScore) {
      for (let i = startIdx; i < notes.length; i++) {
        const n = notes[i];
        if (n.onset > noteWindowEnd) break;
        if (this.scheduledIds.has(n.id)) continue;
        // In Wait Mode, NEVER auto-schedule notes belonging to the waited hand; prevents 140ms
        // fallback lookaheads from stealing fast 16th notes and auto-playing the piece.
        if (this.cfg.waitMode && (this.cfg.waitHand === "both" || n.hand === this.cfg.waitHand)) {
          continue;
        }
        // Guard against firing stale notes as a chord dump after OS/window sleep
        if (n.onset < nowSong - 0.18) {
          this.scheduledIds.add(n.id);
          continue;
        }

        const isLH = n.hand === "L";
        if ((isLH && !this.cfg.lhEnabled) || (!isLH && !this.cfg.rhEnabled)) {
          this.scheduledIds.add(n.id);
          continue;
        }

        const vel = this.computeScheduledVelocity(n);
        const effPitch = Math.max(21, Math.min(108, n.pitch + this.cfg.transpose));
        if (wantMidiOut) {
          const outCh = isLH ? 1 : 0;
          midiOutputBridge.sendNoteOn(outCh, effPitch, vel);
          this.activeMidiOutOffs.push({
            channel: outCh,
            pitch: effPitch,
            offSongTime: Math.max(n.onset + 0.05 * speed, n.offset),
          });
        }
        if (wantInternalSynth) {
          if (this.cfg.nativeAudioActive) {
            const onDelayMs = Math.max(0, ((n.onset - nowSong) / speed) * 1000) + nativeSyncCompMs;
            // Cleanly retrigger if the same pitch already has a pending release
            for (let j = this.activeSongNoteOffs.length - 1; j >= 0; j--) {
              if (this.activeSongNoteOffs[j].pitch === effPitch) {
                nativeAudioNoteOff(0, effPitch, Math.max(0, onDelayMs - 1));
                this.activeSongNoteOffs.splice(j, 1);
              }
            }
            nativeAudioNoteOn(0, effPitch, vel, onDelayMs);
            this.activeSongNoteOffs.push({
              pitch: effPitch,
              offSongTime: Math.max(n.onset + 0.05 * speed, n.offset),
            });
          } else if (useImmediateSpessa && this.spessa) {
            const spessaVel = Math.max(1, Math.min(127, Math.round(vel * feltScale)));
            // If this pitch is already sounding, cleanly retrigger it
            for (let j = this.activeSongNoteOffs.length - 1; j >= 0; j--) {
              if (this.activeSongNoteOffs[j].pitch === effPitch) {
                this.spessa.noteOff(0, effPitch, { time: 0 });
                this.activeSongNoteOffs.splice(j, 1);
              }
            }
            this.spessa.noteOn(0, effPitch, spessaVel, { time: 0 });
            this.activeSongNoteOffs.push({
              pitch: effPitch,
              offSongTime: Math.max(n.onset + 0.05 * speed, n.offset),
            });
          } else {
            const deltaAudioSec = Math.max(0, (n.onset - nowSong) / speed);
            let effOffset = n.offset;
            if (this.cfg.pedals.length > 0) {
              // Fallback sampler (SplendidGrandPiano) ignores CC64 -> extend duration until pedal lifts
              let loP = 0;
              let hiP = this.cfg.pedals.length - 1;
              let idxP = -1;
              while (loP <= hiP) {
                const midP = (loP + hiP) >> 1;
                if (this.cfg.pedals[midP].time <= n.offset) {
                  idxP = midP;
                  loP = midP + 1;
                } else {
                  hiP = midP - 1;
                }
              }
              if (idxP >= 0 && this.cfg.pedals[idxP].cc64 >= 0.5) {
                for (let k = idxP + 1; k < this.cfg.pedals.length; k++) {
                  effOffset = this.cfg.pedals[k].time;
                  if (this.cfg.pedals[k].cc64 < 0.5 || effOffset - n.onset > 8.0) break;
                }
              }
            }
            const durAudioSec = Math.max(0.06, (effOffset - n.onset) / speed);
            this.playLiveNote(effPitch, vel, durAudioSec, ctx.currentTime + deltaAudioSec, 0);
          }
        }
        this.scheduledIds.add(n.id);
      }
      }

      // Post-Run Review Replay: play user's aligned recorded take notes (in "take" or "both" mode)
      if (this.cfg.reviewPlaybackMode !== "score" && this.cfg.reviewTakeNotes.length > 0) {
        const takeNotes = this.cfg.reviewTakeNotes;
        for (let i = 0; i < takeNotes.length; i++) {
          const tn = takeNotes[i];
          if (tn.onset > noteWindowEnd) break;
          if (tn.onset < searchFloor) continue;
          if (this.scheduledReviewIds.has(tn.id)) continue;
          const durAudioSec = Math.max(0.06, (tn.offset - tn.onset) / speed);
          const deltaAudioSec = Math.max(0, (tn.onset - nowSong) / speed);
          this.playLiveNote(tn.pitch, Math.max(24, Math.min(120, tn.velocity)), durAudioSec, ctx.currentTime + deltaAudioSec, 1);
          this.scheduledReviewIds.add(tn.id);
        }
      }
    }

    if (this.cfg.metronomeEnabled && this.cfg.bpm > 20) {
      const stepSec = 60 / this.cfg.bpm / Math.max(1, this.cfg.metronomeSubdiv);
      const startStep = Math.max(this.lastMetroStep + 1, Math.floor(nowSong / stepSec));
      const endStep = Math.floor(metroWindowEnd / stepSec);
      const stepsPerBar = this.cfg.beatsPerBar * Math.max(1, this.cfg.metronomeSubdiv);
      for (let st = startStep; st <= endStep; st++) {
        const songT = st * stepSec;
        if (songT < nowSong - 0.02) continue;
        const deltaAudio = Math.max(0, (songT - nowSong) / speed);
        const isAccent = st % stepsPerBar === 0;
        const isSubdiv = st % Math.max(1, this.cfg.metronomeSubdiv) !== 0;
        this.playClick(ctx.currentTime + deltaAudio, isAccent, isSubdiv);
        this.lastMetroStep = st;
      }
    }

    this.pushWledFrame(nowSong);
    this.lastScheduledTime = Math.max(this.lastScheduledTime, nowSong);
  }

  startFreeMetronome(
    bpm: number,
    beatsPerBar: number,
    subdiv: number,
    silentEveryBars: number,
    onBeat: (beatIdx: number, isAccent: boolean) => void
  ): void {
    this.stopFreeMetronome();
    const ctx = masterClock.ensureContext();
    this.freeMetroNextTime = ctx.currentTime + 0.04;
    this.freeMetroStep = 0;
    this.freeMetroBeatCallback = onBeat;
    const stepDur = 60 / Math.max(30, bpm) / Math.max(1, subdiv);
    const stepsPerBar = beatsPerBar * Math.max(1, subdiv);

    this.freeMetroTimer = window.setInterval(() => {
      const c = masterClock.getContext();
      if (!c) return;
      while (this.freeMetroNextTime < c.currentTime + 0.12) {
        const step = this.freeMetroStep;
        const barIdx = Math.floor(step / stepsPerBar);
        const inBar = step % stepsPerBar;
        const isAccent = inBar === 0;
        const isMainBeat = inBar % Math.max(1, subdiv) === 0;
        const silentBar = silentEveryBars > 0 && (barIdx + 1) % silentEveryBars === 0;

        if (!silentBar) {
          this.playClick(this.freeMetroNextTime, isAccent, !isMainBeat);
        }
        if (isMainBeat && this.freeMetroBeatCallback) {
          const beatNum = Math.floor(inBar / Math.max(1, subdiv));
          const delayMs = Math.max(0, (this.freeMetroNextTime - c.currentTime) * 1000);
          window.setTimeout(() => this.freeMetroBeatCallback?.(beatNum, isAccent), delayMs);
        }
        this.freeMetroNextTime += stepDur;
        this.freeMetroStep += 1;
      }
    }, 25);
  }

  stopFreeMetronome(): void {
    if (this.freeMetroTimer !== null) {
      window.clearInterval(this.freeMetroTimer);
      this.freeMetroTimer = null;
    }
    this.freeMetroBeatCallback = null;
  }

  // Dual-Phase Polyrhythm Trainer (e.g. 3:2, 4:3, 5:4, 5:3, 7:4)
  private playPolyWoodblock(audioTime: number, voice: "both" | "A" | "B"): void {
    const ctx = masterClock.getContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = voice === "B" ? "sine" : "triangle";
    const freq = voice === "both" ? 1360 : voice === "A" ? 960 : 520;
    osc.frequency.setValueAtTime(freq, audioTime);
    const vol = (voice === "both" ? 0.24 : 0.16) * this.cfg.masterVolume;
    gain.gain.setValueAtTime(0.0001, audioTime);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), audioTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioTime + 0.055);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(audioTime);
    osc.stop(audioTime + 0.06);
  }

  startPolyrhythm(
    cycleBpm: number,
    ratioA: number,
    ratioB: number,
    onPulse: (voice: "A" | "B", idx: number) => void
  ): void {
    this.stopPolyrhythm();
    const ctx = masterClock.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();
    // 1 full cycle lasts `ratioB` beats at `cycleBpm` (so e.g. 3:2 at 80 BPM puts B on the quarter pulse and A as triplets)
    const cycleSec = (60 / Math.max(30, cycleBpm)) * Math.max(2, ratioB);
    const stepA = cycleSec / Math.max(2, ratioA);
    const stepB = cycleSec / Math.max(2, ratioB);
    const t0 = ctx.currentTime + 0.05;
    this.polyNextA = t0;
    this.polyNextB = t0;
    this.polyStepA = 0;
    this.polyStepB = 0;

    this.polyTimer = window.setInterval(() => {
      const c = masterClock.getContext();
      if (!c) return;
      const horizon = c.currentTime + 0.12;
      while (this.polyNextA < horizon || this.polyNextB < horizon) {
        if (Math.abs(this.polyNextA - this.polyNextB) < 0.006 && this.polyNextA < horizon) {
          const t = this.polyNextA;
          const idxA = this.polyStepA % ratioA;
          const idxB = this.polyStepB % ratioB;
          this.playPolyWoodblock(t, "both");
          const delayMs = Math.max(0, (t - c.currentTime) * 1000);
          window.setTimeout(() => {
            onPulse("A", idxA);
            onPulse("B", idxB);
          }, delayMs);
          this.polyNextA += stepA;
          this.polyNextB += stepB;
          this.polyStepA += 1;
          this.polyStepB += 1;
        } else if (this.polyNextA <= this.polyNextB) {
          const t = this.polyNextA;
          const idxA = this.polyStepA % ratioA;
          this.playPolyWoodblock(t, "A");
          const delayMs = Math.max(0, (t - c.currentTime) * 1000);
          window.setTimeout(() => onPulse("A", idxA), delayMs);
          this.polyNextA += stepA;
          this.polyStepA += 1;
        } else {
          const t = this.polyNextB;
          const idxB = this.polyStepB % ratioB;
          this.playPolyWoodblock(t, "B");
          const delayMs = Math.max(0, (t - c.currentTime) * 1000);
          window.setTimeout(() => onPulse("B", idxB), delayMs);
          this.polyNextB += stepB;
          this.polyStepB += 1;
        }
      }
    }, 22);
  }

  stopPolyrhythm(): void {
    if (this.polyTimer !== null) {
      window.clearInterval(this.polyTimer);
      this.polyTimer = null;
    }
  }
}

export const pianoEngine = new PianoAudioEngine();
