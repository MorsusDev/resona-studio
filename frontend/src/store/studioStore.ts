import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  type Appearance,
  type PaperId,
  type RollFxPreset,
} from "../appearance";
import { create } from "zustand";
import {
  api,
  setApiBaseUrl,
  type AnnotationItem,
  type AudioSourceMode,
  type BookmarkItem,
  type CleanupNotesAction,
  type CleanupNotesMode,
  type CleanupNotesResponse,
  type FollowMode,
  type FsrsQueueResponse,
  type MeasureClefRule,
  type MeasureSplitRule,
  type NoteEvent,
  type PieceStatus,
  type PluginInfo,
  type PracticeStats,
  type SongDetail,
  type SongSummary,
  type SystemInfo,
  type TakeCompareResult,
  type TranscribeJob,
  type TranscribeOptions,
  type ScoreRules,
} from "../api/client";
import { masterClock } from "../audio/masterClock";
import { micFollowerClient } from "../audio/micFollowerClient";
import { pianoEngine, type PianoToneId, type PlayAlongMetrics, type SoundStatus, type WaitHandMode } from "../audio/pianoEngine";
import {
  checkForAppUpdate,
  configureWled,
  getAppVersion,
  getDesktopBackendStatus,
  getNativeAudioStatus,
  stopNativeAudio,
  isTauriDesktop,
  resolveDesktopBackendUrl,
  retryDesktopBackendBootstrap,
  type AppUpdateInfo,
  type DesktopBackendStatus,
  type NativeAudioStatus,
} from "../desktop/tauriBridge";
import type { GeneratedExercise } from "../midi/pianistTrainers";
import {
  applyHandPaletteCss,
  setCustomHandColors,
  centsToA4Hz,
  KEYBOARD_PRESETS,
  loadHardwareSettings,
  midiOutputBridge,
  saveHardwareSettings,
  type KeyboardRangePreset,
  type PianistHardwareSettings,
} from "../midi/midiSettings";
import { midiScoreFollower } from "../midi/scoreFollower";
import {
  detectAutoBookmarks,
  type ArrangementMode,
  type RhythmicVariationMode,
} from "../midi/songAnalytics";
import { setActiveNoteNaming } from "../midi/theory";
import {
  barOfNote,
  editReplacesOriginalScore,
  engravedBarRange,
  sameScoreRules,
  snapshotSong,
  songScoreRules,
  withBarClef,
  withBarSplit,
  type BarRange,
  type EditSnapshot,
} from "./scoreRules";

export type LayoutMode = "split" | "sheet" | "waterfall";
export type { RollFxPreset };
export type LeftTab = "library" | "metronome" | "chords" | "journal" | "midi" | "ai" | "appearance";
export type InspectorTab = "practice" | "mix" | "score";
export type ScoreFont = "Leland" | "Bravura" | "Petaluma";
export type PracticeStageMode = "play_along" | "spotlight";
export type SpotlightTier = "rehearsal" | "interpretation" | "recital";
export type ReviewPlaybackMode = "both" | "take" | "score";
export type UpdateCheckStatus = "idle" | "checking" | "available" | "up_to_date" | "error";

const UPDATE_PREFS_STORAGE_KEY = "resona_update_prefs_v1";
const AUTO_UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

interface UpdatePrefs {
  autoCheckUpdates: boolean;
  skippedUpdateVersion: string | null;
  lastUpdateCheckMs: number;
  cachedUpdateInfo: AppUpdateInfo | null;
}

function loadUpdatePrefs(): UpdatePrefs {
  try {
    const raw = window.localStorage.getItem(UPDATE_PREFS_STORAGE_KEY);
    if (!raw) {
      return {
        autoCheckUpdates: true,
        skippedUpdateVersion: null,
        lastUpdateCheckMs: 0,
        cachedUpdateInfo: null,
      };
    }
    const parsed = JSON.parse(raw) as Partial<UpdatePrefs>;
    const cached =
      parsed.cachedUpdateInfo &&
      typeof parsed.cachedUpdateInfo === "object" &&
      typeof parsed.cachedUpdateInfo.latest_version === "string" &&
      typeof parsed.cachedUpdateInfo.current_version === "string"
        ? parsed.cachedUpdateInfo
        : null;
    return {
      autoCheckUpdates: typeof parsed.autoCheckUpdates === "boolean" ? parsed.autoCheckUpdates : true,
      skippedUpdateVersion: typeof parsed.skippedUpdateVersion === "string" ? parsed.skippedUpdateVersion : null,
      lastUpdateCheckMs: typeof parsed.lastUpdateCheckMs === "number" ? parsed.lastUpdateCheckMs : 0,
      cachedUpdateInfo: cached,
    };
  } catch {
    return {
      autoCheckUpdates: true,
      skippedUpdateVersion: null,
      lastUpdateCheckMs: 0,
      cachedUpdateInfo: null,
    };
  }
}

function saveUpdatePrefs(prefs: UpdatePrefs): void {
  try {
    window.localStorage.setItem(UPDATE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export interface ReviewOverlayState {
  result: TakeCompareResult;
  startSec: number;
  endSec: number;
  alignedTakeNotes: NoteEvent[];
}

export interface BackwardsChainState {
  active: boolean;
  targetStartBar: number;
  targetEndBar: number;
  currentStartBar: number;
}

export interface UncertainHandCluster {
  index: number;
  startSec: number;
  endSec: number;
  noteIds: string[];
  minConfidence: number;
  measure: number | null;
}

export function computeUncertainHandClusters(
  notes: NoteEvent[],
  measures: Array<{ number: number; start_sec: number; end_sec: number }>,
  threshold = 0.72
): UncertainHandCluster[] {
  const candidates = notes
    .filter((n) => !n.hand_locked && typeof n.hand_confidence === "number" && n.hand_confidence < threshold)
    .sort((a, b) => a.onset - b.onset);
  if (candidates.length === 0) return [];

  const clusters: UncertainHandCluster[] = [];
  for (const n of candidates) {
    const prev = clusters[clusters.length - 1];
    if (prev && n.onset - prev.endSec <= 1.6) {
      prev.endSec = Math.max(prev.endSec, n.offset);
      prev.noteIds.push(n.id);
      prev.minConfidence = Math.min(prev.minConfidence, n.hand_confidence ?? 1);
    } else {
      const m = measures.find((x) => n.onset >= x.start_sec && n.onset < x.end_sec);
      clusters.push({
        index: clusters.length,
        startSec: n.onset,
        endSec: n.offset,
        noteIds: [n.id],
        minConfidence: n.hand_confidence ?? 0.5,
        measure: m ? m.number : null,
      });
    }
  }
  return clusters;
}

interface StudioState {
  system: SystemInfo | null;
  plugins: PluginInfo[];
  songs: SongSummary[];
  currentSong: SongDetail | null;
  selectedNoteId: string | null;
  selectedNoteIds: string[];
  pastNotes: EditSnapshot[];
  futureNotes: EditSnapshot[];
  /** Bars picked by clicking the staff; the Score tab's per-measure tools follow this range. */
  selectedBars: BarRange | null;
  /** Set while asking whether an edit may replace an imported score's original engraving. */
  importEditPrompt: ((proceed: boolean) => void) | null;

  // Playback & Practice
  isPlaying: boolean;
  speed: number;
  transpose: number;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  autoRampEnabled: boolean;
  rampStepPct: number;
  rampMaxSpeed: number;
  crossfade: number;
  audioSyncOffsetMs: number;
  audioSource: AudioSourceMode;
  pianoTone: PianoToneId;
  customSoundFontName: string | null;
  rhEnabled: boolean;
  lhEnabled: boolean;
  rhVolume: number;
  lhVolume: number;
  masterVolume: number;
  metronomeEnabled: boolean;
  metronomeSubdiv: number;
  waitMode: boolean;
  waitHand: WaitHandMode;
  followMode: FollowMode;
  followConfidence: number;
  followError: string | null;
  countInBars: 0 | 1 | 2;
  countInText: string | null;
  memoryFadePct: number; // 0..100
  rollLookaheadSec: number;

  // Live Play-Along Accuracy, Practice Journal, DTW Review & USB MIDI Take Recorder
  playAlong: PlayAlongMetrics;
  practiceStats: PracticeStats | null;
  fsrsQueue: FsrsQueueResponse | null;
  sessionStartMs: number | null;
  midiTakeRecording: boolean;
  takeCompareResult: TakeCompareResult | null;

  // Phase B: Dedicated Practice Stage, Spotlight Tiers, Post-Run Review & Conservatory Drills
  practiceStageOpen: boolean;
  practiceMode: PracticeStageMode;
  spotlightTier: SpotlightTier;
  reviewOverlay: ReviewOverlayState | null;
  reviewPlaybackMode: ReviewPlaybackMode;
  backwardsChain: BackwardsChainState | null;
  rhythmicVariation: RhythmicVariationMode;
  arrangementMode: ArrangementMode;
  showDifficultyHeatmap: boolean;
  companionModalOpen: boolean;
  handMirrorOpen: boolean;
  nativeAudioStatus: NativeAudioStatus | null;
  /** Says when the chosen piano tone can't really play (sound files missing) */
  soundStatus: SoundStatus;

  // Transcription Settings
  transcribeOpts: TranscribeOptions;
  activeJob: TranscribeJob | null;
  busyMessage: string | null;
  backendBootStatus: DesktopBackendStatus | null;

  // UI & Layout
  layout: LayoutMode;
  leftTab: LeftTab;
  inspectorTab: InspectorTab;
  scoreFont: ScoreFont;
  leftOpen: boolean;
  rightOpen: boolean;
  appearance: Appearance;
  darkSheetPaper: boolean;
  showPitchLabels: boolean;
  showPerformanceCurves: boolean;
  annotateMode: boolean;
  rollFxPreset: RollFxPreset;
  scaleRootPc: number;
  scaleName: string;
  theoryHighlightPitches: number[];
  trainerModal: "sight_reading" | "ear_trainer" | null;
  exportModal: "mp4" | "wav" | null;
  commandPaletteOpen: boolean;

  // App Updates
  appVersion: string | null;
  updateStatus: UpdateCheckStatus;
  updateInfo: AppUpdateInfo | null;
  updateError: string | null;
  updateModalOpen: boolean;
  autoCheckUpdates: boolean;
  skippedUpdateVersion: string | null;
  lastUpdateCheckMs: number;

  // Hardware WebMIDI & Ergonomics
  midiDevices: string[];
  midiOutputDevices: string[];
  livePressedPitches: number[];
  liveSustainValue: number;
  hardware: PianistHardwareSettings;
  learningRangeStage: "idle" | "low" | "high";
  learnedLowTemp: number | null;
  uncertainHandIdx: number;

  // Actions
  init: () => Promise<void>;
  retryBackendBootstrap: () => Promise<void>;
  refreshPlugins: () => Promise<void>;
  installPlugin: (pluginId: string) => Promise<void>;
  refreshSongs: () => Promise<void>;
  refreshPracticeStats: () => Promise<void>;
  refreshFsrsQueue: () => Promise<void>;
  submitFsrsReview: (payload: {
    song_id: string;
    song_title?: string;
    section_id?: string;
    section_label?: string;
    rating: 1 | 2 | 3 | 4;
    start_sec?: number | null;
    end_sec?: number | null;
  }) => Promise<void>;
  deleteFsrsCard: (cardId: string) => Promise<void>;
  enterPracticeStage: (mode?: PracticeStageMode) => void;
  exitPracticeStage: () => void;
  setPracticeMode: (mode: PracticeStageMode) => void;
  setSpotlightTier: (tier: SpotlightTier) => void;
  finishPracticeRun: () => Promise<void>;
  setReviewPlaybackMode: (mode: ReviewPlaybackMode) => void;
  revisitWeakBars: () => void;
  clearReviewOverlay: () => void;
  startBackwardsChain: (startBar: number, endBar: number) => void;
  expandBackwardsChain: () => boolean;
  stopBackwardsChain: () => void;
  setRhythmicVariation: (mode: RhythmicVariationMode) => void;
  setArrangementMode: (mode: ArrangementMode) => void;
  setCompanionModalOpen: (open: boolean) => void;
  setHandMirrorOpen: (open: boolean) => void;
  loadStarterPack: () => Promise<number>;
  refreshNativeAudioStatus: () => Promise<void>;
  turnOffNativeAudio: () => Promise<void>;
  reloadSounds: () => Promise<void>;
  toggleDifficultyHeatmap: () => void;
  autoGenerateBookmarks: () => Promise<number>;
  applyTappedBeatGrid: (tapTimes: number[], timeSignature: string, snapToOnsets?: boolean) => Promise<void>;
  selectSong: (id: string) => Promise<void>;
  createBlankSong: (title?: string, bpm?: number, timeSignature?: string) => Promise<void>;
  uploadFile: (file: File, customTitle?: string) => Promise<void>;
  scanSheetFile: (file: File, customTitle?: string) => Promise<void>;
  importFromUrl: (url: string, customTitle?: string) => Promise<void>;
  dismissActiveJob: () => void;
  toggleMidiTakeRecord: () => Promise<void>;
  togglePlay: () => void;
  stopPlayback: () => void;
  seek: (sec: number) => void;
  setSpeed: (s: number) => void;
  setTranspose: (st: number) => void;
  setLoop: (enabled: boolean, start?: number, end?: number) => void;
  setAutoRamp: (enabled: boolean, stepPct?: number, maxSpeed?: number) => void;
  setCrossfade: (val: number) => void;
  setAudioSyncOffsetMs: (ms: number) => void;
  setAudioSource: (source: AudioSourceMode) => void;
  setPianoTone: (tone: PianoToneId) => void;
  loadCustomSoundFont: (file: File) => Promise<void>;
  setTheoryHighlightPitches: (pitches: number[]) => void;
  setTrainerModal: (modal: "sight_reading" | "ear_trainer" | null) => void;
  setExportModal: (modal: "mp4" | "wav" | null) => void;
  loadGeneratedExercise: (ex: GeneratedExercise) => void;
  setHandState: (hand: "L" | "R", enabled?: boolean, volume?: number) => void;
  setMasterVolume: (val: number) => void;
  setMetronome: (enabled: boolean, subdiv?: number) => void;
  setWaitMode: (enabled: boolean, hand?: WaitHandMode) => void;
  setFollowMode: (mode: FollowMode) => Promise<void>;
  setCountInBars: (bars: 0 | 1 | 2) => void;
  setMemoryFadePct: (pct: number) => void;
  setRollLookaheadSec: (sec: number) => void;
  resetPlayAlong: () => void;
  savePracticeSession: () => Promise<void>;
  addBookmark: (timeSec?: number, label?: string) => Promise<void>;
  removeBookmark: (bookmarkId: string) => Promise<void>;
  upsertAnnotation: (measure: number, text: string, color?: string | null) => Promise<void>;
  removeAnnotation: (annotationId: string) => Promise<void>;
  updateSongMeta: (songId: string, meta: { status?: PieceStatus; tags?: string[] }) => Promise<void>;
  compareWithTake: (takeSongId: string, useLoopSlice?: boolean) => Promise<void>;
  clearTakeCompare: () => void;
  setLayout: (layout: LayoutMode) => void;
  setLeftTab: (tab: LeftTab) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setScoreFont: (font: ScoreFont) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  setAppearance: (partial: Partial<Appearance>) => void;
  toggleDarkSheetPaper: () => void;
  togglePitchLabels: () => void;
  togglePerformanceCurves: () => void;
  setAnnotateMode: (enabled: boolean) => void;
  setRollFxPreset: (preset: RollFxPreset) => void;
  setScaleOverlay: (rootPc: number, scaleName: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setTranscribeOpts: (partial: Partial<TranscribeOptions>) => void;
  applyPedalSustainToCurrentSong: () => Promise<void>;
  selectNote: (id: string | null, additive?: boolean) => void;
  addNoteAt: (pitch: number, onset: number, duration?: number) => Promise<void>;
  flipSelectedNoteHand: () => Promise<void>;
  nudgeSelectedNotesPitch: (deltaSemitones: number) => Promise<void>;
  toggleSelectedNotesDeactivated: () => Promise<void>;
  setSelectedNoteFinger: (finger: number) => Promise<void>;
  updateNoteTiming: (noteId: string, onset: number, offset: number, pitch?: number) => Promise<void>;
  deleteSelectedNote: () => Promise<void>;
  cleanupMeasureNotes: (payload: {
    start_bar: number;
    end_bar?: number;
    staff?: "both" | "R" | "L";
    mode?: CleanupNotesMode;
    action: CleanupNotesAction;
    vel_ratio?: number;
    min_vel?: number;
  }) => Promise<CleanupNotesResponse | null>;
  undoNotes: () => Promise<void>;
  redoNotes: () => Promise<void>;
  joinSelectedNotes: () => Promise<void>;
  selectNotes: (ids: string[]) => void;
  selectBars: (range: BarRange | null) => void;
  /** Resolves to false when the user declines to replace an imported score's original engraving. */
  confirmImportEdit: () => Promise<boolean>;
  setBarClef: (range: BarRange, staff: 1 | 2, clef: "G" | "F" | null) => Promise<void>;
  setBarSplit: (range: BarRange, splitPoint: number) => Promise<void>;
  autoJoinChoppedNotes: () => Promise<number>;
  stepThrough: (direction: 1 | -1) => void;
  jumpToUncertainHand: (index: number, loopPassage?: boolean) => void;
  confirmUncertainHandCluster: (noteIds: string[]) => Promise<void>;
  updateHardware: (partial: Partial<PianistHardwareSettings>) => Promise<void>;
  applyKeyboardPreset: (preset: Exclude<KeyboardRangePreset, "custom">) => Promise<void>;
  startLearnKeyboardRange: () => void;
  cancelLearnKeyboardRange: () => void;
  consumeLearnedRangeKey: (pitch: number) => boolean;
  setMidiOutputDevices: (devs: string[]) => void;
  setLiveSustainValue: (val01: number) => void;
  reEngraveCurrent: (opts: {
    bpm?: number | null;
    key_signature?: string | null;
    time_signature: string;
    quantize_grid: number;
    split_point: number;
    show_chords: boolean;
    show_fingerings: boolean;
    show_dynamics: boolean;
    hand_size: "S" | "M" | "L";
    rubato_beat_track?: boolean;
    transpose?: number;
    auto_ottava?: boolean;
    staff1_clef?: "G" | "F";
    staff2_clef?: "auto" | "F" | "G";
    measure_clefs?: MeasureClefRule[];
    measure_split_points?: MeasureSplitRule[];
  }) => Promise<void>;
  toggleFavoriteSong: (id: string) => Promise<void>;
  deleteSongById: (id: string) => Promise<void>;
  setMidiDevices: (devs: string[]) => void;
  setLiveKey: (type: "on" | "off", pitch: number) => void;
  checkForUpdates: (opts?: { manual?: boolean }) => Promise<void>;
  setUpdateModalOpen: (open: boolean) => void;
  skipUpdateVersion: (version: string) => void;
  setAutoCheckUpdates: (enabled: boolean) => void;
}

function syncEngineFromState(st: StudioState): void {
  const song = st.currentSong;
  const beatsPerBar = song ? parseInt(song.time_signature.split("/")[0] || "4", 10) || 4 : 4;
  pianoEngine.updateConfig({
    notes: song?.notes ?? [],
    pedals: song?.pedals ?? [],
    measures: song?.measures ?? [],
    rhEnabled: st.rhEnabled,
    lhEnabled: st.lhEnabled,
    rhVolume: st.rhVolume,
    lhVolume: st.lhVolume,
    masterVolume: st.masterVolume,
    crossfade: song?.has_audio ? st.crossfade : 1.0,
    audioSyncOffsetMs: st.audioSyncOffsetMs,
    transpose: st.transpose,
    metronomeEnabled: st.metronomeEnabled,
    bpm: song?.bpm ?? 120,
    beatsPerBar,
    timeSignature: song?.time_signature ?? "4/4",
    metronomeSubdiv: st.metronomeSubdiv,
    waitMode: st.waitMode,
    waitHand: st.waitHand,
    countInBars: st.countInBars,
    liveBypassLimiter: st.hardware.liveBypassLimiter,
    keyboardRangeLow: st.hardware.keyboardRangeLow,
    keyboardRangeHigh: st.hardware.keyboardRangeHigh,
    octaveInOutOfRange: st.hardware.octaveInOutOfRange,
    midiOutputMode: st.hardware.midiOutputMode,
    midiOutputConnected: Boolean(st.hardware.midiOutputPort),
    muteInternalOnMidiOut: st.hardware.muteInternalOnMidiOut,
    midiThruToOutput: st.hardware.midiThruToOutput,
    a4TuningCents: st.hardware.a4TuningCents,
    rhythmicVariation: st.rhythmicVariation,
    arrangementMode: st.arrangementMode,
    reviewPlaybackMode: st.reviewOverlay ? st.reviewPlaybackMode : "score",
    reviewTakeNotes: st.reviewOverlay ? st.reviewOverlay.alignedTakeNotes : [],
    nativeAudioActive: Boolean(st.nativeAudioStatus?.active),
    wledEnabled: st.hardware.wledEnabled,
    handPaletteId: st.hardware.handPaletteId,
  });
}

const EMPTY_METRICS: PlayAlongMetrics = {
  hits: 0,
  misses: 0,
  streak: 0,
  bestStreak: 0,
  accuracyPct: 100,
  avgTimingMs: 0,
};

let masteryPersistTimer: number | null = null;
let noteEditRev = 0;
let savedPracticeLayout: {
  leftOpen: boolean;
  rightOpen: boolean;
  layout: LayoutMode;
  speed: number;
  waitMode: boolean;
  metronomeEnabled: boolean;
  showPitchLabels: boolean;
} | null = null;

function alignCapturedTakeToReference(
  capturedNotes: NoteEvent[],
  result: TakeCompareResult,
  startSec: number
): NoteEvent[] {
  const out: NoteEvent[] = [];
  let idx = 0;
  for (const r of result.note_reviews ?? []) {
    if (r.status === "missed") continue;
    const shiftSec = (r.drift_ms || 0) / 1000;
    const on = Math.max(0, r.onset + shiftSec);
    const dur = Math.max(0.08, r.offset - r.onset);
    out.push({
      id: `rev_m_${idx++}`,
      pitch: r.pitch,
      onset: on,
      offset: on + dur,
      velocity: r.take_vel ?? r.ref_vel ?? 82,
      hand: r.hand === "L" ? "L" : "R",
    });
  }
  for (const ex of result.extra_notes ?? []) {
    out.push({
      id: `rev_e_${idx++}`,
      pitch: ex.pitch,
      onset: ex.aligned_onset,
      offset: ex.aligned_offset,
      velocity: ex.velocity,
      hand: ex.pitch < 60 ? "L" : "R",
    });
  }
  if (out.length === 0 && capturedNotes.length > 0) {
    return capturedNotes.map((n, i) => ({
      ...n,
      id: `rev_raw_${i}`,
      onset: startSec + n.onset,
      offset: startSec + n.offset,
    }));
  }
  return out.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
}

const initialHardware = loadHardwareSettings();
const initialUpdatePrefs = loadUpdatePrefs();
masterClock.setPreferredLatencyHint(initialHardware.latencyMode);
setActiveNoteNaming(initialHardware.noteNaming);
setCustomHandColors(initialHardware.handCustomRh, initialHardware.handCustomLh);
applyHandPaletteCss(initialHardware.handPaletteId);
const initialAppearance = loadAppearance();
applyAppearance(initialAppearance);
/** Paper to return to when dark paper is switched off */
let lastLightPaper: PaperId = initialAppearance.paper === "dark" ? "ivory" : initialAppearance.paper;

export const useStudioStore = create<StudioState>((set, get) => {
  pianoEngine.setListeners({
    onMetrics: (m) => set({ playAlong: m }),
    onCountIn: (label) => set({ countInText: label }),
    onSoundStatus: (soundStatus) => set({ soundStatus }),
    onBarMastery: (measureNum, pct) => {
      const song = get().currentSong;
      if (!song) return;
      const nextMastery = { ...(song.mastery || {}), [String(measureNum)]: pct };
      set({ currentSong: { ...song, mastery: nextMastery } });
      if (masteryPersistTimer !== null) window.clearTimeout(masteryPersistTimer);
      masteryPersistTimer = window.setTimeout(() => {
        const cur = get().currentSong;
        if (cur) void api.saveMastery(cur.id, cur.mastery).catch(() => {});
      }, 1500);
    },
  });

  masterClock.setCallbacks(
    () => {
      const st = get();
      // Backwards Chaining: automatically expand 1 bar earlier after each clean loop pass
      if (st.backwardsChain?.active && st.backwardsChain.currentStartBar > st.backwardsChain.targetStartBar) {
        const shouldGateClean = st.waitMode || st.midiDevices.length > 0;
        const passClean = !shouldGateClean || pianoEngine.consumeLoopRoundWasClean(true);
        if (passClean) {
          st.expandBackwardsChain();
          return;
        }
      }
      if (st.autoRampEnabled && st.speed < st.rampMaxSpeed) {
        const shouldGateClean = st.hardware.cleanAutoRampOnly && (st.waitMode || st.midiDevices.length > 0);
        const canBump = !shouldGateClean || pianoEngine.consumeLoopRoundWasClean(true);
        if (canBump) {
          const next = Math.min(st.rampMaxSpeed, Math.round((st.speed + st.rampStepPct / 100) * 100) / 100);
          st.setSpeed(next);
        }
      } else {
        pianoEngine.consumeLoopRoundWasClean(false);
      }
    },
    () => {
      const st = get();
      pianoEngine.pauseTransport();
      void st.savePracticeSession();
      set({ isPlaying: false });
      if (st.practiceStageOpen && !st.reviewOverlay) {
        void st.finishPracticeRun();
      }
    }
  );

  /** Apply notes + score rules optimistically, then re-engrave them on the backend in one request. */
  const commitEdit = async (
    notes: NoteEvent[],
    rules: ScoreRules,
    history: Pick<StudioState, "pastNotes" | "futureNotes">
  ): Promise<void> => {
    const song = get().currentSong;
    if (!song) return;
    const rev = ++noteEditRev;
    set({
      ...history,
      currentSong: {
        ...song,
        notes,
        note_count: notes.filter((n) => !n.deactivated).length,
        settings: { ...song.settings, ...rules },
      },
    });
    syncEngineFromState(get());
    const updated = await api.updateNotes(song.id, notes, true, rules);
    if (rev === noteEditRev && get().currentSong?.id === song.id) {
      set({ currentSong: updated });
      syncEngineFromState(get());
    }
  };

  return {
    system: null,
    plugins: [],
    songs: [],
    currentSong: null,
    selectedNoteId: null,
    selectedNoteIds: [],
    pastNotes: [],
    futureNotes: [],
    selectedBars: null,
    importEditPrompt: null,

    isPlaying: false,
    speed: 1.0,
    transpose: 0,
    loopEnabled: false,
    loopStart: 0,
    loopEnd: 12,
    autoRampEnabled: false,
    rampStepPct: 5,
    rampMaxSpeed: 1.0,
    crossfade: 1.0,
    audioSyncOffsetMs: (() => {
      try {
        const raw = window.localStorage.getItem("resona_audio_sync_offset_ms");
        const parsed = raw ? Number(raw) : 0;
        return Number.isFinite(parsed) ? Math.max(-150, Math.min(150, Math.round(parsed))) : 0;
      } catch {
        return 0;
      }
    })(),
    audioSource: "mix",
    pianoTone: "concert_grand",
    customSoundFontName: null,
    rhEnabled: true,
    lhEnabled: true,
    rhVolume: 1.0,
    lhVolume: 0.9,
    masterVolume: 0.95,
    metronomeEnabled: false,
    metronomeSubdiv: 1,
    waitMode: false,
    waitHand: "both",
    followMode: "off",
    followConfidence: 0,
    followError: null,
    countInBars: 0,
    countInText: null,
    memoryFadePct: 0,
    rollLookaheadSec: 3.2,

    playAlong: EMPTY_METRICS,
    practiceStats: null,
    fsrsQueue: null,
    sessionStartMs: null,
    midiTakeRecording: false,
    takeCompareResult: null,

    practiceStageOpen: false,
    practiceMode: "play_along",
    spotlightTier: "rehearsal",
    reviewOverlay: null,
    reviewPlaybackMode: "both",
    backwardsChain: null,
    rhythmicVariation: "straight",
    arrangementMode: "original",
    showDifficultyHeatmap: true,
    companionModalOpen: false,
    handMirrorOpen: false,
    nativeAudioStatus: null,
    soundStatus: "ok",

    transcribeOpts: {
      tta: false,
      note_bias: 1.2,
      extend_pedal: true,
      device: "cuda",
      quantize_grid: 4,
      split_point: 60,
      time_signature: "auto",
      show_chords: true,
      rubato_beat_track: true,
      isolate_piano: false,
      stem_model: "bs_roformer_sw",
    },
    activeJob: null,
    busyMessage: null,
    backendBootStatus: null,

    layout: "split",
    leftTab: "library",
    inspectorTab: "practice",
    scoreFont: "Leland",
    leftOpen: true,
    rightOpen: false,
    appearance: initialAppearance,
    darkSheetPaper: initialAppearance.paper === "dark",
    showPitchLabels: true,
    showPerformanceCurves: false,
    annotateMode: false,
    rollFxPreset: initialAppearance.fx,
    scaleRootPc: 0,
    scaleName: "None",
    theoryHighlightPitches: [],
    trainerModal: null,
    exportModal: null,
    commandPaletteOpen: false,

    appVersion: null,
    updateStatus: initialUpdatePrefs.cachedUpdateInfo?.update_available ? "available" : "idle",
    updateInfo: initialUpdatePrefs.cachedUpdateInfo,
    updateError: null,
    updateModalOpen: false,
    autoCheckUpdates: initialUpdatePrefs.autoCheckUpdates,
    skippedUpdateVersion: initialUpdatePrefs.skippedUpdateVersion,
    lastUpdateCheckMs: initialUpdatePrefs.lastUpdateCheckMs,

    midiDevices: [],
    midiOutputDevices: [],
    livePressedPitches: [],
    liveSustainValue: 0,
    hardware: initialHardware,
    learningRangeStage: "idle",
    learnedLowTemp: null,
    uncertainHandIdx: 0,

    init: async () => {
      try {
        if (isTauriDesktop()) {
          void getAppVersion().then((ver) => {
            if (!ver) return;
            const cur = get();
            const cached = cur.updateInfo;
            // Invalidate stale timestamp or cached result whenever the installed version changes
            if ((!cached && cur.lastUpdateCheckMs > 0) || (cached && cached.current_version !== ver)) {
              saveUpdatePrefs({
                autoCheckUpdates: cur.autoCheckUpdates,
                skippedUpdateVersion: cur.skippedUpdateVersion,
                lastUpdateCheckMs: 0,
                cachedUpdateInfo: null,
              });
              set({
                appVersion: ver,
                updateInfo: null,
                updateStatus: "idle",
                lastUpdateCheckMs: 0,
              });
            } else {
              set({ appVersion: ver });
            }
            window.setTimeout(() => {
              void get().checkForUpdates({ manual: false });
            }, 1500);
          });
        }

        const desktopBase = await resolveDesktopBackendUrl();
        if (desktopBase) setApiBaseUrl(desktopBase);
        // Preload Grand Piano samples in the background after backend base URL is resolved
        void pianoEngine.ensurePianoLoaded();

        // Wait for local desktop backend (including automatic first-run Python setup if needed)
        let sys: SystemInfo | null = null;
        const maxAttempts = isTauriDesktop() ? 420 : 20;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          if (isTauriDesktop()) {
            const st = await getDesktopBackendStatus();
            if (st) {
              set({ backendBootStatus: st.state === "ready" ? null : st });
              if (st.state === "error") {
                return;
              }
            }
          }
          try {
            sys = await api.getSystem();
            set({ backendBootStatus: null });
            break;
          } catch {
            if (attempt === maxAttempts - 1) throw new Error("Could not connect to Resona Studio backend");
            await new Promise((r) => window.setTimeout(r, isTauriDesktop() ? 600 : 350));
          }
        }
        if (!sys) return;

        // Ensure offline soundfonts load once backend is up (in case initial fetch happened before boot)
        void pianoEngine.ensurePianoLoaded();

        const [songs, stats, plugins, fsrsQueue] = await Promise.all([
          api.listSongs(),
          api.getPracticeStats().catch(() => null),
          api.listPlugins().catch(() => []),
          api.getFsrsQueue().catch(() => null),
        ]);
        set((s) => ({
          system: sys,
          plugins,
          songs,
          practiceStats: stats,
          fsrsQueue,
          transcribeOpts: { ...s.transcribeOpts, device: sys.default_device },
        }));
        if (songs.length > 0 && !get().currentSong) {
          await get().selectSong(songs[0].id);
        }

        // Automatically download Salamander C5 Concert Grand SoundFont & Resona-AMT V1.0 on first launch
        const sfPlugin = plugins.find((p) => p.id === "piano_soundfonts");
        if (sfPlugin && sfPlugin.status !== "ready" && sfPlugin.install_status !== "installing") {
          void get().installPlugin("piano_soundfonts");
        }
        const amtPlugin = plugins.find((p) => p.id === "resona_amt");
        if (amtPlugin && amtPlugin.status !== "ready" && amtPlugin.install_status !== "installing") {
          void get().installPlugin("resona_amt");
        }
      } catch (err) {
        console.error("Failed to connect to Resona Studio backend:", err);
      }
    },

    refreshPlugins: async () => {
      const plugins = await api.listPlugins().catch(() => get().plugins);
      set({ plugins });
    },

    retryBackendBootstrap: async () => {
      const st = await retryDesktopBackendBootstrap();
      if (st) {
        set({ backendBootStatus: st.state === "ready" ? null : st });
      }
      await get().init();
    },

    installPlugin: async (pluginId: string) => {
      await api.installPlugin(pluginId);
      await get().refreshPlugins();
      const pollInstall = async () => {
        const list = await api.listPlugins().catch(() => null);
        if (!list) return;
        set({ plugins: list });
        const item = list.find((p) => p.id === pluginId);
        if (item?.install_status === "installing") {
          window.setTimeout(pollInstall, 1400);
        } else if (pluginId === "piano_soundfonts") {
          // Also after an error: one of the two sound files may have arrived
          void pianoEngine.reloadSoundFonts();
        } else if (item?.install_status === "done") {
          if (pluginId === "resona_amt") {
            const sys = await api.getSystem().catch(() => null);
            if (sys) {
              set((s) => ({
                system: sys,
                transcribeOpts: { ...s.transcribeOpts, device: sys.default_device },
              }));
            }
          }
        }
      };
      window.setTimeout(pollInstall, 1400);
    },

    refreshSongs: async () => {
      const songs = await api.listSongs();
      set({ songs });
    },

    refreshPracticeStats: async () => {
      const stats = await api.getPracticeStats().catch(() => null);
      if (stats) set({ practiceStats: stats });
    },

    refreshFsrsQueue: async () => {
      const fsrsQueue = await api.getFsrsQueue().catch(() => null);
      if (fsrsQueue) set({ fsrsQueue });
    },

    submitFsrsReview: async (payload) => {
      await api.submitFsrsReview(payload);
      await get().refreshFsrsQueue();
    },

    deleteFsrsCard: async (cardId) => {
      await api.deleteFsrsCard(cardId).catch(() => {});
      await get().refreshFsrsQueue();
    },

    enterPracticeStage: (mode) => {
      const st = get();
      if (!st.currentSong) return;
      if (!st.practiceStageOpen) {
        savedPracticeLayout = {
          leftOpen: st.leftOpen,
          rightOpen: st.rightOpen,
          layout: st.layout,
          speed: st.speed,
          waitMode: st.waitMode,
          metronomeEnabled: st.metronomeEnabled,
          showPitchLabels: st.showPitchLabels,
        };
      }
      const nextMode = mode ?? st.practiceMode;
      set({
        practiceStageOpen: true,
        practiceMode: nextMode,
        leftOpen: false,
        rightOpen: false,
        reviewOverlay: null,
        reviewPlaybackMode: "both",
      });
      if (nextMode === "spotlight") {
        get().setSpotlightTier(st.spotlightTier);
      } else {
        syncEngineFromState(get());
      }
    },

    exitPracticeStage: () => {
      const st = get();
      if (!st.practiceStageOpen) return;
      pianoEngine.pauseTransport();
      pianoEngine.stopPracticeRunCapture();
      const snap = savedPracticeLayout;
      savedPracticeLayout = null;
      if (snap) {
        pianoEngine.syncSpeed(snap.speed);
      }
      set({
        practiceStageOpen: false,
        isPlaying: false,
        reviewOverlay: null,
        reviewPlaybackMode: "score",
        backwardsChain: null,
        ...(snap
          ? {
              leftOpen: snap.leftOpen,
              rightOpen: snap.rightOpen,
              layout: snap.layout,
              speed: snap.speed,
              waitMode: snap.waitMode,
              metronomeEnabled: snap.metronomeEnabled,
              showPitchLabels: snap.showPitchLabels,
            }
          : { leftOpen: true, rightOpen: true }),
      });
      syncEngineFromState(get());
    },

    setPracticeMode: (mode) => {
      const st = get();
      set({ practiceMode: mode, reviewOverlay: null });
      if (mode === "spotlight") {
        get().setSpotlightTier(st.spotlightTier);
      } else {
        syncEngineFromState(get());
      }
    },

    setSpotlightTier: (tier) => {
      const st = get();
      if (tier === "rehearsal") {
        set({ spotlightTier: tier, waitMode: false });
      } else if (tier === "interpretation") {
        const nextSpeed = Math.max(0.8, st.speed);
        pianoEngine.syncSpeed(nextSpeed);
        set({ spotlightTier: tier, waitMode: false, metronomeEnabled: false, speed: nextSpeed });
      } else {
        // Recital: 100% tempo, no metronome, no visual crutches
        pianoEngine.syncSpeed(1.0);
        set({
          spotlightTier: tier,
          waitMode: false,
          metronomeEnabled: false,
          speed: 1.0,
          showPitchLabels: false,
        });
      }
      syncEngineFromState(get());
    },

    finishPracticeRun: async () => {
      const st = get();
      const song = st.currentSong;
      if (!song) return;
      const cap = pianoEngine.stopPracticeRunCapture();
      if (cap.notes.length < 3) return;
      const startSec = Math.max(0, cap.startSongSec - 0.15);
      const endSec = Math.min(song.duration_sec, Math.max(cap.endSongSec + 0.5, startSec + 1.5));
      try {
        const result = await api.compareTake(song.id, {
          take_notes: cap.notes,
          take_pedals: cap.pedals.length > 0 ? cap.pedals : undefined,
          start_sec: startSec,
          end_sec: endSec,
        });
        const alignedTakeNotes = alignCapturedTakeToReference(cap.notes, result, startSec);
        set({
          reviewOverlay: { result, startSec, endSec, alignedTakeNotes },
          reviewPlaybackMode: "both",
          takeCompareResult: result,
        });
        pianoEngine.seekTransport(startSec);
        syncEngineFromState(get());
      } catch {
        // ignore review alignment errors if offline
      }
    },

    setReviewPlaybackMode: (reviewPlaybackMode) => {
      set({ reviewPlaybackMode });
      syncEngineFromState(get());
    },

    revisitWeakBars: () => {
      const st = get();
      const song = st.currentSong;
      const bars = st.reviewOverlay?.result.per_bar ?? st.takeCompareResult?.per_bar ?? [];
      if (!song || bars.length === 0) return;

      // Find lowest-accuracy contiguous window (up to 4 bars)
      const sorted = [...bars].sort((a, b) => a.accuracy_pct - b.accuracy_pct);
      const worstBar = sorted[0].measure;
      const weakNums = bars
        .filter((b) => b.measure >= worstBar - 1 && b.measure <= worstBar + 2 && b.accuracy_pct < 92)
        .map((b) => b.measure);
      const minBar = weakNums.length ? Math.min(...weakNums) : worstBar;
      const maxBar = weakNums.length ? Math.max(...weakNums) : worstBar;

      const mStart = song.measures.find((m) => m.number === minBar);
      const mEnd = song.measures.find((m) => m.number === maxBar);
      if (!mStart || !mEnd) return;

      set({ reviewOverlay: null, reviewPlaybackMode: "score" });
      get().setLoop(true, mStart.start_sec, mEnd.end_sec);
      get().seek(mStart.start_sec);
      syncEngineFromState(get());
    },

    clearReviewOverlay: () => {
      set({ reviewOverlay: null, reviewPlaybackMode: "score" });
      syncEngineFromState(get());
    },

    startBackwardsChain: (startBar, endBar) => {
      const song = get().currentSong;
      if (!song || song.measures.length === 0) return;
      const lo = Math.max(1, Math.min(startBar, endBar));
      const hi = Math.min(song.measures.length, Math.max(startBar, endBar));
      const mEnd = song.measures.find((m) => m.number === hi);
      if (!mEnd) return;
      set({
        backwardsChain: {
          active: true,
          targetStartBar: lo,
          targetEndBar: hi,
          currentStartBar: hi,
        },
      });
      get().setLoop(true, mEnd.start_sec, mEnd.end_sec);
      get().seek(mEnd.start_sec);
    },

    expandBackwardsChain: () => {
      const st = get();
      const song = st.currentSong;
      const bc = st.backwardsChain;
      if (!song || !bc || !bc.active || bc.currentStartBar <= bc.targetStartBar) return false;
      const nextStart = Math.max(bc.targetStartBar, bc.currentStartBar - 1);
      const mStart = song.measures.find((m) => m.number === nextStart);
      const mEnd = song.measures.find((m) => m.number === bc.targetEndBar);
      if (!mStart || !mEnd) return false;
      set({ backwardsChain: { ...bc, currentStartBar: nextStart } });
      get().setLoop(true, mStart.start_sec, mEnd.end_sec);
      get().seek(mStart.start_sec);
      return true;
    },

    stopBackwardsChain: () => set({ backwardsChain: null }),

    setRhythmicVariation: (rhythmicVariation) => {
      set({ rhythmicVariation });
      syncEngineFromState(get());
    },

    setArrangementMode: (arrangementMode) => {
      set({ arrangementMode });
      syncEngineFromState(get());
    },

    setCompanionModalOpen: (companionModalOpen) => set({ companionModalOpen }),

    setHandMirrorOpen: (handMirrorOpen) => set({ handMirrorOpen }),

    loadStarterPack: async () => {
      set({ busyMessage: "Loading 5 classical starter pieces..." });
      try {
        const res = await api.installStarterPack();
        await get().refreshSongs();
        if (res.added.length > 0) {
          await get().selectSong(res.added[0].id);
        }
        return res.added_count;
      } finally {
        set({ busyMessage: null });
      }
    },

    refreshNativeAudioStatus: async () => {
      const st = await getNativeAudioStatus();
      set({ nativeAudioStatus: st });
      syncEngineFromState(get());
    },

    turnOffNativeAudio: async () => {
      await stopNativeAudio();
      await get().updateHardware({ nativeAudioEnabled: false });
      await get().refreshNativeAudioStatus();
    },

    reloadSounds: () => pianoEngine.reloadSoundFonts(),

    toggleDifficultyHeatmap: () => set((s) => ({ showDifficultyHeatmap: !s.showDifficultyHeatmap })),

    autoGenerateBookmarks: async () => {
      const song = get().currentSong;
      if (!song) return 0;
      const generated = detectAutoBookmarks(song.notes, song.measures);
      if (generated.length === 0) return 0;
      // Merge with existing manual bookmarks without duplicating near identical timestamps
      const existing = song.bookmarks ?? [];
      const merged = [...existing];
      let added = 0;
      for (const bm of generated) {
        if (!merged.some((e) => Math.abs(e.time_sec - bm.time_sec) < 1.2)) {
          merged.push(bm);
          added++;
        }
      }
      merged.sort((a, b) => a.time_sec - b.time_sec);
      set({ currentSong: { ...song, bookmarks: merged } });
      await api.saveBookmarks(song.id, merged).catch(() => {});
      return added;
    },

    applyTappedBeatGrid: async (tapTimes, timeSignature, snapToOnsets = true) => {
      const song = get().currentSong;
      if (!song || tapTimes.length < 4) return;
      set({ busyMessage: "Aligning beat grid..." });
      try {
        const updated = await api.applyTappedBeatGrid(song.id, {
          tap_times: tapTimes,
          time_signature: timeSignature,
          snap_to_onsets: snapToOnsets,
        });
        set({ currentSong: updated });
        await get().refreshSongs();
        syncEngineFromState(get());
      } finally {
        set({ busyMessage: null });
      }
    },

    selectSong: async (id: string) => {
      micFollowerClient.stop();
      pianoEngine.pauseTransport();
      pianoEngine.resetMetrics();
      const song = await api.getSong(id);
      masterClock.setDuration(song.duration_sec);
      masterClock.seek(0);
      const defaultLoopEnd = Math.min(song.duration_sec, Math.max(4, Math.min(16, song.duration_sec * 0.25)));
      masterClock.setLoop(false, 0, defaultLoopEnd);
      pianoEngine.clearAudioCache();
      pianoEngine.loadOriginalAudio(song.has_audio ? api.audioUrl(song.id, "mix") : null);

      set({
        currentSong: {
          ...song,
          bookmarks: song.bookmarks ?? [],
          annotations: song.annotations ?? [],
          mastery: song.mastery ?? {},
          status: song.status ?? "learning",
          tags: song.tags ?? [],
        },
        selectedNoteId: null,
        selectedNoteIds: [],
        pastNotes: [],
        futureNotes: [],
        selectedBars: null,
        isPlaying: false,
        followMode: "off",
        followConfidence: 0,
        followError: null,
        takeCompareResult: null,
        reviewOverlay: null,
        reviewPlaybackMode: "score",
        backwardsChain: null,
        countInText: null,
        sessionStartMs: null,
        loopEnabled: false,
        loopStart: 0,
        loopEnd: defaultLoopEnd,
        transpose: Math.max(-12, Math.min(12, Math.round(Number(song.settings?.transpose ?? 0)))),
        crossfade: song.has_audio ? 0.65 : 1.0,
        audioSource: "mix",
      });
      syncEngineFromState(get());
      // Pre-decode opening SF3 piano samples in the background so clicking Play starts immediately
      pianoEngine.preloadInBackground();
    },

    createBlankSong: async (title?: string, bpm = 100, timeSignature = "4/4") => {
      const existingCount = get().songs.filter((s) => s.title.startsWith("Untitled Piece")).length;
      const defaultTitle = existingCount > 0 ? `Untitled Piece ${existingCount + 1}` : "Untitled Piece";
      const created = await api.createBlankSong({
        title: title?.trim() || defaultTitle,
        bpm,
        time_signature: timeSignature,
        bars: 16,
      });
      await get().refreshSongs();
      await get().selectSong(created.id);
    },

    uploadFile: async (file: File, customTitle?: string) => {
      const opts = { ...get().transcribeOpts, title: customTitle };
      const job = await api.startTranscribe(file, opts);
      set({ activeJob: job });

      const finish = async (finalJob: TranscribeJob) => {
        await get().refreshSongs();
        if (finalJob.song_id) {
          await get().selectSong(finalJob.song_id);
        }
        window.setTimeout(() => set({ activeJob: null }), 1800);
      };

      if (job.status === "done") {
        await finish(job);
        return;
      }

      const poll = async () => {
        try {
          const cur = await api.pollJob(job.job_id);
          set({ activeJob: cur });
          if (cur.status === "done") {
            await finish(cur);
          } else if (cur.status !== "error") {
            window.setTimeout(poll, 450);
          }
        } catch (err) {
          set({
            activeJob: {
              ...job,
              status: "error",
              progress: 100,
              stage: "Transcription failed",
              error: err instanceof Error ? err.message : "Lost connection to local backend.",
            },
          });
        }
      };
      window.setTimeout(poll, 450);
    },

    scanSheetFile: async (file: File, customTitle?: string) => {
      const job = await api.startOmrScan(file, customTitle);
      set({ activeJob: job });

      const finish = async (finalJob: TranscribeJob) => {
        await get().refreshSongs();
        if (finalJob.song_id) {
          await get().selectSong(finalJob.song_id);
        }
        window.setTimeout(() => set({ activeJob: null }), 1800);
      };

      if (job.status === "done") {
        await finish(job);
        return;
      }

      const poll = async () => {
        try {
          const cur = await api.pollJob(job.job_id);
          set({ activeJob: cur });
          if (cur.status === "done") {
            await finish(cur);
          } else if (cur.status !== "error") {
            window.setTimeout(poll, 550);
          }
        } catch (err) {
          set({
            activeJob: {
              ...job,
              status: "error",
              progress: 100,
              stage: "Sheet scan failed",
              error: err instanceof Error ? err.message : "Lost connection to local backend.",
            },
          });
        }
      };
      window.setTimeout(poll, 550);
    },

    importFromUrl: async (url: string, customTitle?: string) => {
      const opts = { ...get().transcribeOpts, title: customTitle };
      const job = await api.startUrlTranscribe(url, opts);
      set({ activeJob: job });

      const finish = async (finalJob: TranscribeJob) => {
        await get().refreshSongs();
        if (finalJob.song_id) {
          await get().selectSong(finalJob.song_id);
        }
        window.setTimeout(() => set({ activeJob: null }), 1800);
      };

      const poll = async () => {
        try {
          const cur = await api.pollJob(job.job_id);
          set({ activeJob: cur });
          if (cur.status === "done") {
            await finish(cur);
          } else if (cur.status !== "error") {
            window.setTimeout(poll, 550);
          }
        } catch (err) {
          set({
            activeJob: {
              ...job,
              status: "error",
              progress: 100,
              stage: "Link import failed",
              error: err instanceof Error ? err.message : "Lost connection to local backend.",
            },
          });
        }
      };
      window.setTimeout(poll, 550);
    },

    dismissActiveJob: () => set({ activeJob: null }),

    toggleMidiTakeRecord: async () => {
      const st = get();
      if (!st.midiTakeRecording) {
        void pianoEngine.ensurePianoLoaded();
        pianoEngine.startMidiTake();
        set({ midiTakeRecording: true });
        return;
      }
      const notes = pianoEngine.stopMidiTake();
      set({ midiTakeRecording: false });
      if (notes.length === 0) return;
      const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      set({ busyMessage: "Engraving MIDI take..." });
      try {
        const created = await api.createMidiTake({ title: `MIDI Take (${stamp})`, notes });
        await get().refreshSongs();
        await get().selectSong(created.id);
      } finally {
        set({ busyMessage: null });
      }
    },

    togglePlay: () => {
      const st = get();
      if (!st.currentSong) return;
      if (st.isPlaying) {
        pianoEngine.pauseTransport();
        void st.savePracticeSession();
        set({ isPlaying: false, sessionStartMs: null });
      } else {
        if (st.followMode !== "off") {
          micFollowerClient.stop();
          set({ followMode: "off", followConfidence: 0, followError: null });
        }
        syncEngineFromState(get());
        if (st.practiceStageOpen && !st.reviewOverlay) {
          pianoEngine.startPracticeRunCapture(masterClock.getTime());
        }
        pianoEngine.startTransport();
        set({ isPlaying: true, sessionStartMs: performance.now() });
      }
    },

    stopPlayback: () => {
      const st = get();
      pianoEngine.pauseTransport();
      void st.savePracticeSession();
      const shouldReview = st.practiceStageOpen && !st.reviewOverlay;
      if (!shouldReview) {
        pianoEngine.seekTransport(st.loopEnabled ? st.loopStart : 0);
      }
      set({ isPlaying: false, countInText: null, sessionStartMs: null });
      if (shouldReview) {
        void st.finishPracticeRun();
      }
    },

    seek: (sec: number) => {
      pianoEngine.seekTransport(sec);
      const fm = get().followMode;
      if (fm === "midi") midiScoreFollower.seek(sec);
      else if (fm === "mic") micFollowerClient.seek(sec);
    },

    setSpeed: (s: number) => {
      const clamped = Math.max(0.25, Math.min(1.5, Math.round(s * 100) / 100));
      pianoEngine.syncSpeed(clamped);
      set({ speed: clamped });
    },

    setTranspose: (st: number) => {
      const clamped = Math.max(-12, Math.min(12, Math.round(st)));
      set({ transpose: clamped });
      syncEngineFromState(get());
    },

    setLoop: (enabled: boolean, start?: number, end?: number) => {
      const st = get();
      const dur = st.currentSong?.duration_sec ?? 60;
      const s = Math.max(0, start ?? st.loopStart);
      const e = Math.min(dur, Math.max(s + 0.5, end ?? st.loopEnd));
      masterClock.setLoop(enabled, s, e);
      set({ loopEnabled: enabled, loopStart: s, loopEnd: e });
    },

    setAutoRamp: (enabled, stepPct, maxSpeed) => {
      set((s) => ({
        autoRampEnabled: enabled,
        rampStepPct: stepPct ?? s.rampStepPct,
        rampMaxSpeed: maxSpeed ?? s.rampMaxSpeed,
      }));
    },

    setCrossfade: (val: number) => {
      set({ crossfade: Math.max(0, Math.min(1, val)) });
      syncEngineFromState(get());
    },

    setAudioSyncOffsetMs: (ms: number) => {
      const clamped = Math.max(-150, Math.min(150, Math.round(ms)));
      try {
        window.localStorage.setItem("resona_audio_sync_offset_ms", String(clamped));
      } catch {
        // ignore storage restrictions
      }
      set({ audioSyncOffsetMs: clamped });
      syncEngineFromState(get());
    },

    setAudioSource: (source: AudioSourceMode) => {
      const song = get().currentSong;
      if (!song?.has_audio) return;
      if (source === "piano" && !song.has_piano_stem) return;
      if (get().audioSource === source) return;
      set({ audioSource: source });
      pianoEngine.loadOriginalAudio(api.audioUrl(song.id, source));
    },

    setPianoTone: (tone: PianoToneId) => {
      pianoEngine.setPianoTone(tone);
      set({ pianoTone: tone });
    },

    loadCustomSoundFont: async (file: File) => {
      set({ busyMessage: "Loading SoundFont..." });
      try {
        const name = await pianoEngine.loadCustomSoundFont(file);
        set({ pianoTone: "custom", customSoundFontName: name });
      } finally {
        set({ busyMessage: null });
      }
    },

    setTheoryHighlightPitches: (pitches: number[]) => {
      set({ theoryHighlightPitches: pitches });
    },

    setTrainerModal: (modal) => {
      set({ trainerModal: modal });
    },

    setExportModal: (modal) => {
      set({ exportModal: modal });
    },

    loadGeneratedExercise: (ex: GeneratedExercise) => {
      pianoEngine.pauseTransport();
      pianoEngine.resetMetrics();
      const beatSec = 60 / Math.max(40, ex.bpm);
      const barSec = beatSec * 4;
      const nBars = Math.max(1, Math.ceil(ex.durationSec / barSec));
      const measures = Array.from({ length: nBars }, (_, i) => ({
        number: i + 1,
        start_sec: i * barSec,
        end_sec: (i + 1) * barSec,
      }));
      const waveform = Array.from({ length: 120 }, (_, i) => {
        const t = (i / 120) * ex.durationSec;
        const active = ex.notes.some((n) => n.onset <= t && n.offset >= t);
        return active ? 0.55 + ((i * 19) % 30) / 100 : 0.12;
      });
      const virtualSong: SongDetail = {
        id: `exercise_${Date.now()}`,
        title: ex.title,
        created_at: Date.now() / 1000,
        duration_sec: ex.durationSec,
        bpm: ex.bpm,
        key_signature: "C Major",
        time_signature: "4/4",
        note_count: ex.notes.length,
        has_audio: false,
        favorite: false,
        settings: { show_fingerings: true, show_chords: false, show_dynamics: false, quantize_grid: 4, split_point: 60 },
        notes: ex.notes,
        pedals: [],
        measures,
        waveform,
        bookmarks: [],
        mastery: {},
        musicxml: ex.musicxml,
      };
      masterClock.setDuration(virtualSong.duration_sec);
      masterClock.seek(0);
      masterClock.setLoop(false, 0, virtualSong.duration_sec);
      pianoEngine.clearAudioCache();
      pianoEngine.loadOriginalAudio(null);
      set({
        currentSong: virtualSong,
        selectedNoteId: null,
        selectedNoteIds: [],
        pastNotes: [],
        futureNotes: [],
        selectedBars: null,
        isPlaying: false,
        countInText: null,
        sessionStartMs: null,
        loopEnabled: false,
        loopStart: 0,
        loopEnd: virtualSong.duration_sec,
        crossfade: 1.0,
        audioSource: "mix",
      });
      syncEngineFromState(get());
    },

    setHandState: (hand, enabled, volume) => {
      set((s) => ({
        rhEnabled: hand === "R" && enabled !== undefined ? enabled : s.rhEnabled,
        lhEnabled: hand === "L" && enabled !== undefined ? enabled : s.lhEnabled,
        rhVolume: hand === "R" && volume !== undefined ? volume : s.rhVolume,
        lhVolume: hand === "L" && volume !== undefined ? volume : s.lhVolume,
      }));
      syncEngineFromState(get());
    },

    setMasterVolume: (val: number) => {
      set({ masterVolume: Math.max(0, Math.min(1, val)) });
      syncEngineFromState(get());
    },

    setMetronome: (enabled, subdiv) => {
      set((s) => ({
        metronomeEnabled: enabled,
        metronomeSubdiv: subdiv ?? s.metronomeSubdiv,
      }));
      syncEngineFromState(get());
    },

    setWaitMode: (enabled, hand) => {
      if (enabled && get().followMode !== "off") {
        micFollowerClient.stop();
      }
      set((s) => ({
        waitMode: enabled,
        waitHand: hand ?? s.waitHand,
        ...(enabled ? { followMode: "off" as FollowMode, followConfidence: 0, followError: null } : {}),
      }));
      syncEngineFromState(get());
    },

    setFollowMode: async (mode: FollowMode) => {
      micFollowerClient.stop();
      if (mode === "off") {
        set({ followMode: "off", followConfidence: 0, followError: null });
        return;
      }
      const st = get();
      const song = st.currentSong;
      if (!song) return;

      // Mutually exclusive with Wait Mode and active audio playback
      if (st.isPlaying) {
        pianoEngine.pauseTransport();
        void st.savePracticeSession();
      }
      set({
        isPlaying: false,
        sessionStartMs: null,
        waitMode: false,
        followMode: mode,
        followConfidence: 0,
        followError: null,
      });
      syncEngineFromState(get());

      if (mode === "midi") {
        midiScoreFollower.load(song.notes, song.measures, masterClock.getTime());
        return;
      }

      // Acoustic Microphone Score Following over WS /ws/follow/{song_id}
      const ok = await micFollowerClient.start(song.id, {
        transpose: get().transpose,
        startSec: masterClock.getTime(),
        a4Hz: centsToA4Hz(get().hardware.a4TuningCents),
        onUpdate: (u) => {
          if (get().followMode !== "mic") return;
          if (u.confidence >= 0.15) {
            masterClock.seek(u.time_sec);
          }
          set({ followConfidence: u.confidence });
        },
        onError: (msg) => {
          set({ followMode: "off", followConfidence: 0, followError: msg });
        },
      });
      if (!ok && get().followMode === "mic") {
        set({ followMode: "off", followConfidence: 0 });
      }
    },

    setCountInBars: (countInBars) => {
      set({ countInBars });
      syncEngineFromState(get());
    },

    setMemoryFadePct: (pct) => {
      set({ memoryFadePct: Math.max(0, Math.min(100, Math.round(pct))) });
    },

    setRollLookaheadSec: (sec) => {
      set({ rollLookaheadSec: Math.max(1.5, Math.min(6.0, Math.round(sec * 10) / 10)) });
    },

    resetPlayAlong: () => {
      pianoEngine.resetMetrics();
    },

    savePracticeSession: async () => {
      const st = get();
      if (!st.currentSong || !st.sessionStartMs) return;
      const durSec = (performance.now() - st.sessionStartMs) / 1000;
      if (durSec < 12) return;
      const m = pianoEngine.getMetrics();
      const totalPlayed = m.hits + m.misses;
      try {
        await api.logPracticeSession({
          song_id: st.currentSong.id,
          song_title: st.currentSong.title,
          duration_sec: Math.round(durSec),
          speed_pct: Math.round(st.speed * 100),
          accuracy_pct: totalPlayed >= 5 ? m.accuracyPct : null,
          notes_hit: m.hits,
          notes_total: totalPlayed,
        });
        await get().refreshPracticeStats();
      } catch {
        // ignore offline failure
      }
    },

    addBookmark: async (timeSec, label) => {
      const song = get().currentSong;
      if (!song) return;
      const t = Math.max(0, Math.min(song.duration_sec, timeSec ?? masterClock.getTime()));
      const m = song.measures.find((x) => t >= x.start_sec && t < x.end_sec);
      const item: BookmarkItem = {
        id: `bm_${Math.random().toString(36).slice(2, 8)}`,
        time_sec: Math.round(t * 100) / 100,
        label: label ?? (m ? `Bar ${m.number}` : `Mark ${song.bookmarks.length + 1}`),
      };
      const next = [...song.bookmarks, item].sort((a, b) => a.time_sec - b.time_sec);
      set({ currentSong: { ...song, bookmarks: next } });
      await api.saveBookmarks(song.id, next).catch(() => {});
    },

    removeBookmark: async (bookmarkId) => {
      const song = get().currentSong;
      if (!song) return;
      const next = song.bookmarks.filter((b) => b.id !== bookmarkId);
      set({ currentSong: { ...song, bookmarks: next } });
      await api.saveBookmarks(song.id, next).catch(() => {});
    },

    upsertAnnotation: async (measure, text, color = null) => {
      const song = get().currentSong;
      if (!song) return;
      const existing = song.annotations ?? [];
      const trimmed = text.trim();
      const idx = existing.findIndex((a) => a.measure === measure);
      let next: AnnotationItem[];
      if (!trimmed && !color) {
        next = existing.filter((a) => a.measure !== measure);
      } else if (idx >= 0) {
        next = existing.map((a, i) => (i === idx ? { ...a, text: trimmed, color } : a));
      } else {
        next = [
          ...existing,
          { id: `an_${Math.random().toString(36).slice(2, 8)}`, measure, text: trimmed, color },
        ].sort((a, b) => a.measure - b.measure);
      }
      set({ currentSong: { ...song, annotations: next } });
      await api.saveAnnotations(song.id, next).catch(() => {});
    },

    removeAnnotation: async (annotationId) => {
      const song = get().currentSong;
      if (!song) return;
      const next = (song.annotations ?? []).filter((a) => a.id !== annotationId);
      set({ currentSong: { ...song, annotations: next } });
      await api.saveAnnotations(song.id, next).catch(() => {});
    },

    updateSongMeta: async (songId, meta) => {
      const res = await api.saveSongMeta(songId, meta);
      set((s) => ({
        songs: s.songs.map((item) =>
          item.id === songId ? { ...item, status: res.status, tags: res.tags } : item
        ),
        currentSong:
          s.currentSong && s.currentSong.id === songId
            ? { ...s.currentSong, status: res.status, tags: res.tags }
            : s.currentSong,
      }));
    },

    compareWithTake: async (takeSongId, useLoopSlice = false) => {
      const st = get();
      if (!st.currentSong) return;
      const payload =
        useLoopSlice && st.loopEnabled
          ? { take_song_id: takeSongId, start_sec: st.loopStart, end_sec: st.loopEnd }
          : { take_song_id: takeSongId };
      const result = await api.compareTake(st.currentSong.id, payload);
      set({ takeCompareResult: result });
    },

    clearTakeCompare: () => set({ takeCompareResult: null }),

    setLayout: (layout) => set({ layout }),
    setLeftTab: (leftTab) => set({ leftTab }),
    setInspectorTab: (inspectorTab) => set({ inspectorTab }),
    setScoreFont: (scoreFont) => set({ scoreFont }),
    toggleLeft: () => set((s) => ({ leftOpen: !s.leftOpen })),
    toggleRight: () => set((s) => ({ rightOpen: !s.rightOpen })),
    setAppearance: (partial) => {
      const look = { ...get().appearance, ...partial };
      if (look.paper !== "dark") lastLightPaper = look.paper;
      applyAppearance(look);
      saveAppearance(look);
      set({ appearance: look, darkSheetPaper: look.paper === "dark", rollFxPreset: look.fx });
    },
    toggleDarkSheetPaper: () => get().setAppearance({ paper: get().darkSheetPaper ? lastLightPaper : "dark" }),
    togglePitchLabels: () => set((s) => ({ showPitchLabels: !s.showPitchLabels })),
    togglePerformanceCurves: () => set((s) => ({ showPerformanceCurves: !s.showPerformanceCurves })),
    setAnnotateMode: (annotateMode) => set({ annotateMode }),
    setRollFxPreset: (fx) => get().setAppearance({ fx }),
    setScaleOverlay: (scaleRootPc, scaleName) => set({ scaleRootPc, scaleName }),
    setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
    setTranscribeOpts: (partial) => set((s) => ({ transcribeOpts: { ...s.transcribeOpts, ...partial } })),

    applyPedalSustainToCurrentSong: async () => {
      const song = get().currentSong;
      if (!song || !song.pedals || song.pedals.length === 0) return;
      set({ busyMessage: "Extending notes by sustain pedal..." });
      try {
        const updated = await api.applyPedalSustain(song.id, 0.5);
        set({
          currentSong: updated,
          pastNotes: [...get().pastNotes.slice(-19), snapshotSong(song)],
          futureNotes: [],
        });
        syncEngineFromState(get());
        await get().refreshSongs();
      } finally {
        set({ busyMessage: null });
      }
    },

    selectNote: (id, additive = false) =>
      set((s) => {
        if (!id) return { selectedNoteId: null, selectedNoteIds: [] };
        if (!additive) return { selectedNoteId: id, selectedNoteIds: [id] };
        const exists = s.selectedNoteIds.includes(id);
        const nextIds = exists ? s.selectedNoteIds.filter((x) => x !== id) : [...s.selectedNoteIds, id];
        return { selectedNoteId: nextIds[nextIds.length - 1] ?? null, selectedNoteIds: nextIds };
      }),

    addNoteAt: async (pitch, onset, duration = 0.35) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const clampedPitch = Math.max(21, Math.min(108, pitch));
      const newNote: NoteEvent = {
        id: `ed_${Math.random().toString(36).slice(2, 9)}`,
        pitch: clampedPitch,
        onset: Math.max(0, Math.round(onset * 1000) / 1000),
        offset: Math.max(0.08, Math.round((onset + duration) * 1000) / 1000),
        velocity: 84,
        hand: clampedPitch < 60 ? "L" : "R",
        hand_locked: true,
      };
      const next = [...prev, newNote].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
      const rev = ++noteEditRev;
      // Optimistic 0ms update so Piano Roll reacts instantaneously
      set({
        currentSong: { ...st.currentSong, notes: next, note_count: next.length },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
        selectedNoteId: newNote.id,
        selectedNoteIds: [newNote.id],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    flipSelectedNoteHand: async () => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      const targetIds = new Set(st.selectedNoteIds.length > 0 ? st.selectedNoteIds : st.selectedNoteId ? [st.selectedNoteId] : []);
      if (!st.currentSong || targetIds.size === 0) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const next = prev.map((n) =>
        targetIds.has(n.id) ? { ...n, hand: (n.hand === "L" ? "R" : "L") as "L" | "R", hand_locked: true } : n
      );
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    nudgeSelectedNotesPitch: async (deltaSemitones: number) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      const targetIds = new Set(st.selectedNoteIds.length > 0 ? st.selectedNoteIds : st.selectedNoteId ? [st.selectedNoteId] : []);
      if (!st.currentSong || targetIds.size === 0 || deltaSemitones === 0) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      let changed = false;
      let previewPitch: number | null = null;
      const next = prev
        .map((n) => {
          if (!targetIds.has(n.id)) return n;
          const np = Math.max(21, Math.min(108, n.pitch + deltaSemitones));
          if (np !== n.pitch) changed = true;
          previewPitch = np;
          return { ...n, pitch: np };
        })
        .sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
      if (!changed) return;
      if (previewPitch !== null) {
        const effPreview = Math.max(21, Math.min(108, previewPitch + st.transpose));
        void pianoEngine.ensurePianoLoaded();
        pianoEngine.playLiveNote(effPreview, 86, 0.22);
      }
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    setSelectedNoteFinger: async (finger: number) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong || !st.selectedNoteId) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const next = prev.map((n) => (n.id === st.selectedNoteId ? { ...n, finger, finger_locked: true } : n));
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    updateNoteTiming: async (noteId, onset, offset, pitch) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const next = prev
        .map((n) =>
          n.id === noteId
            ? {
                ...n,
                onset: Math.max(0, Math.round(onset * 1000) / 1000),
                offset: Math.max(onset + 0.05, Math.round(offset * 1000) / 1000),
                pitch: pitch !== undefined ? Math.max(21, Math.min(108, pitch)) : n.pitch,
              }
            : n
        )
        .sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    deleteSelectedNote: async () => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      const targetIds = new Set(st.selectedNoteIds.length > 0 ? st.selectedNoteIds : st.selectedNoteId ? [st.selectedNoteId] : []);
      if (!st.currentSong || targetIds.size === 0) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const next = prev.filter((n) => !targetIds.has(n.id));
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next, note_count: next.filter((n) => !n.deactivated).length },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
        selectedNoteId: null,
        selectedNoteIds: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    toggleSelectedNotesDeactivated: async () => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      const targetIds = new Set(st.selectedNoteIds.length > 0 ? st.selectedNoteIds : st.selectedNoteId ? [st.selectedNoteId] : []);
      if (!st.currentSong || targetIds.size === 0) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const selected = prev.filter((n) => targetIds.has(n.id));
      const shouldDeactivate = selected.some((n) => !n.deactivated);
      const next = prev.map((n) => (targetIds.has(n.id) ? { ...n, deactivated: shouldDeactivate } : n));
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next, note_count: next.filter((n) => !n.deactivated).length },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    cleanupMeasureNotes: async (payload) => {
      if (payload.action !== "preview" && !(await get().confirmImportEdit())) return null;
      const st = get();
      if (!st.currentSong) return null;
      const songId = st.currentSong.id;
      const prevSong = st.currentSong;
      if (payload.action !== "preview") {
        set({ busyMessage: "Cleaning measure notes..." });
      }
      try {
        const res = await api.cleanupNotes(songId, payload);
        if (payload.action !== "preview" && res.song && get().currentSong?.id === songId) {
          set({
            currentSong: res.song,
            pastNotes: [...get().pastNotes.slice(-24), snapshotSong(prevSong)],
            futureNotes: [],
            busyMessage: null,
          });
          await get().refreshSongs();
          syncEngineFromState(get());
        } else if (payload.action !== "preview") {
          set({ busyMessage: null });
        }
        return res;
      } catch (err) {
        if (payload.action !== "preview") set({ busyMessage: null });
        throw err;
      }
    },

    undoNotes: async () => {
      const st = get();
      if (!st.currentSong || st.pastNotes.length === 0) return;
      const target = st.pastNotes[st.pastNotes.length - 1];
      await commitEdit(target.notes, target.rules, {
        pastNotes: st.pastNotes.slice(0, -1),
        futureNotes: [snapshotSong(st.currentSong), ...st.futureNotes.slice(0, 24)],
      });
    },

    redoNotes: async () => {
      const st = get();
      if (!st.currentSong || st.futureNotes.length === 0) return;
      const target = st.futureNotes[0];
      await commitEdit(target.notes, target.rules, {
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: st.futureNotes.slice(1),
      });
    },

    selectNotes: (ids) => set({ selectedNoteId: ids[ids.length - 1] ?? null, selectedNoteIds: ids }),

    selectBars: (range) => set({ selectedBars: range }),

    confirmImportEdit: async () => {
      const st = get();
      if (!st.currentSong || !editReplacesOriginalScore(st.currentSong)) return true;
      if (st.importEditPrompt) return false;
      return new Promise<boolean>((resolve) => {
        set({
          importEditPrompt: (proceed) => {
            set({ importEditPrompt: null });
            resolve(proceed);
          },
        });
      });
    },

    setBarClef: async (printedRange, staff, clef) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong) return;
      const range = engravedBarRange(st.currentSong, printedRange);
      set({ selectedBars: range });
      const rules = withBarClef(songScoreRules(st.currentSong), range, staff, clef);
      await commitEdit(st.currentSong.notes, rules, {
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
    },

    setBarSplit: async (printedRange, splitPoint) => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong) return;
      const range = engravedBarRange(st.currentSong, printedRange);
      set({ selectedBars: range });
      const measures = st.currentSong.measures;
      // Hands change only inside the chosen bars; the stored rule keeps them on later re-engraves
      const notes = st.currentSong.notes.map((n) => {
        const bar = barOfNote(n.onset, measures);
        if (bar < range.start || bar > range.end) return n;
        return { ...n, hand: (n.pitch < splitPoint ? "L" : "R") as "L" | "R", hand_confidence: 1.0 };
      });
      await commitEdit(notes, withBarSplit(songScoreRules(st.currentSong), range, splitPoint), {
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
    },

    joinSelectedNotes: async () => {
      if (!(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong || st.selectedNoteIds.length < 2) return;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const selSet = new Set(st.selectedNoteIds);
      const selected = prev.filter((n) => selSet.has(n.id));
      const byPitch = new Map<number, NoteEvent[]>();
      for (const n of selected) {
        const arr = byPitch.get(n.pitch) ?? [];
        arr.push(n);
        byPitch.set(n.pitch, arr);
      }
      const removeIds = new Set<string>();
      const replacements = new Map<string, NoteEvent>();
      for (const group of byPitch.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => a.onset - b.onset);
        const keep = group[0];
        const maxOffset = Math.max(...group.map((g) => g.offset));
        replacements.set(keep.id, { ...keep, offset: Math.round(maxOffset * 1000) / 1000 });
        for (let i = 1; i < group.length; i++) removeIds.add(group[i].id);
      }
      if (removeIds.size === 0) return;
      const next = prev
        .filter((n) => !removeIds.has(n.id))
        .map((n) => replacements.get(n.id) ?? n);
      const nextSel = Array.from(replacements.keys());
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next, note_count: next.length },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
        selectedNoteId: nextSel[0] ?? null,
        selectedNoteIds: nextSel,
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    autoJoinChoppedNotes: async () => {
      if (!(await get().confirmImportEdit())) return 0;
      const st = get();
      if (!st.currentSong || st.currentSong.notes.length < 2) return 0;
      const songId = st.currentSong.id;
      const prev = st.currentSong.notes;
      const sorted = [...prev].sort((a, b) => a.pitch - b.pitch || a.onset - b.onset);
      const merged: NoteEvent[] = [];
      let joinCount = 0;
      for (const n of sorted) {
        const last = merged[merged.length - 1];
        // Merge AMT micro-splits: same pitch, gap <= 45ms, and at least one fragment is very short (<110ms)
        if (
          last &&
          last.pitch === n.pitch &&
          n.onset - last.offset <= 0.045 &&
          (last.offset - last.onset < 0.11 || n.offset - n.onset < 0.11)
        ) {
          last.offset = Math.max(last.offset, n.offset);
          last.velocity = Math.max(last.velocity, n.velocity);
          joinCount += 1;
        } else {
          merged.push({ ...n });
        }
      }
      if (joinCount === 0) return 0;
      merged.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: merged, note_count: merged.length },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, merged, true);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
      return joinCount;
    },

    stepThrough: (direction) => {
      const t = pianoEngine.stepThrough(direction);
      if (t !== null) {
        set({ isPlaying: false });
      }
    },

    jumpToUncertainHand: (index, loopPassage = true) => {
      const st = get();
      if (!st.currentSong) return;
      const clusters = computeUncertainHandClusters(st.currentSong.notes, st.currentSong.measures);
      if (clusters.length === 0) return;
      const safeIdx = ((index % clusters.length) + clusters.length) % clusters.length;
      const cl = clusters[safeIdx];
      pianoEngine.pauseTransport();
      const targetSec = Math.max(0, cl.startSec - 0.15);
      pianoEngine.seekTransport(targetSec);
      set({
        isPlaying: false,
        uncertainHandIdx: safeIdx,
        selectedNoteId: cl.noteIds[0] ?? null,
        selectedNoteIds: cl.noteIds,
      });
      if (loopPassage) {
        const lStart = Math.max(0, cl.startSec - 0.6);
        const lEnd = Math.min(st.currentSong.duration_sec, Math.max(cl.endSec + 0.8, lStart + 2.0));
        get().setLoop(true, lStart, lEnd);
      }
    },

    confirmUncertainHandCluster: async (noteIds) => {
      const st = get();
      if (!st.currentSong || noteIds.length === 0) return;
      const songId = st.currentSong.id;
      const idSet = new Set(noteIds);
      const prev = st.currentSong.notes;
      const next = prev.map((n) =>
        idSet.has(n.id) ? { ...n, hand_locked: true, hand_confidence: 1.0 } : n
      );
      const rev = ++noteEditRev;
      set({
        currentSong: { ...st.currentSong, notes: next },
        pastNotes: [...st.pastNotes.slice(-24), snapshotSong(st.currentSong)],
        futureNotes: [],
      });
      syncEngineFromState(get());
      const updated = await api.updateNotes(songId, next, false);
      if (rev === noteEditRev && get().currentSong?.id === songId) {
        set({ currentSong: updated });
        syncEngineFromState(get());
      }
    },

    updateHardware: async (partial) => {
      const prev = get().hardware;
      const next: PianistHardwareSettings = { ...prev, ...partial };
      saveHardwareSettings(next);
      set({ hardware: next });

      if (partial.latencyMode && partial.latencyMode !== prev.latencyMode) {
        masterClock.setPreferredLatencyHint(next.latencyMode);
      }
      if (partial.noteNaming && partial.noteNaming !== prev.noteNaming) {
        setActiveNoteNaming(next.noteNaming);
      }
      if (partial.handPaletteId || partial.handCustomRh || partial.handCustomLh) {
        setCustomHandColors(next.handCustomRh, next.handCustomLh);
        applyHandPaletteCss(next.handPaletteId);
      }
      if ("midiOutputPort" in partial && partial.midiOutputPort !== prev.midiOutputPort) {
        await midiOutputBridge.connect(next.midiOutputPort);
        if (next.localControlOff && next.midiOutputPort) {
          await midiOutputBridge.setLocalControl(false);
        }
        // Immediately re-bind MIDI inputs so the newly selected output port (e.g. macOS IAC Driver) is excluded
        window.dispatchEvent(new CustomEvent("resona:midi-rescan"));
      }
      if ("midiInputPort" in partial && partial.midiInputPort !== prev.midiInputPort) {
        window.dispatchEvent(new CustomEvent("resona:midi-rescan"));
      }
      if ("localControlOff" in partial && partial.localControlOff !== prev.localControlOff) {
        await midiOutputBridge.setLocalControl(!next.localControlOff);
      }
      if (
        "wledEnabled" in partial ||
        "wledHost" in partial ||
        "wledPort" in partial ||
        "wledLedCount" in partial ||
        "wledReversed" in partial ||
        "wledBrightness" in partial
      ) {
        await configureWled({
          enabled: next.wledEnabled,
          host: next.wledHost,
          port: next.wledPort,
          led_count: next.wledLedCount,
          start_led: 0,
          end_led: Math.max(0, next.wledLedCount - 1),
          reversed: next.wledReversed,
          brightness: next.wledBrightness,
        });
      }
      syncEngineFromState(get());
    },

    applyKeyboardPreset: async (preset) => {
      const range = KEYBOARD_PRESETS[preset];
      await get().updateHardware({
        keyboardPreset: preset,
        keyboardRangeLow: range.low,
        keyboardRangeHigh: range.high,
      });
    },

    startLearnKeyboardRange: () => set({ learningRangeStage: "low", learnedLowTemp: null }),

    cancelLearnKeyboardRange: () => set({ learningRangeStage: "idle", learnedLowTemp: null }),

    consumeLearnedRangeKey: (pitch) => {
      const st = get();
      if (st.learningRangeStage === "idle") return false;
      if (st.learningRangeStage === "low") {
        set({ learningRangeStage: "high", learnedLowTemp: pitch });
        return true;
      }
      const lo = Math.min(st.learnedLowTemp ?? pitch, pitch);
      const hi = Math.max(st.learnedLowTemp ?? pitch, pitch);
      set({ learningRangeStage: "idle", learnedLowTemp: null });
      if (hi - lo >= 12) {
        const matchedPreset = (Object.entries(KEYBOARD_PRESETS).find(
          ([, v]) => v.low === lo && v.high === hi
        )?.[0] ?? "custom") as KeyboardRangePreset;
        void get().updateHardware({
          keyboardPreset: matchedPreset,
          keyboardRangeLow: lo,
          keyboardRangeHigh: hi,
        });
      }
      return true;
    },

    setMidiOutputDevices: (midiOutputDevices) => {
      set({ midiOutputDevices });
      const wanted = get().hardware.midiOutputPort;
      if (wanted && midiOutputDevices.includes(wanted) && midiOutputBridge.getConnectedPort() !== wanted) {
        void midiOutputBridge.connect(wanted).then(() => {
          if (get().hardware.localControlOff) void midiOutputBridge.setLocalControl(false);
        });
      }
    },

    setLiveSustainValue: (liveSustainValue) => set({ liveSustainValue }),

    reEngraveCurrent: async (opts) => {
      const cur = get().currentSong;
      // A tempo-only change on an imported score patches the original file instead of re-engraving it
      const tempoOnly =
        cur !== null &&
        !cur.has_audio &&
        Math.abs(Number(opts.bpm ?? cur.bpm) - cur.bpm) >= 0.05 &&
        opts.time_signature === cur.time_signature &&
        (!opts.key_signature || opts.key_signature === cur.key_signature) &&
        opts.quantize_grid === Number(cur.settings?.quantize_grid ?? 4) &&
        opts.split_point === Number(cur.settings?.split_point ?? 60) &&
        (opts.transpose ?? get().transpose) === Number(cur.settings?.transpose ?? 0) &&
        Boolean(opts.rubato_beat_track) === Boolean(cur.settings?.rubato_beat_track ?? false) &&
        sameScoreRules(songScoreRules(cur), {
          staff1_clef: opts.staff1_clef ?? "G",
          staff2_clef: opts.staff2_clef ?? "auto",
          measure_clefs: opts.measure_clefs ?? [],
          measure_split_points: opts.measure_split_points ?? [],
        });
      if (!tempoOnly && !(await get().confirmImportEdit())) return;
      const st = get();
      if (!st.currentSong) return;
      const before = snapshotSong(st.currentSong);
      const prevDur = st.currentSong.duration_sec;
      const prevTime = masterClock.getTime();
      const effTranspose = opts.transpose !== undefined ? opts.transpose : st.transpose;
      set({ busyMessage: "Engraving score..." });
      try {
        const updated = await api.reEngrave(st.currentSong.id, {
          ...opts,
          transpose: effTranspose,
          preserve_manual_hands: true,
        });
        masterClock.setDuration(updated.duration_sec);
        let nextLoopStart = st.loopStart;
        let nextLoopEnd = st.loopEnd;
        if (!updated.has_audio && prevDur > 0.1 && Math.abs(updated.duration_sec - prevDur) > 0.05) {
          const ratio = updated.duration_sec / prevDur;
          nextLoopStart = Math.max(0, Math.min(updated.duration_sec, st.loopStart * ratio));
          nextLoopEnd = Math.max(nextLoopStart + 0.5, Math.min(updated.duration_sec, st.loopEnd * ratio));
          const nextTime = Math.max(0, Math.min(updated.duration_sec, prevTime * ratio));
          masterClock.setLoop(st.loopEnabled, nextLoopStart, nextLoopEnd);
          pianoEngine.seekTransport(nextTime);
        }
        // Undo covers clef & split changes, but not re-timed notes (old timings would no longer fit)
        const undoable =
          Math.abs(updated.duration_sec - prevDur) < 0.05 && !sameScoreRules(before.rules, songScoreRules(updated));
        set({
          ...(undoable ? { pastNotes: [...st.pastNotes.slice(-24), before], futureNotes: [] } : {}),
          currentSong: updated,
          transpose: effTranspose,
          loopStart: nextLoopStart,
          loopEnd: nextLoopEnd,
          busyMessage: null,
        });
        await get().refreshSongs();
        syncEngineFromState(get());
      } catch (err) {
        set({ busyMessage: null });
        throw err;
      }
    },

    toggleFavoriteSong: async (id) => {
      await api.toggleFavorite(id);
      await get().refreshSongs();
    },

    deleteSongById: async (id) => {
      const wasActive = get().currentSong?.id === id;
      await api.deleteSong(id);
      const songs = await api.listSongs();
      set({ songs });
      if (wasActive) {
        if (songs.length > 0) await get().selectSong(songs[0].id);
        else {
          pianoEngine.pauseTransport();
          pianoEngine.loadOriginalAudio(null);
          set({ currentSong: null, isPlaying: false });
        }
      }
    },

    setMidiDevices: (midiDevices) => set({ midiDevices }),

    setLiveKey: (type, pitch) => {
      set((s) => {
        const cur = new Set(s.livePressedPitches);
        if (type === "on") cur.add(pitch);
        else cur.delete(pitch);
        return { livePressedPitches: Array.from(cur).sort((a, b) => a - b) };
      });
      if (type === "on") {
        const st = get();
        if (st.followMode === "midi" && st.currentSong) {
          const update = midiScoreFollower.onNoteOn(pitch, st.transpose);
          if (update) {
            masterClock.seek(update.time_sec);
            set({ followConfidence: update.confidence });
          }
        }
      }
    },

    checkForUpdates: async (opts) => {
      const manual = Boolean(opts?.manual);
      const st = get();
      if (st.updateStatus === "checking") {
        if (manual) set({ updateModalOpen: true });
        return;
      }
      if (!isTauriDesktop()) {
        if (manual) {
          set({
            updateStatus: "error",
            updateError: "Automatic update checks run inside the Resona Studio desktop app.",
            updateModalOpen: true,
          });
        }
        return;
      }
      if (!manual) {
        if (!st.autoCheckUpdates) return;
        if (Date.now() - st.lastUpdateCheckMs < AUTO_UPDATE_CHECK_INTERVAL_MS) return;
      }

      set({
        updateStatus: "checking",
        updateError: null,
        ...(manual ? { updateModalOpen: true } : {}),
      });

      try {
        const info = await checkForAppUpdate();
        const now = Date.now();
        const cur = get();
        const nextSkipped = manual ? null : cur.skippedUpdateVersion;
        saveUpdatePrefs({
          autoCheckUpdates: cur.autoCheckUpdates,
          skippedUpdateVersion: nextSkipped,
          lastUpdateCheckMs: now,
          cachedUpdateInfo: info,
        });
        set({
          appVersion: info.current_version || cur.appVersion,
          updateInfo: info,
          updateStatus: info.update_available ? "available" : "up_to_date",
          updateError: null,
          lastUpdateCheckMs: now,
          skippedUpdateVersion: nextSkipped,
        });
      } catch (err) {
        if (manual) {
          set({
            updateStatus: "error",
            updateError: err instanceof Error ? err.message : "Could not reach GitHub Releases.",
            updateModalOpen: true,
          });
        } else {
          // Offline-first: fail silently during background startup checks
          set({ updateStatus: get().updateInfo?.update_available ? "available" : "idle", updateError: null });
        }
      }
    },

    setUpdateModalOpen: (updateModalOpen) => set({ updateModalOpen }),

    skipUpdateVersion: (version) => {
      const cur = get();
      saveUpdatePrefs({
        autoCheckUpdates: cur.autoCheckUpdates,
        skippedUpdateVersion: version,
        lastUpdateCheckMs: cur.lastUpdateCheckMs,
        cachedUpdateInfo: cur.updateInfo,
      });
      set({ skippedUpdateVersion: version, updateModalOpen: false });
    },

    setAutoCheckUpdates: (autoCheckUpdates) => {
      const cur = get();
      saveUpdatePrefs({
        autoCheckUpdates,
        skippedUpdateVersion: cur.skippedUpdateVersion,
        lastUpdateCheckMs: cur.lastUpdateCheckMs,
        cachedUpdateInfo: cur.updateInfo,
      });
      set({ autoCheckUpdates });
    },
  };
});
