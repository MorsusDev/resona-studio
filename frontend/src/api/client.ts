import { isTauriDesktop, saveExportBytesNative, type SaveExportResult } from "../desktop/tauriBridge";

export interface NoteEvent {
  id: string;
  pitch: number;
  onset: number;
  offset: number;
  velocity: number;
  hand: "L" | "R";
  hand_locked?: boolean;
  hand_confidence?: number | null;
  finger?: number | null;
  finger_locked?: boolean;
  deactivated?: boolean;
}

export interface MeasureClefRule {
  start_bar: number;
  end_bar: number;
  staff: 1 | 2;
  clef: "G" | "F";
}

export interface MeasureSplitRule {
  start_bar: number;
  end_bar: number;
  split_point: number;
}

export interface ScoreRules {
  staff1_clef: "G" | "F";
  staff2_clef: "auto" | "F" | "G";
  measure_clefs: MeasureClefRule[];
  measure_split_points: MeasureSplitRule[];
}

export type CleanupNotesMode = "stem_ghosts" | "stem_monophonic" | "quiet_notes";
export type CleanupNotesAction = "preview" | "deactivate" | "delete" | "restore" | "delete_deactivated";

export interface CleanupNotesMatch {
  id: string;
  measure: number;
  hand: "L" | "R";
  pitch: number;
  reason: string;
}

export interface CleanupNotesResponse {
  matched_ids: string[];
  matched_count: number;
  matches?: CleanupNotesMatch[];
  deactivated_in_range: number;
  song?: SongDetail;
}

export interface PedalSample {
  time: number;
  cc64: number;
  cc66: number;
  cc67: number;
}

export interface MeasureMeta {
  number: number;
  start_sec: number;
  end_sec: number;
  bpm?: number;
}

export interface BeatGrid {
  source: string;
  time_signature: string;
  bar_beats: number;
  median_bpm: number;
  beats: number[];
  downbeats: number[];
  measures: MeasureMeta[];
}

export interface PluginInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  status: "ready" | "optional" | "not_installed" | "needs_ffmpeg";
  size_label: string;
  can_install: boolean;
  detail: string;
  help_url: string | null;
  setup_guide_url?: string | null;
  install_status?: "installing" | "done" | "error" | null;
  install_message?: string | null;
}

export type PieceStatus = "learning" | "polishing" | "repertoire";

export interface BookmarkItem {
  id: string;
  time_sec: number;
  label: string;
}

export interface AnnotationItem {
  id: string;
  measure: number;
  text: string;
  color?: string | null;
}

export interface BarCompareItem {
  measure: number;
  accuracy_pct: number;
  avg_drift_ms: number;
  hits: number;
  missed: number;
  extra: number;
}

export type NoteReviewStatus = "on_time" | "early" | "late" | "missed";

export interface NoteReviewItem {
  ref_id: string;
  pitch: number;
  onset: number;
  offset: number;
  hand: "L" | "R" | string;
  status: NoteReviewStatus;
  drift_ms: number;
  ref_vel: number;
  take_vel: number | null;
}

export interface ExtraReviewNote {
  pitch: number;
  onset: number;
  offset: number;
  velocity: number;
  aligned_onset: number;
  aligned_offset: number;
}

export interface ExpressiveReview {
  rh_lh_balance_delta: number;
  balance_note: string;
  dynamic_match_pct: number | null;
  rubato_stability_ms: number;
  pedal_insights: string[];
}

export interface TakeCompareResult {
  accuracy_pct: number;
  matched_count: number;
  missed_count: number;
  extra_count: number;
  avg_drift_ms: number;
  tempo_ratio: number;
  missed_note_ids: string[];
  note_reviews?: NoteReviewItem[];
  extra_notes?: ExtraReviewNote[];
  expressive?: ExpressiveReview;
  per_bar: BarCompareItem[];
  summary: string;
}

export interface FsrsCard {
  id: string;
  song_id: string;
  song_title: string;
  section_id: string;
  section_label: string;
  start_sec: number | null;
  end_sec: number | null;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: string;
  last_review_at: number;
  due_at: number;
  retrievability_pct: number;
  is_due: boolean;
  due_in_hours: number;
  interval_days?: number;
}

export interface InterleavedPlanItem {
  kind: "repertoire" | "sight_reading" | "technique" | "ear" | "recall";
  title: string;
  subtitle: string;
  minutes: number;
  song_id?: string;
  start_sec?: number | null;
  end_sec?: number | null;
}

export interface FsrsQueueResponse {
  due_count: number;
  cards: FsrsCard[];
  interleaved_plan: InterleavedPlanItem[];
}

export interface SightReadingScoreItem {
  id: number;
  created_at: number;
  score: number;
  max_tier: number;
  excerpts_passed: number;
  avg_accuracy_pct: number;
}

export interface SightReadingHistoryResponse {
  best_score: number | null;
  latest_score: number | null;
  attempt_count: number;
  history: SightReadingScoreItem[];
}

export interface CompanionStatus {
  enabled: boolean;
  host_ip: string;
  port: number;
  pin: string;
  companion_url: string | null;
  overlay_url: string;
  tablet_count: number;
  overlay_count: number;
  error?: string | null;
}

export interface CompanionSongData {
  id: string;
  title: string;
  bpm: number;
  key_signature: string;
  time_signature: string;
  duration_sec: number;
  measures: MeasureMeta[];
  beat_grid?: BeatGrid | null;
  musicxml: string;
}

export interface SongSummary {
  id: string;
  title: string;
  created_at: number;
  duration_sec: number;
  bpm: number;
  key_signature: string;
  time_signature: string;
  note_count: number;
  has_audio: boolean;
  has_piano_stem?: boolean;
  favorite: boolean;
  status?: string;
  tags?: string[];
}

export interface SongDetail extends SongSummary {
  settings: Record<string, unknown>;
  notes: NoteEvent[];
  pedals: PedalSample[];
  measures: MeasureMeta[];
  beat_grid?: BeatGrid | null;
  waveform: number[];
  bookmarks: BookmarkItem[];
  annotations?: AnnotationItem[];
  mastery: Record<string, number>; // measureNumber -> mastery pct (0..100)
  musicxml: string;
}

export interface SystemInfo {
  cuda_available: boolean;
  gpu_name: string | null;
  gpu_backend?: "cuda" | "rocm" | null;
  default_device: "cuda" | "cpu";
  checkpoint_local: string | null;
  model_version: string;
}

export interface TranscribeJob {
  job_id: string;
  status: "queued" | "loading_model" | "transcribing" | "engraving" | "done" | "error";
  progress: number;
  stage: string;
  song_id: string | null;
  error: string | null;
}

export type StemModelId = "bs_roformer_sw" | "htdemucs_6s";
export type AudioSourceMode = "mix" | "piano";
export type FollowMode = "off" | "midi" | "mic";

export interface TranscribeOptions {
  title?: string;
  tta: boolean;
  note_bias: number;
  extend_pedal: boolean;
  device: "cuda" | "cpu";
  quantize_grid: number;
  split_point: number;
  time_signature: string;
  show_chords: boolean;
  rubato_beat_track: boolean;
  isolate_piano: boolean;
  stem_model: StemModelId;
}

export interface ReEngraveOptions {
  title?: string;
  bpm?: number | null;
  key_signature?: string | null;
  time_signature: string;
  quantize_grid: number;
  split_point: number;
  show_chords: boolean;
  show_fingerings: boolean;
  show_dynamics: boolean;
  hand_size: "S" | "M" | "L";
  preserve_manual_hands: boolean;
  rubato_beat_track?: boolean;
  transpose?: number;
  auto_ottava?: boolean;
  staff1_clef?: "G" | "F";
  staff2_clef?: "auto" | "F" | "G";
  measure_clefs?: MeasureClefRule[];
  measure_split_points?: MeasureSplitRule[];
}

export interface PracticeSessionItem {
  id: number;
  song_id: string;
  song_title: string;
  created_at: number;
  duration_sec: number;
  speed_pct: number;
  accuracy_pct: number | null;
  notes_hit: number;
  notes_total: number;
}

export interface PracticeStats {
  total_minutes: number;
  session_count: number;
  best_accuracy: number | null;
  streak_days: number;
  recent: PracticeSessionItem[];
}

let _apiBase = "";

export function setApiBaseUrl(base: string): void {
  _apiBase = base.replace(/\/+$/, "");
}

function apiUrl(path: string): string {
  return _apiBase ? `${_apiBase}${path}` : path;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(url), init);
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/**
 * Single typed backend boundary (HTTP today -> swappable to Tauri 2 `tauri-specta` IPC).
 */
export const api = {
  getSystem: () => jsonFetch<SystemInfo>("/api/system"),
  listPlugins: () => jsonFetch<PluginInfo[]>("/api/plugins"),
  installPlugin: (pluginId: string) =>
    jsonFetch<{ plugin_id: string; status: string; message: string }>(`/api/plugins/${pluginId}/install`, {
      method: "POST",
    }),
  listSongs: () => jsonFetch<SongSummary[]>("/api/songs"),
  getSong: (id: string) => jsonFetch<SongDetail>(`/api/songs/${id}`),
  audioUrl: (id: string, source: AudioSourceMode = "mix") =>
    apiUrl(source === "piano" ? `/api/songs/${id}/audio?source=piano` : `/api/songs/${id}/audio`),
  followWsUrl: (id: string, opts?: { sr?: number; transpose?: number; start?: number; a4Hz?: number }) => {
    const params = new URLSearchParams();
    if (opts?.sr !== undefined) params.set("sr", String(opts.sr));
    if (opts?.transpose !== undefined) params.set("transpose", String(opts.transpose));
    if (opts?.start !== undefined) params.set("start", opts.start.toFixed(3));
    if (opts?.a4Hz !== undefined) params.set("a4_hz", opts.a4Hz.toFixed(2));
    const q = params.toString();
    if (_apiBase) {
      const wsBase = _apiBase.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
      return `${wsBase}/ws/follow/${id}${q ? `?${q}` : ""}`;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws/follow/${id}${q ? `?${q}` : ""}`;
  },
  companionWsUrl: (role: "host" | "tablet" | "overlay", pin?: string) => {
    const params = new URLSearchParams({ role });
    if (pin) params.set("pin", pin);
    if (_apiBase) {
      const wsBase = _apiBase.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
      return `${wsBase}/ws/companion?${params.toString()}`;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws/companion?${params.toString()}`;
  },
  getCompanionStatus: () => jsonFetch<CompanionStatus>("/api/companion/status"),
  toggleCompanion: (enabled: boolean, regeneratePin = false) =>
    jsonFetch<CompanionStatus>("/api/companion/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled, regenerate_pin: regeneratePin }),
    }),
  verifyCompanionPin: (pin: string) =>
    jsonFetch<{ valid: boolean }>("/api/companion/verify-pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    }),
  getCompanionSong: (id: string, pin: string) =>
    jsonFetch<CompanionSongData>(`/api/companion/song/${encodeURIComponent(id)}`, {
      headers: pin ? { "X-Companion-Pin": pin } : undefined,
    }),
  installStarterPack: () =>
    jsonFetch<{ added_count: number; added: Array<{ id: string; title: string }> }>("/api/songs/starter-pack", {
      method: "POST",
    }),
  defaultSoundFontUrl: () => apiUrl("/api/soundfonts/default.sf3"),
  pianoSoundFontUrl: () => apiUrl("/api/soundfonts/piano.sf3"),
  midiExportUrl: (
    id: string,
    opts?: {
      program?: number;
      transpose?: number;
      rhGain?: number;
      lhGain?: number;
      arrangement?: "original" | "block_chords" | "simple_bass";
      easyKey?: boolean;
    }
  ) => {
    if (!opts) return apiUrl(`/api/songs/${id}/export/midi`);
    const p = new URLSearchParams();
    if (opts.program !== undefined) p.set("program", String(opts.program));
    if (opts.transpose !== undefined) p.set("transpose", String(opts.transpose));
    if (opts.rhGain !== undefined) p.set("rh_gain", String(opts.rhGain));
    if (opts.lhGain !== undefined) p.set("lh_gain", String(opts.lhGain));
    if (opts.arrangement && opts.arrangement !== "original") p.set("arrangement", opts.arrangement);
    if (opts.easyKey) p.set("easy_key", "true");
    const q = p.toString();
    return apiUrl(q ? `/api/songs/${id}/export/midi?${q}` : `/api/songs/${id}/export/midi`);
  },
  xmlExportUrl: (
    id: string,
    opts?: { arrangement?: "original" | "block_chords" | "simple_bass"; easyKey?: boolean; transpose?: number }
  ) => {
    if (!opts) return apiUrl(`/api/songs/${id}/export/musicxml`);
    const p = new URLSearchParams();
    if (opts.arrangement && opts.arrangement !== "original") p.set("arrangement", opts.arrangement);
    if (opts.easyKey) p.set("easy_key", "true");
    if (opts.transpose !== undefined) p.set("transpose", String(opts.transpose));
    const q = p.toString();
    return apiUrl(q ? `/api/songs/${id}/export/musicxml?${q}` : `/api/songs/${id}/export/musicxml`);
  },

  downloadExportFile: async (
    url: string,
    fallbackFilename: string,
    filterName = "Export File",
    extension = ""
  ): Promise<SaveExportResult> => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Export failed (${res.status})`);
    }
    const blob = await res.blob();
    let filename = fallbackFilename;
    const disp = res.headers.get("Content-Disposition") || "";
    const match = disp.match(/filename="?([^";\r\n]+)"?/i);
    if (match && match[1]) {
      filename = match[1].trim();
    }
    const ext = extension || (filename.includes(".") ? filename.split(".").pop() || "" : "");

    if (isTauriDesktop()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const nativeRes = await saveExportBytesNative(bytes, filename, filterName, ext);
      if (nativeRes) return nativeRes;
    }

    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objUrl), 10000);
    return { saved: true, cancelled: false, path: filename };
  },

  startTranscribe: async (file: File, opts: TranscribeOptions): Promise<TranscribeJob> => {
    const fd = new FormData();
    fd.append("file", file);
    if (opts.title) fd.append("title", opts.title);
    fd.append("tta", String(opts.tta));
    fd.append("note_bias", String(opts.note_bias));
    fd.append("extend_pedal", String(opts.extend_pedal));
    fd.append("device", opts.device);
    fd.append("quantize_grid", String(opts.quantize_grid));
    fd.append("split_point", String(opts.split_point));
    fd.append("time_signature", opts.time_signature);
    fd.append("show_chords", String(opts.show_chords));
    fd.append("rubato_beat_track", String(opts.rubato_beat_track));
    fd.append("isolate_piano", String(opts.isolate_piano));
    fd.append("stem_model", opts.stem_model);
    return jsonFetch<TranscribeJob>("/api/transcribe", { method: "POST", body: fd });
  },

  startUrlTranscribe: (url: string, opts: TranscribeOptions) =>
    jsonFetch<TranscribeJob>("/api/transcribe/url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        title: opts.title,
        tta: opts.tta,
        note_bias: opts.note_bias,
        extend_pedal: opts.extend_pedal,
        device: opts.device,
        quantize_grid: opts.quantize_grid,
        split_point: opts.split_point,
        time_signature: opts.time_signature,
        show_chords: opts.show_chords,
        rubato_beat_track: opts.rubato_beat_track,
        isolate_piano: opts.isolate_piano,
        stem_model: opts.stem_model,
      }),
    }),

  startOmrScan: async (file: File, title?: string): Promise<TranscribeJob> => {
    const fd = new FormData();
    fd.append("file", file);
    if (title) fd.append("title", title);
    return jsonFetch<TranscribeJob>("/api/transcribe/scan", { method: "POST", body: fd });
  },

  pollJob: (jobId: string) => jsonFetch<TranscribeJob>(`/api/transcribe/${jobId}`),

  updateNotes: (songId: string, notes: NoteEvent[], reEngrave = true, rules?: ScoreRules) =>
    jsonFetch<SongDetail>(`/api/songs/${songId}/notes`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes, re_engrave: reEngrave, rules }),
    }),

  reEngrave: (songId: string, opts: ReEngraveOptions) =>
    jsonFetch<SongDetail>(`/api/songs/${songId}/engrave`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    }),

  cleanupNotes: (
    songId: string,
    payload: {
      start_bar: number;
      end_bar?: number;
      staff?: "both" | "R" | "L";
      mode?: CleanupNotesMode;
      action: CleanupNotesAction;
      vel_ratio?: number;
      min_vel?: number;
    }
  ) =>
    jsonFetch<CleanupNotesResponse>(`/api/songs/${songId}/cleanup-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  applyPedalSustain: (songId: string, threshold = 0.5) =>
    jsonFetch<SongDetail>(`/api/songs/${songId}/apply-pedal?threshold=${encodeURIComponent(String(threshold))}`, {
      method: "POST",
    }),

  saveBookmarks: (songId: string, bookmarks: BookmarkItem[]) =>
    jsonFetch<{ id: string; bookmarks: BookmarkItem[] }>(`/api/songs/${songId}/bookmarks`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookmarks }),
    }),

  saveMastery: (songId: string, mastery: Record<string, number>) =>
    jsonFetch<{ id: string; mastery: Record<string, number> }>(`/api/songs/${songId}/mastery`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mastery }),
    }),

  saveAnnotations: (songId: string, annotations: AnnotationItem[]) =>
    jsonFetch<{ id: string; annotations: AnnotationItem[] }>(`/api/songs/${songId}/annotations`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ annotations }),
    }),

  saveSongMeta: (songId: string, payload: { status?: PieceStatus; tags?: string[] }) =>
    jsonFetch<{ id: string; status: PieceStatus; tags: string[] }>(`/api/songs/${songId}/meta`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  compareTake: (
    songId: string,
    payload: {
      take_song_id?: string;
      take_notes?: NoteEvent[];
      take_pedals?: PedalSample[];
      start_sec?: number;
      end_sec?: number;
    }
  ) =>
    jsonFetch<TakeCompareResult>(`/api/songs/${songId}/compare-take`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  applyTappedBeatGrid: (
    songId: string,
    payload: { tap_times: number[]; time_signature: string; snap_to_onsets?: boolean }
  ) =>
    jsonFetch<SongDetail>(`/api/songs/${songId}/beat-grid/tap`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  createMidiTake: (payload: { title: string; notes: NoteEvent[]; bpm?: number | null; time_signature?: string }) =>
    jsonFetch<SongDetail>("/api/songs/midi-take", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  createBlankSong: (opts?: {
    title?: string;
    bpm?: number;
    time_signature?: string;
    key_signature?: string;
    bars?: number;
  }) =>
    jsonFetch<SongDetail>("/api/songs/blank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: opts?.title ?? "Untitled Piece",
        bpm: opts?.bpm ?? 100,
        time_signature: opts?.time_signature ?? "4/4",
        key_signature: opts?.key_signature ?? "C Major",
        bars: opts?.bars ?? 16,
      }),
    }),

  toggleFavorite: (songId: string) =>
    jsonFetch<{ id: string; favorite: boolean }>(`/api/songs/${songId}/favorite`, { method: "POST" }),

  deleteSong: (songId: string) =>
    jsonFetch<{ deleted: boolean; id: string }>(`/api/songs/${songId}`, { method: "DELETE" }),

  getPracticeStats: () => jsonFetch<PracticeStats>("/api/practice/stats"),

  logPracticeSession: (payload: {
    song_id: string;
    song_title: string;
    duration_sec: number;
    speed_pct: number;
    accuracy_pct?: number | null;
    notes_hit: number;
    notes_total: number;
  }) =>
    jsonFetch<{ id: number; created_at: number }>("/api/practice/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  getFsrsQueue: () => jsonFetch<FsrsQueueResponse>("/api/practice/fsrs/queue"),

  submitFsrsReview: (payload: {
    song_id: string;
    song_title?: string;
    section_id?: string;
    section_label?: string;
    rating: 1 | 2 | 3 | 4;
    start_sec?: number | null;
    end_sec?: number | null;
  }) =>
    jsonFetch<FsrsCard>("/api/practice/fsrs/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  deleteFsrsCard: (cardId: string) =>
    jsonFetch<{ deleted: boolean; id: string }>(`/api/practice/fsrs/${encodeURIComponent(cardId)}`, {
      method: "DELETE",
    }),

  getSightReadingHistory: () => jsonFetch<SightReadingHistoryResponse>("/api/practice/sight-reading"),

  logSightReadingScore: (payload: {
    score: number;
    max_tier: number;
    excerpts_passed: number;
    avg_accuracy_pct: number;
  }) =>
    jsonFetch<SightReadingScoreItem>("/api/practice/sight-reading", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
};
