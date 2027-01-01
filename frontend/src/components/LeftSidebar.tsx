import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Menu } from "@base-ui/react/menu";
import {
  Activity,
  AudioLines,
  ChevronDown,
  Circle,
  Download,
  Ear,
  ExternalLink,
  Eye,
  FileAudio,
  FilePlus2,
  Flame,
  GitCompare,
  KeyboardMusic,
  Library,
  Palette,
  Link2,
  Loader2,
  Mic,
  MicOff,
  Piano,
  Plus,
  ScanLine,
  Search,
  Sparkles,
  Star,
  Tag,
  Timer,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { PieceStatus } from "../api/client";
import { pianoEngine } from "../audio/pianoEngine";
import { modKey } from "../desktop/tauriBridge";
import {
  buildVoicingPitches,
  CIRCLE_OF_FIFTHS,
  generateScaleOrArpeggioDrill,
  getDiatonicChordsForKey,
  SCALE_DRILL_TYPES,
  VOICING_SPECS,
  type ScaleDrillType,
} from "../midi/pianistTrainers";
import { detectChordName, formatTimecode, NOTE_NAMES, SCALES } from "../midi/theory";
import { useStudioStore, type LeftTab } from "../store/studioStore";
import { AppearancePanel } from "./AppearancePanel";
import { MidiHardwarePanel } from "./MidiHardwarePanel";
import { TranscriptionPanel } from "./TranscriptionPanel";
import { Glass } from "./ui/Glass";
import { StudioSelect, StudioSlider, StudioSwitch } from "./ui/StudioControls";

const POLY_PRESETS: ReadonlyArray<{ label: string; a: number; b: number }> = [
  { label: "3:2", a: 3, b: 2 },
  { label: "4:3", a: 4, b: 3 },
  { label: "5:4", a: 5, b: 4 },
  { label: "5:3", a: 5, b: 3 },
  { label: "7:4", a: 7, b: 4 },
];

const STATUS_CYCLE: ReadonlyArray<{ id: PieceStatus; label: string; cls: string }> = [
  { id: "learning", label: "Learning", cls: "text-[var(--color-lh-bright)] border-[var(--color-lh)]/35 bg-[var(--color-lh)]/10" },
  { id: "polishing", label: "Polishing", cls: "text-[var(--color-rh-bright)] border-[var(--color-rh)]/35 bg-[var(--color-rh)]/10" },
  { id: "repertoire", label: "Repertoire", cls: "text-[var(--tone-good)] border-[var(--color-midi-hit)]/35 bg-[var(--color-midi-hit)]/10" },
];

const RAIL_ITEMS: ReadonlyArray<{ id: LeftTab; label: string; title: string; icon: LucideIcon; pushDown?: boolean }> = [
  { id: "library", label: "Library", title: `Your pieces [${modKey("B")}]`, icon: Library },
  { id: "metronome", label: "Metronome", title: "Metronome and polyrhythms", icon: Timer },
  { id: "chords", label: "Theory", title: "Chords, scales and ear training", icon: Piano },
  { id: "journal", label: "Journal", title: "Practice history and review schedule", icon: Activity },
  { id: "midi", label: "Keyboard", title: "MIDI keyboard and audio hardware", icon: KeyboardMusic, pushDown: true },
  { id: "ai", label: "Transcribe", title: "Transcription settings and add-ons", icon: AudioLines },
  { id: "appearance", label: "Appearance", title: "Colours, light and dark, paper and glass", icon: Palette },
];

export const LeftSidebar: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | PieceStatus>("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [newTagInput, setNewTagInput] = useState("");
  const [compareTakeId, setCompareTakeId] = useState<string>("");
  const [comparingTake, setComparingTake] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [recordingMic, setRecordingMic] = useState(false);
  const [urlDialogOpen, setUrlDialogOpen] = useState(false);
  const [scanDialogOpen, setScanDialogOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [urlSubmitting, setUrlSubmitting] = useState(false);

  // Standalone Metronome & Polyrhythm state
  const [metroMode, setMetroMode] = useState<"standard" | "poly">("standard");
  const [metroRunning, setMetroRunning] = useState(false);
  const [metroBpm, setMetroBpm] = useState(100);
  const [metroBeats, setMetroBeats] = useState(4);
  const [metroSubdiv, setMetroSubdiv] = useState(1);
  const [silentEvery, setSilentEvery] = useState("0");
  const [activeBeat, setActiveBeat] = useState(-1);
  const [polyA, setPolyA] = useState(3);
  const [polyB, setPolyB] = useState(2);
  const [polyPulseA, setPolyPulseA] = useState(-1);
  const [polyPulseB, setPolyPulseB] = useState(-1);
  const tapTimesRef = useRef<number[]>([]);

  // Theory sub-workspace state (Harmony | Circle | Train)
  const [theorySubTab, setTheorySubTab] = useState<"harmony" | "circle" | "train">("harmony");
  const [voicingRootPc, setVoicingRootPc] = useState(0);
  const [activeVoicingId, setActiveVoicingId] = useState<string | null>(null);
  const [circleKeyPc, setCircleKeyPc] = useState(0);
  const [drillRootPc, setDrillRootPc] = useState(0);
  const [drillType, setDrillType] = useState<ScaleDrillType>("major");
  const highlightTimerRef = useRef<number | null>(null);

  const leftTab = useStudioStore((s) => s.leftTab);
  const setLeftTab = useStudioStore((s) => s.setLeftTab);
  const leftOpen = useStudioStore((s) => s.leftOpen);
  const toggleLeft = useStudioStore((s) => s.toggleLeft);
  const midiConnected = useStudioStore((s) => s.midiDevices.length > 0);
  const songs = useStudioStore((s) => s.songs);
  const backendBootStatus = useStudioStore((s) => s.backendBootStatus);
  const retryBackendBootstrap = useStudioStore((s) => s.retryBackendBootstrap);
  const createBlankSong = useStudioStore((s) => s.createBlankSong);
  const loadStarterPack = useStudioStore((s) => s.loadStarterPack);
  const plugins = useStudioStore((s) => s.plugins);
  const installPlugin = useStudioStore((s) => s.installPlugin);
  const transcribeOpts = useStudioStore((s) => s.transcribeOpts);
  const setTranscribeOpts = useStudioStore((s) => s.setTranscribeOpts);
  const currentSong = useStudioStore((s) => s.currentSong);
  const activeJob = useStudioStore((s) => s.activeJob);
  const practiceStats = useStudioStore((s) => s.practiceStats);
  const fsrsQueue = useStudioStore((s) => s.fsrsQueue);
  const playAlong = useStudioStore((s) => s.playAlong);
  const takeCompareResult = useStudioStore((s) => s.takeCompareResult);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const loopStart = useStudioStore((s) => s.loopStart);
  const loopEnd = useStudioStore((s) => s.loopEnd);
  const midiTakeRecording = useStudioStore((s) => s.midiTakeRecording);
  const selectSong = useStudioStore((s) => s.selectSong);
  const seek = useStudioStore((s) => s.seek);
  const setLoop = useStudioStore((s) => s.setLoop);
  const enterPracticeStage = useStudioStore((s) => s.enterPracticeStage);
  const submitFsrsReview = useStudioStore((s) => s.submitFsrsReview);
  const deleteFsrsCard = useStudioStore((s) => s.deleteFsrsCard);
  const uploadFile = useStudioStore((s) => s.uploadFile);
  const scanSheetFile = useStudioStore((s) => s.scanSheetFile);
  const importFromUrl = useStudioStore((s) => s.importFromUrl);
  const dismissActiveJob = useStudioStore((s) => s.dismissActiveJob);
  const toggleMidiTakeRecord = useStudioStore((s) => s.toggleMidiTakeRecord);
  const toggleFavoriteSong = useStudioStore((s) => s.toggleFavoriteSong);
  const deleteSongById = useStudioStore((s) => s.deleteSongById);
  const updateSongMeta = useStudioStore((s) => s.updateSongMeta);
  const compareWithTake = useStudioStore((s) => s.compareWithTake);
  const clearTakeCompare = useStudioStore((s) => s.clearTakeCompare);

  const scaleRootPc = useStudioStore((s) => s.scaleRootPc);
  const scaleName = useStudioStore((s) => s.scaleName);
  const setScaleOverlay = useStudioStore((s) => s.setScaleOverlay);
  const setTheoryHighlightPitches = useStudioStore((s) => s.setTheoryHighlightPitches);
  const setTrainerModal = useStudioStore((s) => s.setTrainerModal);
  const loadGeneratedExercise = useStudioStore((s) => s.loadGeneratedExercise);
  const livePressedPitches = useStudioStore((s) => s.livePressedPitches);
  const autoRampEnabled = useStudioStore((s) => s.autoRampEnabled);
  const rampStepPct = useStudioStore((s) => s.rampStepPct);
  const rampMaxSpeed = useStudioStore((s) => s.rampMaxSpeed);
  const setAutoRamp = useStudioStore((s) => s.setAutoRamp);

  const auditionPitches = (pitches: number[], arpMs = 26) => {
    pianoEngine.playChordPreview(pitches, arpMs, 1.25);
    setTheoryHighlightPitches(pitches);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setTheoryHighlightPitches([]);
    }, 1700);
  };

  useEffect(() => {
    pianoEngine.stopFreeMetronome();
    pianoEngine.stopPolyrhythm();
    setActiveBeat(-1);
    setPolyPulseA(-1);
    setPolyPulseB(-1);
    if (!metroRunning) return;

    if (metroMode === "standard") {
      pianoEngine.startFreeMetronome(metroBpm, metroBeats, metroSubdiv, Number(silentEvery), (bIdx) => {
        setActiveBeat(bIdx);
      });
    } else {
      pianoEngine.startPolyrhythm(metroBpm, polyA, polyB, (voice, idx) => {
        if (voice === "A") setPolyPulseA(idx);
        else setPolyPulseB(idx);
      });
    }
    return () => {
      pianoEngine.stopFreeMetronome();
      pianoEngine.stopPolyrhythm();
    };
  }, [metroRunning, metroMode, metroBpm, metroBeats, metroSubdiv, silentEvery, polyA, polyB]);

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = [...tapTimesRef.current.filter((t) => now - t < 2500), now].slice(-5);
    tapTimesRef.current = recent;
    if (recent.length >= 2) {
      const diffs = recent.slice(1).map((t, i) => t - recent[i]);
      const avgMs = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      setMetroBpm(Math.max(30, Math.min(260, Math.round(60000 / avgMs))));
    }
  };

  const toggleMicRecord = async () => {
    if (recordingMic && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecordingMic(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const file = new File([blob], `Mic Recording ${stamp}.webm`, { type: "audio/webm" });
        void uploadFile(file, `Piano Recording (${stamp})`);
      };
      rec.start();
      mediaRecRef.current = rec;
      setRecordingMic(true);
    } catch {
      alert("Microphone permission was denied.");
    }
  };

  const allTags = Array.from(
    new Set(songs.flatMap((s) => s.tags ?? []).filter((t) => t.trim().length > 0))
  ).sort((a, b) => a.localeCompare(b));

  const filteredSongs = songs.filter((s) => {
    const q = search.trim().toLowerCase();
    if (q) {
      const inTitle = s.title.toLowerCase().includes(q);
      const inTags = (s.tags ?? []).some((t) => t.toLowerCase().includes(q));
      if (!inTitle && !inTags) return false;
    }
    const st = (s.status || "learning") as PieceStatus;
    if (statusFilter !== "all" && st !== statusFilter) return false;
    if (tagFilter && !(s.tags ?? []).includes(tagFilter)) return false;
    return true;
  });

  const comparableTakes = songs.filter((s) => s.id !== currentSong?.id);
  const effectiveCompareId =
    compareTakeId && comparableTakes.some((t) => t.id === compareTakeId)
      ? compareTakeId
      : comparableTakes.find((t) => t.title.toLowerCase().includes("take"))?.id ?? comparableTakes[0]?.id ?? "";

  const cycleSongStatus = (songId: string, cur?: string) => {
    const order: PieceStatus[] = ["learning", "polishing", "repertoire"];
    const idx = order.indexOf((cur || "learning") as PieceStatus);
    const next = order[(idx + 1) % order.length];
    void updateSongMeta(songId, { status: next });
  };

  const handleAddTagToCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSong) return;
    const tag = newTagInput.trim();
    if (!tag) return;
    const nextTags = Array.from(new Set([...(currentSong.tags ?? []), tag])).slice(0, 10);
    setNewTagInput("");
    void updateSongMeta(currentSong.id, { tags: nextTags });
  };

  const handleRemoveTag = (songId: string, existing: string[], tagToRemove: string) => {
    void updateSongMeta(songId, { tags: existing.filter((t) => t !== tagToRemove) });
  };

  const handleRunCompare = async () => {
    if (!currentSong || !effectiveCompareId) return;
    setComparingTake(true);
    setCompareError(null);
    try {
      await compareWithTake(effectiveCompareId, loopEnabled);
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : "Could not compare take.");
    } finally {
      setComparingTake(false);
    }
  };
  const liveChord = detectChordName(livePressedPitches);
  const urlPlugin = plugins.find((p) => p.id === "url_import");

  const handleSubmitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) return;
    setUrlError(null);
    setUrlSubmitting(true);
    try {
      await importFromUrl(cleaned, urlTitle.trim() || undefined);
      setUrlDialogOpen(false);
      setUrlInput("");
      setUrlTitle("");
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : "Could not import audio from that link.");
    } finally {
      setUrlSubmitting(false);
    }
  };

  return (
    <>
      <Glass
        radius={24}
        lens={false} // bending this much area cuts playback to ~50 fps on integrated GPUs
        className="no-print pane-in-left !absolute left-2.5 top-16 bottom-2.5 z-20 flex overflow-hidden select-none"
      >
      <nav aria-label="Tools" className="flex flex-col w-[72px] shrink-0 p-1.5 gap-1">
        {RAIL_ITEMS.map((item) => {
          const active = leftOpen && leftTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                if (active) {
                  toggleLeft();
                  return;
                }
                setLeftTab(item.id);
                if (!leftOpen) toggleLeft();
              }}
              title={item.title}
              className={`press relative flex flex-col items-center justify-center gap-1 h-[54px] rounded-[18px] cursor-pointer ${
                item.pushDown ? "mt-auto" : ""
              } ${
                active
                  ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)]"
              }`}
            >
              <item.icon className="w-5 h-5" />
              <span className="text-[10.5px] font-medium leading-none">{item.label}</span>
              {item.id === "midi" && midiConnected && (
                <span className="absolute top-2 right-3 w-2 h-2 rounded-full bg-[var(--color-midi-hit)]" title="Keyboard connected" />
              )}
            </button>
          );
        })}
      </nav>
      <div
        className={`flex flex-col w-[272px] min-h-0 overflow-hidden border-l border-[var(--color-border-hairline)] ${
          leftOpen ? "" : "hidden"
        }`}
      >
        {leftTab === "midi" && <MidiHardwarePanel />}
        {leftTab === "ai" && <TranscriptionPanel />}
        {leftTab === "appearance" && <AppearancePanel />}
        {/* TAB 1: REPERTOIRE LIBRARY */}
        {leftTab === "library" && (
          <div className="flex flex-col flex-1 min-h-0 p-3.5 gap-3">
            {/* Understated Matte Import + Record Row */}
            <div className="flex gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp3,.wav,.flac,.ogg,.m4a,.aac,.webm,.mid,.midi,.musicxml,.xml,.mxl"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadFile(f);
                  e.target.value = "";
                }}
              />
              <input
                ref={scanInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void scanSheetFile(f);
                  e.target.value = "";
                }}
              />
              <Menu.Root>
                <Menu.Trigger
                  className="flex-1 flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-full key bg-[var(--fill-strong)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] text-[var(--color-text-primary)] font-semibold text-[13.5px] whitespace-nowrap cursor-pointer"
                  title="Import Audio, MIDI, MusicXML, or YouTube Link"
                >
                  <Plus className="w-4 h-4 opacity-80 shrink-0" />
                  Import
                  <ChevronDown className="w-3.5 h-3.5 opacity-55 shrink-0" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner sideOffset={6} align="start" className="z-50">
                    <Menu.Popup className="surface-popover min-w-[250px] p-1.5 outline-none">
                      <Menu.Item
                        onClick={() => void createBlankSong()}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-[var(--color-text-primary)] data-[highlighted]:bg-[var(--fill-strong)] cursor-pointer outline-none"
                      >
                        <FilePlus2 className="w-4 h-4 text-[var(--color-text-primary)] shrink-0" />
                        <div className="flex flex-col">
                          <span className="font-medium">New Blank Track</span>
                          <span className="text-[11px] text-[var(--color-text-muted)]">Empty roll &amp; Grand Staff to compose or play</span>
                        </div>
                      </Menu.Item>
                      <Menu.Item
                        onClick={() => void loadStarterPack()}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-[var(--color-text-primary)] data-[highlighted]:bg-[var(--fill-strong)] cursor-pointer outline-none"
                      >
                        <Sparkles className="w-4 h-4 text-[var(--color-lh-bright)] shrink-0" />
                        <div className="flex flex-col">
                          <span className="font-medium">Classical Starter Pack (5 Pieces)</span>
                          <span className="text-[11px] text-[var(--color-text-muted)]">Bach, Satie, Beethoven, Chopin, Joplin</span>
                        </div>
                      </Menu.Item>
                      <Menu.Item
                        onClick={() => fileInputRef.current?.click()}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-[var(--color-text-primary)] data-[highlighted]:bg-[var(--fill-strong)] cursor-pointer outline-none"
                      >
                        <FileAudio className="w-4 h-4 text-[var(--color-rh-bright)] shrink-0" />
                        <div className="flex flex-col">
                          <span className="font-medium">Audio, MIDI, or MusicXML</span>
                          <span className="text-[11px] text-[var(--color-text-muted)]">MP3, WAV, FLAC, MID, MXL</span>
                        </div>
                      </Menu.Item>
                      <Menu.Item
                        onClick={() => {
                          setUrlError(null);
                          setUrlDialogOpen(true);
                        }}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-[var(--color-text-primary)] data-[highlighted]:bg-[var(--fill-strong)] cursor-pointer outline-none"
                      >
                        <Link2 className="w-4 h-4 text-[var(--color-lh-bright)] shrink-0" />
                        <div className="flex flex-col">
                          <span className="font-medium">Paste YouTube / Audio Link</span>
                          <span className="text-[11px] text-[var(--color-text-muted)]">Fetch &amp; transcribe in 1 click</span>
                        </div>
                      </Menu.Item>
                      <Menu.Item
                        onClick={() => {
                          const omr = plugins.find((p) => p.id === "omr_scanner");
                          if (omr && omr.status !== "ready") {
                            setScanDialogOpen(true);
                          } else {
                            scanInputRef.current?.click();
                          }
                        }}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-[var(--color-text-primary)] data-[highlighted]:bg-[var(--fill-strong)] cursor-pointer outline-none"
                      >
                        <ScanLine className="w-4 h-4 text-[var(--tone-good)] shrink-0" />
                        <div className="flex flex-col">
                          <span className="font-medium">Scan Sheet PDF / Photo</span>
                          <span className="text-[11px] text-[var(--color-text-muted)]">PDF, PNG, JPG → Interactive Score</span>
                        </div>
                      </Menu.Item>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>

              <button
                onClick={() => void toggleMidiTakeRecord()}
                className={`flex items-center justify-center press w-9 h-9 rounded-full border border-transparent transition-colors cursor-pointer ${
                  midiTakeRecording
                    ? "bg-[var(--color-record)]/20 border-[var(--color-record)]/60 text-[var(--tone-bad)] animate-pulse"
                    : "key surface-raised text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                }`}
                title={
                  midiTakeRecording
                    ? "Stop MIDI take & save to repertoire"
                    : "Record live MIDI take (USB piano or on-screen keys)"
                }
              >
                <Circle className={`w-3.5 h-3.5 ${midiTakeRecording ? "fill-current" : ""}`} />
              </button>

              <button
                onClick={() => void toggleMicRecord()}
                className={`flex items-center justify-center press w-9 h-9 rounded-full border border-transparent transition-colors cursor-pointer ${
                  recordingMic
                    ? "bg-[var(--color-record)]/20 border-[var(--color-record)]/60 text-[var(--tone-bad)] animate-pulse"
                    : "key surface-raised text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                }`}
                title={recordingMic ? "Stop microphone recording & transcribe" : "Record acoustic piano via microphone"}
              >
                {recordingMic ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
            </div>

            {midiTakeRecording && (
              <div className="px-3 py-2 rounded-md bg-[var(--color-record)]/12 border border-[var(--color-record)]/30 text-[13px] text-[var(--tone-bad)] flex items-center justify-between">
                <span>Recording MIDI take...</span>
                <button
                  onClick={() => void toggleMidiTakeRecord()}
                  className="underline font-medium cursor-pointer"
                >
                  Save
                </button>
              </div>
            )}

            {backendBootStatus && backendBootStatus.state !== "ready" && (
              <div
                className={`p-3 rounded-md border text-[12.5px] leading-snug ${
                  backendBootStatus.state === "error"
                    ? "bg-[var(--color-record)]/12 border-[var(--color-record)]/35 text-[var(--tone-bad)]"
                    : "bg-[var(--fill)] border-[var(--color-border-strong)] text-[var(--color-text-secondary)]"
                }`}
              >
                <div className="flex items-center gap-2 font-medium text-[var(--color-text-primary)] mb-1">
                  {backendBootStatus.state !== "error" && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                  <span>
                    {backendBootStatus.state === "bootstrapping"
                      ? "First-Run Studio Setup"
                      : backendBootStatus.state === "error"
                      ? "Local Engine Unavailable"
                      : "Starting Local Studio Engine..."}
                  </span>
                </div>
                <p className="text-[11.5px] opacity-90 break-words whitespace-pre-wrap">{backendBootStatus.message}</p>
                {backendBootStatus.state === "error" && (
                  <button
                    type="button"
                    onClick={() => void retryBackendBootstrap()}
                    className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-[var(--color-record)]/40 bg-[var(--color-record)]/15 text-[11.5px] font-medium text-[var(--tone-bad)] hover:bg-[var(--color-record)]/25 cursor-pointer"
                  >
                    Retry Setup
                  </button>
                )}
              </div>
            )}

            {/* Live background download notice for auto-installed Salamander SoundFont & Resona-AMT */}
            {plugins
              .filter((p) => p.install_status === "installing" && (p.id === "piano_soundfonts" || p.id === "resona_amt"))
              .map((p) => (
                <div
                  key={p.id}
                  className="p-2.5 rounded-md bg-[var(--fill)] border border-[var(--color-border-strong)] text-[12px] leading-snug"
                >
                  <div className="flex items-center gap-2 font-medium text-[var(--color-text-primary)] mb-0.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-rh-bright)] shrink-0" />
                    <span className="truncate">{p.name}</span>
                  </div>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    {p.install_message || "Downloading in background..."}
                  </p>
                </div>
              ))}

            {activeJob && (
              <div className="p-3 rounded-md bg-[var(--fill)] border border-[var(--color-border-strong)]">
                <div className="flex items-center justify-between gap-2 text-[13px] mb-1.5">
                  <span className="font-medium text-[var(--color-text-primary)] truncate">{activeJob.stage}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="mono-num text-[12px] text-[var(--color-text-muted)]">{activeJob.progress}%</span>
                    {activeJob.status === "error" && (
                      <button
                        type="button"
                        onClick={dismissActiveJob}
                        className="p-0.5 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                        title="Dismiss error"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[var(--fill-hover)] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      activeJob.status === "error" ? "bg-[var(--color-record)]" : "bg-[var(--color-text-primary)]"
                    }`}
                    style={{ width: `${activeJob.progress}%` }}
                  />
                </div>
                {activeJob.error && <p className="mt-1.5 text-[12px] text-[var(--tone-bad)] break-words">{activeJob.error}</p>}
              </div>
            )}

            {songs.length > 0 && (
              <div className="space-y-1.5">
                {songs.length > 3 && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter title or tag..."
                      className="w-full h-[30px] pl-8 pr-2.5 rounded-md bg-[var(--fill)] border border-[var(--color-border-hairline)] text-[12.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none focus:border-[var(--color-border-strong)]"
                    />
                  </div>
                )}

                {/* Practice Status Filter Pills (All | Learning | Polishing | Repertoire) */}
                <div className="flex items-center gap-1 flex-wrap">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "learning", label: "Learning" },
                      { id: "polishing", label: "Polishing" },
                      { id: "repertoire", label: "Repertoire" },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      onClick={() => setStatusFilter(st.id)}
                      className={`px-2 py-0.5 rounded-sm text-[11px] cursor-pointer transition-colors ${
                        statusFilter === st.id
                          ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium"
                          : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                {/* Custom Tag Filter Chips (shown only when user has added tags) */}
                {allTags.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {allTags.map((t) => (
                      <button
                        key={t}
                        onClick={() => setTagFilter((prev) => (prev === t ? null : t))}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10.5px] border cursor-pointer transition-colors ${
                          tagFilter === t
                            ? "bg-[var(--color-rh)]/18 border-[var(--color-rh)]/50 text-[var(--color-rh-bright)]"
                            : "key key-sm bg-[var(--fill)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                        }`}
                      >
                        #{t}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Calm Repertoire List with Warm Amber Active Bar */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pt-0.5">
              {filteredSongs.length === 0 ? (
                <div className="text-center py-8 px-2 text-[13.5px] text-[var(--color-text-muted)]">
                  Drop an MP3, WAV, FLAC, MIDI, or MusicXML file anywhere to begin.
                </div>
              ) : (
                filteredSongs.map((s) => {
                  const active = currentSong?.id === s.id;
                  return (
                    <div
                      key={s.id}
                      onClick={() => void selectSong(s.id)}
                      className={`group relative flex flex-col pl-3.5 pr-2.5 py-2.5 rounded-md transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--fill-hover)]"
                          : "bg-transparent hover:bg-[var(--fill)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`truncate text-[14.5px] ${
                            active ? "text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-secondary)]"
                          }`}
                        >
                          {s.title}
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleFavoriteSong(s.id);
                            }}
                            className={`p-0.5 rounded-sm cursor-pointer ${
                              s.favorite
                                ? "text-[var(--color-lh-bright)]"
                                : "text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100"
                            }`}
                            title="Star piece"
                          >
                            <Star className={`w-3.5 h-3.5 ${s.favorite ? "fill-current" : ""}`} />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteSongById(s.id);
                            }}
                            className="p-0.5 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--tone-bad)] opacity-0 group-hover:opacity-100 cursor-pointer"
                            title="Delete piece"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-1.5 mt-0.5">
                        <div className="flex items-center gap-1.5 mono-num text-[11.5px] text-[var(--color-text-muted)] truncate">
                          <span>{formatTimecode(s.duration_sec).slice(0, 5)}</span>
                          <span>·</span>
                          <span>{Math.round(s.bpm)} BPM</span>
                          <span>·</span>
                          <span>{s.key_signature.replace(" Major", " Maj").replace(" Minor", " Min")}</span>
                        </div>
                        {(() => {
                          const meta =
                            STATUS_CYCLE.find((c) => c.id === (s.status || "learning")) ?? STATUS_CYCLE[0];
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                cycleSongStatus(s.id, s.status);
                              }}
                              className={`px-1.5 py-[1px] rounded-sm border text-[10px] font-medium shrink-0 cursor-pointer transition-opacity ${meta.cls}`}
                              title="Click to cycle status (Learning -> Polishing -> Repertoire)"
                            >
                              {meta.label}
                            </button>
                          );
                        })()}
                      </div>

                      {/* Tags row (always visible if tags exist, plus inline +tag editor on the active piece) */}
                      {((s.tags && s.tags.length > 0) || active) && (
                        <div
                          className="flex items-center gap-1 flex-wrap mt-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {(s.tags ?? []).map((t) => (
                            <span
                              key={t}
                              className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] text-[10px] text-[var(--color-text-secondary)]"
                            >
                              #{t}
                              {active && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveTag(s.id, s.tags ?? [], t)}
                                  className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                                  title="Remove tag"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </span>
                          ))}
                          {active && (
                            <form onSubmit={handleAddTagToCurrent} className="inline-flex items-center">
                              <input
                                type="text"
                                value={newTagInput}
                                onChange={(e) => setNewTagInput(e.target.value)}
                                placeholder="+ tag"
                                className="w-[62px] focus:w-[88px] transition-all bg-transparent border-b border-transparent focus:border-[var(--color-border-strong)] text-[10.5px] text-[var(--color-text-secondary)] placeholder:text-[var(--color-text-muted)]/70 outline-none px-1"
                              />
                            </form>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 2: PRECISION METRONOME & POLYRHYTHM TRAINER */}
        {leftTab === "metronome" && (
          <div className="flex flex-col flex-1 overflow-y-auto p-4 gap-4">
            <div className="flex items-baseline justify-between">
              <span className="text-[13px] font-medium text-[var(--color-text-secondary)]">
                {metroMode === "standard" ? "Metronome" : `Polyrhythm ${polyA}:${polyB}`}
              </span>
              <span className="mono-num text-[24px] font-semibold text-[var(--color-text-primary)]">{metroBpm}</span>
            </div>

            {/* Clean Standard | Polyrhythm Mode Switch */}
            <div className="surface-recessed grid grid-cols-2 p-[3px] rounded-full">
              <button
                onClick={() => setMetroMode("standard")}
                className={`py-1.5 rounded-full text-[13px] font-medium cursor-pointer transition-colors ${
                  metroMode === "standard" ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
                }`}
              >
                Standard
              </button>
              <button
                onClick={() => setMetroMode("poly")}
                className={`py-1.5 rounded-full text-[13px] font-medium cursor-pointer transition-colors ${
                  metroMode === "poly" ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
                }`}
              >
                Polyrhythm
              </button>
            </div>

            {metroMode === "standard" ? (
              <div className="surface-recessed flex items-center justify-center gap-3 py-3.5 rounded-md">
                {Array.from({ length: metroBeats }).map((_, i) => (
                  <div
                    key={i}
                    className={`w-3 h-3 rounded-full transition-transform duration-75 ${
                      activeBeat === i
                        ? i === 0
                          ? "bg-[var(--color-lh)] scale-125"
                          : "bg-[var(--color-text-primary)] scale-110"
                        : "bg-[var(--fill-hover)]"
                    }`}
                  />
                ))}
              </div>
            ) : (
              <div className="surface-recessed flex flex-col gap-3 p-3 rounded-md">
                <div className="flex items-center justify-between gap-2">
                  <span className="mono-num text-[11.5px] text-[var(--color-rh-bright)] w-7">RH {polyA}</span>
                  <div className="flex-1 flex items-center justify-around">
                    {Array.from({ length: polyA }).map((_, i) => (
                      <span
                        key={i}
                        className={`w-2.5 h-2.5 rounded-full transition-transform duration-75 ${
                          polyPulseA === i ? "bg-[var(--color-rh-bright)] scale-130" : "bg-[var(--fill-hover)]"
                        }`}
                      />
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="mono-num text-[11.5px] text-[var(--color-lh-bright)] w-7">LH {polyB}</span>
                  <div className="flex-1 flex items-center justify-around">
                    {Array.from({ length: polyB }).map((_, i) => (
                      <span
                        key={i}
                        className={`w-2.5 h-2.5 rounded-full transition-transform duration-75 ${
                          polyPulseB === i ? "bg-[var(--color-lh-bright)] scale-130" : "bg-[var(--fill-hover)]"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            <StudioSlider min={30} max={240} step={1} defaultValue={100} value={metroBpm} onChange={setMetroBpm} className="w-full" title="BPM" />

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setMetroRunning((v) => !v)}
                className={`h-[36px] rounded-md font-medium text-[13.5px] cursor-pointer transition-colors ${
                  metroRunning ? "bg-[var(--color-lh)] text-[#141416]" : "key key-ivory bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                }`}
              >
                {metroRunning ? "Stop" : "Start"}
              </button>
              <button
                onClick={handleTapTempo}
                className="key surface-raised h-[36px] rounded-md hover:bg-[var(--fill-hover)] text-[13.5px] text-[var(--color-text-primary)] cursor-pointer"
              >
                Tap Tempo
              </button>
            </div>

            {metroMode === "standard" ? (
              <div className="space-y-3.5 pt-3.5 border-t border-[var(--color-border-hairline)]">
                <div className="flex items-center justify-between text-[13.5px]">
                  <span className="text-[var(--color-text-secondary)]">Beats</span>
                  <div className="flex gap-1.5">
                    {[2, 3, 4, 5, 6].map((b) => (
                      <button
                        key={b}
                        onClick={() => setMetroBeats(b)}
                        className={`w-7 h-7 rounded-sm mono-num text-[13px] cursor-pointer ${
                          metroBeats === b ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold" : "key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)]"
                        }`}
                      >
                        {b}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[13.5px]">
                  <span className="text-[var(--color-text-secondary)]">Subdiv</span>
                  <div className="flex gap-1.5">
                    {[
                      { v: 1, l: "1/4" },
                      { v: 2, l: "1/8" },
                      { v: 3, l: "Trip" },
                      { v: 4, l: "1/16" },
                    ].map((s) => (
                      <button
                        key={s.v}
                        onClick={() => setMetroSubdiv(s.v)}
                        className={`px-2 h-7 rounded-sm mono-num text-[12.5px] cursor-pointer ${
                          metroSubdiv === s.v ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold" : "key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)]"
                        }`}
                      >
                        {s.l}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[13.5px]">
                  <span className="text-[var(--color-text-secondary)]">Silent Bar</span>
                  <StudioSelect
                    value={silentEvery}
                    title="Mutes some bars, so you can check that you keep time on your own"
                    className="w-[126px]"
                    options={[
                      { value: "0", label: "Off" },
                      { value: "2", label: "Every 2nd" },
                      { value: "4", label: "Every 4th" },
                    ]}
                    onChange={setSilentEvery}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-3.5 border-t border-[var(--color-border-hairline)]">
                <span className="text-[12.5px] text-[var(--color-text-secondary)]">Classic Piano Ratios</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {POLY_PRESETS.map((p) => {
                    const active = polyA === p.a && polyB === p.b;
                    return (
                      <button
                        key={p.label}
                        onClick={() => {
                          setPolyA(p.a);
                          setPolyB(p.b);
                        }}
                        className={`h-8 rounded-sm mono-num text-[12.5px] cursor-pointer transition-colors ${
                          active ? "key key-ivory bg-[var(--accent)] text-[var(--accent-ink)] font-semibold" : "key bg-[var(--fill)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[12px] text-[var(--color-text-muted)] leading-relaxed">
                  High click = RH ({polyA} per cycle), warm low click = LH ({polyB} per cycle). Essential for Chopin, Debussy &amp; Rachmaninoff.
                </p>
              </div>
            )}

            <div className="space-y-3 pt-3.5 border-t border-[var(--color-border-hairline)]">
              <StudioSwitch
                label="Auto Tempo Ramp"
                description={`+${rampStepPct}% each loop up to ${Math.round(rampMaxSpeed * 100)}%`}
                checked={autoRampEnabled}
                onChange={(v) => setAutoRamp(v)}
              />
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-muted)]">Step per loop</span>
                <StudioSelect
                  value={String(rampStepPct)}
                  mono
                  className="w-[92px]"
                  options={[
                    { value: "2", label: "+2%" },
                    { value: "5", label: "+5%" },
                    { value: "10", label: "+10%" },
                  ]}
                  onChange={(v) => setAutoRamp(autoRampEnabled, Number(v), rampMaxSpeed)}
                />
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: THEORY, CIRCLE OF FIFTHS, VOICINGS & MUSICIANS TRAINERS */}
        {leftTab === "chords" && (
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
            {/* Clean 3-pill sub-navigation */}
            <div className="p-3 pb-0 shrink-0">
              <div className="surface-recessed grid grid-cols-3 p-[3px] rounded-full">
                {(
                  [
                    { id: "harmony", label: "Harmony" },
                    { id: "circle", label: "Circle" },
                    { id: "train", label: "Train" },
                  ] as const
                ).map((sub) => (
                  <button
                    key={sub.id}
                    onClick={() => setTheorySubTab(sub.id)}
                    className={`py-1.5 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors ${
                      theorySubTab === sub.id
                        ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
              {theorySubTab === "harmony" && (
                <>
                  <div>
                    <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">Live Chord Detector</span>
                    <div className="surface-recessed mt-2 flex flex-col items-center justify-center py-4 rounded-md">
                      <span className="mono-num text-[24px] font-semibold text-[var(--color-text-primary)]">
                        {liveChord ?? "Play keys"}
                      </span>
                      <span className="text-[12px] text-[var(--color-text-muted)] mt-1 text-center px-2">
                        Press MIDI or click keys
                      </span>
                    </div>
                  </div>

                  {/* Jazz & Classical Voicing Explorer */}
                  <div className="space-y-2.5 pt-3 border-t border-[var(--color-border-hairline)]">
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">Voicing Explorer</span>
                      <span className="mono-num text-[12px] text-[var(--color-text-muted)]">Root: {NOTE_NAMES[voicingRootPc]}</span>
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {NOTE_NAMES.map((name, pc) => (
                        <button
                          key={name}
                          onClick={() => {
                            setVoicingRootPc(pc);
                            if (activeVoicingId) auditionPitches(buildVoicingPitches(pc, activeVoicingId));
                          }}
                          className={`h-6.5 rounded-sm mono-num text-[12px] cursor-pointer transition-colors ${
                            voicingRootPc === pc
                              ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold"
                              : "key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                          }`}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {VOICING_SPECS.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => {
                            setActiveVoicingId(v.id);
                            auditionPitches(buildVoicingPitches(voicingRootPc, v.id));
                          }}
                          className={`flex flex-col items-start px-2.5 py-1.5 rounded-md border text-left cursor-pointer transition-colors ${
                            activeVoicingId === v.id
                              ? "bg-[var(--fill-strong)] border-[var(--color-border-strong)] text-[var(--color-text-primary)]"
                              : "bg-[var(--fill)] border-[var(--color-border-hairline)] text-[var(--color-text-secondary)] hover:border-[var(--color-border-strong)]"
                          }`}
                          title={`Click to hear & highlight on 88 keys (${v.formula})`}
                        >
                          <span className="text-[12px] font-medium truncate w-full">{v.label}</span>
                          <span className="mono-num text-[10.5px] text-[var(--color-text-muted)] truncate w-full">
                            {v.formula}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Keyboard Scale Overlay */}
                  <div className="space-y-2.5 pt-3 border-t border-[var(--color-border-hairline)]">
                    <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">Keyboard Scale Overlay</span>
                    <div className="grid grid-cols-6 gap-1">
                      {NOTE_NAMES.map((name, pc) => (
                        <button
                          key={name}
                          onClick={() => setScaleOverlay(pc, scaleName === "None" ? "Major" : scaleName)}
                          className={`h-6.5 rounded-sm mono-num text-[12px] cursor-pointer transition-colors ${
                            scaleRootPc === pc && scaleName !== "None"
                              ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold"
                              : "key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                          }`}
                        >
                          {name}
                        </button>
                      ))}
                    </div>

                    <StudioSelect
                      value={scaleName}
                      className="w-full"
                      options={Object.keys(SCALES).map((name) => ({
                        value: name,
                        label: name === "None" ? "No Scale Overlay" : `${NOTE_NAMES[scaleRootPc]} ${name}`,
                      }))}
                      onChange={(v) => setScaleOverlay(scaleRootPc, v)}
                    />
                  </div>
                </>
              )}

              {theorySubTab === "circle" && (
                <>
                  {/* Interactive SVG Circle of Fifths */}
                  <div className="flex flex-col items-center">
                    <svg viewBox="0 0 240 240" className="w-[220px] h-[220px]">
                      <circle cx="120" cy="120" r="106" fill="#131316" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
                      <circle cx="120" cy="120" r="64" fill="#18181b" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
                      {CIRCLE_OF_FIFTHS.map((k, idx) => {
                        const angle = (idx * 30 - 90) * (Math.PI / 180);
                        const xMaj = 120 + Math.cos(angle) * 85;
                        const yMaj = 120 + Math.sin(angle) * 85;
                        const xMin = 120 + Math.cos(angle) * 47;
                        const yMin = 120 + Math.sin(angle) * 47;
                        const active = circleKeyPc === k.pc;
                        return (
                          <g
                            key={k.majorLabel}
                            onClick={() => {
                              setCircleKeyPc(k.pc);
                              setScaleOverlay(k.pc, "Major");
                              const chords = getDiatonicChordsForKey(k.pc);
                              auditionPitches(chords[0].pitches, 20);
                            }}
                            className="cursor-pointer"
                          >
                            <circle
                              cx={xMaj}
                              cy={yMaj}
                              r="16"
                              fill={active ? "#eceae4" : "#212125"}
                              stroke={active ? "#eceae4" : "rgba(255,255,255,0.08)"}
                              strokeWidth="1"
                            />
                            <text
                              x={xMaj}
                              y={yMaj + 4}
                              textAnchor="middle"
                              fontSize="11.5"
                              fontWeight="600"
                              fill={active ? "#141416" : "#eceae4"}
                            >
                              {k.majorLabel}
                            </text>
                            <text
                              x={xMin}
                              y={yMin + 3.5}
                              textAnchor="middle"
                              fontSize="9"
                              fill={active ? "#d8964e" : "#85837e"}
                            >
                              {k.minorLabel}
                            </text>
                          </g>
                        );
                      })}
                      <text x="120" y="117" textAnchor="middle" fontSize="13" fontWeight="600" fill="#eceae4">
                        {CIRCLE_OF_FIFTHS.find((k) => k.pc === circleKeyPc)?.majorLabel ?? "C"}
                      </text>
                      <text x="120" y="131" textAnchor="middle" fontSize="10" fill="#85837e">
                        {CIRCLE_OF_FIFTHS.find((k) => k.pc === circleKeyPc)?.sharpsFlats ?? "0"}
                      </text>
                    </svg>
                  </div>

                  {/* Diatonic Chords I–vii° for Active Key */}
                  <div className="space-y-2 pt-2 border-t border-[var(--color-border-hairline)]">
                    <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">
                      Diatonic Chords (click to play)
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {getDiatonicChordsForKey(circleKeyPc).map((ch) => (
                        <button
                          key={ch.roman}
                          onClick={() => auditionPitches(ch.pitches, 20)}
                          className="key key-sm surface-raised flex items-center justify-between px-2.5 py-2 rounded-md hover:bg-[var(--fill-hover)] cursor-pointer transition-colors"
                        >
                          <span className="mono-num text-[11.5px] text-[var(--color-lh-bright)] font-semibold">{ch.roman}</span>
                          <span className="mono-num text-[12.5px] text-[var(--color-text-primary)]">{ch.symbol}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {theorySubTab === "train" && (
                <>
                  {/* Sight-Reading Studio Launcher */}
                  <button
                    onClick={() => setTrainerModal("sight_reading")}
                    className="surface-raised w-full flex items-start gap-3 p-3 rounded-lg hover:bg-[var(--fill-hover)] text-left cursor-pointer transition-colors"
                  >
                    <Eye className="w-4.5 h-4.5 text-[var(--color-rh-bright)] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--color-text-primary)]">Sight-Reading Studio</div>
                      <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5 leading-snug">
                        Endless Grade 1–5 Grand Staff exercises with Verovio &amp; Wait Mode.
                      </p>
                    </div>
                  </button>

                  {/* Ear Trainer Launcher */}
                  <button
                    onClick={() => setTrainerModal("ear_trainer")}
                    className="surface-raised w-full flex items-start gap-3 p-3 rounded-lg hover:bg-[var(--fill-hover)] text-left cursor-pointer transition-colors"
                  >
                    <Ear className="w-4.5 h-4.5 text-[var(--color-lh-bright)] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--color-text-primary)]">Ear Trainer</div>
                      <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5 leading-snug">
                        Drill intervals, chord qualities &amp; ii–V–I progressions by ear.
                      </p>
                    </div>
                  </button>

                  {/* Canonical Scales & Arpeggios Warmup Generator */}
                  <div className="space-y-2.5 pt-3 border-t border-[var(--color-border-hairline)]">
                    <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">
                      Scales &amp; Arpeggios (Fingered 1–5)
                    </span>
                    <div className="grid grid-cols-6 gap-1">
                      {NOTE_NAMES.map((name, pc) => (
                        <button
                          key={name}
                          onClick={() => setDrillRootPc(pc)}
                          className={`h-6.5 rounded-sm mono-num text-[12px] cursor-pointer transition-colors ${
                            drillRootPc === pc
                              ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold"
                              : "key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                          }`}
                        >
                          {name}
                        </button>
                      ))}
                    </div>

                    <StudioSelect<ScaleDrillType>
                      value={drillType}
                      className="w-full"
                      options={SCALE_DRILL_TYPES.map((d) => ({ value: d.id, label: d.label }))}
                      onChange={setDrillType}
                    />

                    <button
                      onClick={() => {
                        const ex = generateScaleOrArpeggioDrill(drillRootPc, drillType, 84);
                        loadGeneratedExercise(ex);
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 h-[36px] rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13px] font-semibold cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Load Fingered Drill
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: PRACTICE JOURNAL */}
        {leftTab === "journal" && (
          <div className="flex flex-col flex-1 overflow-y-auto p-4 gap-4">
            <span className="text-[13px] font-medium text-[var(--color-text-secondary)]">Practice Journal</span>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="surface-recessed rounded-md p-3">
                <div className="text-[12px] text-[var(--color-text-muted)]">Streak</div>
                <div className="flex items-center gap-1.5 mt-1 mono-num text-[19px] font-semibold text-[var(--color-lh-bright)]">
                  <Flame className="w-4 h-4" />
                  {practiceStats?.streak_days ?? 0}d
                </div>
              </div>
              <div className="surface-recessed rounded-md p-3">
                <div className="text-[12px] text-[var(--color-text-muted)]">Total Time</div>
                <div className="mt-1 mono-num text-[19px] font-semibold text-[var(--color-text-primary)]">
                  {practiceStats?.total_minutes ?? 0}m
                </div>
              </div>
            </div>

            <div className="surface-recessed p-3 rounded-md space-y-2.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[var(--color-text-secondary)]">Play-Along</span>
                <span className="mono-num text-[var(--tone-good)] font-medium">
                  {playAlong.hits + playAlong.misses > 0 ? `${playAlong.accuracyPct.toFixed(1)}%` : "Ready"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center mono-num text-[13px]">
                <div>
                  <div className="text-[var(--color-text-primary)] font-medium">{playAlong.hits}</div>
                  <div className="text-[11.5px] text-[var(--color-text-muted)]">Hits</div>
                </div>
                <div>
                  <div className="text-[var(--color-lh-bright)] font-medium">{playAlong.bestStreak}</div>
                  <div className="text-[11.5px] text-[var(--color-text-muted)]">Streak</div>
                </div>
                <div>
                  <div className="text-[var(--color-text-secondary)] font-medium">{playAlong.avgTimingMs}ms</div>
                  <div className="text-[11.5px] text-[var(--color-text-muted)]">Drift</div>
                </div>
              </div>
            </div>

            {/* FSRS Spaced Repetition Repertoire & Section Queue */}
            <div className="surface-recessed p-3 rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  Spaced Repetition (FSRS)
                </span>
                <span className="mono-num text-[11px] px-1.5 py-0.5 rounded-sm bg-[var(--color-lh)]/15 text-[var(--color-lh-bright)]">
                  {fsrsQueue?.due_count ?? 0} due
                </span>
              </div>

              {currentSong && (
                <button
                  type="button"
                  onClick={() =>
                    void submitFsrsReview({
                      song_id: currentSong.id,
                      song_title: currentSong.title,
                      section_id: loopEnabled ? `loop_${Math.round(loopStart)}_${Math.round(loopEnd)}` : "",
                      section_label: loopEnabled
                        ? `Loop ${formatTimecode(loopStart)}–${formatTimecode(loopEnd)}`
                        : "Full Piece",
                      rating: 3,
                      start_sec: loopEnabled ? loopStart : 0,
                      end_sec: loopEnabled ? loopEnd : currentSong.duration_sec,
                    })
                  }
                  className="key key-sm surface-raised w-full h-[28px] rounded-sm text-[11.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
                >
                  + Track {loopEnabled ? "Active A–B Loop" : "Current Piece"}
                </button>
              )}

              {fsrsQueue && fsrsQueue.cards.length > 0 ? (
                <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-0.5">
                  {fsrsQueue.cards.slice(0, 8).map((card) => (
                    <div
                      key={card.id}
                      className="rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] p-2 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void selectSong(card.song_id).then(() => {
                              if (card.start_sec !== null && card.end_sec !== null && card.end_sec > card.start_sec) {
                                setLoop(true, card.start_sec, card.end_sec);
                                seek(card.start_sec);
                              }
                              enterPracticeStage("play_along");
                            });
                          }}
                          className="text-left min-w-0 flex-1 cursor-pointer group"
                          title="Open in Practice Stage"
                        >
                          <div className="truncate text-[12px] font-medium text-[var(--color-text-primary)] group-hover:text-[var(--color-text-primary)]">
                            {card.song_title}
                          </div>
                          <div className="truncate text-[10.5px] text-[var(--color-text-muted)]">
                            {card.section_label} · {card.retrievability_pct.toFixed(0)}% recall
                          </div>
                        </button>
                        <span
                          className={`mono-num text-[10.5px] shrink-0 ${
                            card.is_due ? "text-[var(--color-lh-bright)] font-semibold" : "text-[var(--color-text-muted)]"
                          }`}
                        >
                          {card.is_due
                            ? "Due"
                            : card.due_in_hours < 24
                            ? `${Math.max(1, Math.round(card.due_in_hours))}h`
                            : `${Math.round(card.due_in_hours / 24)}d`}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deleteFsrsCard(card.id)}
                          className="text-[var(--color-text-muted)] hover:text-[var(--tone-bad)] cursor-pointer"
                          title="Remove from FSRS schedule"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { r: 1, l: "Again" },
                            { r: 2, l: "Hard" },
                            { r: 3, l: "Good" },
                            { r: 4, l: "Easy" },
                          ] as const
                        ).map((b) => (
                          <button
                            key={b.r}
                            type="button"
                            onClick={() =>
                              void submitFsrsReview({
                                song_id: card.song_id,
                                song_title: card.song_title,
                                section_id: card.section_id,
                                section_label: card.section_label,
                                rating: b.r,
                                start_sec: card.start_sec,
                                end_sec: card.end_sec,
                              })
                            }
                            className="py-0.5 rounded-sm bg-[var(--fill)] hover:bg-[var(--fill-hover)] text-[10px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                          >
                            {b.l}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                  Track pieces or tricky A–B loops here so Resona schedules reviews right before memory decays.
                </p>
              )}
            </div>

            {/* Interleaved 20-Min Practice Session Builder */}
            {fsrsQueue && fsrsQueue.interleaved_plan.length > 0 && (
              <div className="surface-recessed p-3 rounded-md space-y-2">
                <span className="block text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  20-Min Interleaved Plan
                </span>
                <div className="space-y-1.5">
                  {fsrsQueue.interleaved_plan.map((step, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        if (step.kind === "sight_reading") {
                          setTrainerModal("sight_reading");
                        } else if (step.kind === "ear") {
                          setTrainerModal("ear_trainer");
                        } else if (step.kind === "technique") {
                          const ex = generateScaleOrArpeggioDrill(drillRootPc, drillType, 84);
                          loadGeneratedExercise(ex);
                        } else if (step.song_id) {
                          void selectSong(step.song_id).then(() => {
                            if (step.start_sec != null && step.end_sec != null && step.end_sec > step.start_sec) {
                              setLoop(true, step.start_sec, step.end_sec);
                              seek(step.start_sec);
                            }
                            enterPracticeStage(step.kind === "recall" ? "spotlight" : "play_along");
                          });
                        }
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-sm bg-[var(--fill)] hover:bg-[var(--fill-hover)] border border-[var(--color-border-hairline)] cursor-pointer transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <span className="truncate font-medium text-[var(--color-text-primary)]">{step.title}</span>
                        <span className="mono-num text-[11px] text-[var(--color-lh-bright)] shrink-0">{step.minutes}m</span>
                      </div>
                      <div className="truncate text-[10.5px] text-[var(--color-text-muted)]">{step.subtitle}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Side-by-Side "My Take vs. Pro" DTW Evaluation */}
            {currentSong && (
              <div className="surface-recessed p-3 rounded-md space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                    <GitCompare className="w-3.5 h-3.5 text-[var(--color-rh-bright)]" />
                    Take vs. Reference (DTW)
                  </span>
                  {takeCompareResult && (
                    <button
                      onClick={clearTakeCompare}
                      className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {comparableTakes.length === 0 ? (
                  <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">
                    Record a MIDI take (● in Library) to compare your timing &amp; notes against this reference piece.
                  </p>
                ) : (
                  <>
                    <StudioSelect<string>
                      value={effectiveCompareId}
                      className="w-full"
                      options={comparableTakes.map((t) => ({ value: t.id, label: t.title }))}
                      onChange={setCompareTakeId}
                    />
                    <button
                      type="button"
                      disabled={comparingTake || !effectiveCompareId}
                      onClick={() => void handleRunCompare()}
                      className="key surface-raised w-full inline-flex items-center justify-center gap-1.5 h-[32px] rounded-md text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-45 cursor-pointer"
                    >
                      {comparingTake && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {comparingTake
                        ? "Aligning via DTW..."
                        : loopEnabled
                        ? "Compare with A–B Loop"
                        : "Compare with Reference"}
                    </button>
                    {compareError && <p className="text-[11.5px] text-[var(--tone-bad)]">{compareError}</p>}

                    {takeCompareResult && (
                      <div className="space-y-2 pt-1 border-t border-[var(--color-border-hairline)]">
                        <div className="text-[12px] text-[var(--color-text-primary)] font-medium">
                          {takeCompareResult.summary}
                        </div>
                        <div className="grid grid-cols-3 gap-1.5 text-center mono-num text-[12px]">
                          <div className="rounded-sm bg-[var(--fill)] py-1.5">
                            <div className="text-[var(--tone-good)] font-medium">
                              {takeCompareResult.matched_count}
                            </div>
                            <div className="text-[10.5px] text-[var(--color-text-muted)]">Hit</div>
                          </div>
                          <div className="rounded-sm bg-[var(--fill)] py-1.5">
                            <div className="text-[var(--tone-bad)] font-medium">
                              {takeCompareResult.missed_count}
                            </div>
                            <div className="text-[10.5px] text-[var(--color-text-muted)]">Missed</div>
                          </div>
                          <div className="rounded-sm bg-[var(--fill)] py-1.5">
                            <div className="text-[var(--color-lh-bright)] font-medium">
                              {Math.round(takeCompareResult.tempo_ratio * 100)}%
                            </div>
                            <div className="text-[10.5px] text-[var(--color-text-muted)]">Pace</div>
                          </div>
                        </div>

                        {takeCompareResult.expressive && (
                          <div className="space-y-1 text-[11px] text-[var(--color-text-secondary)] bg-[var(--fill)] rounded-sm p-2">
                            <div>{takeCompareResult.expressive.balance_note}</div>
                            {takeCompareResult.expressive.dynamic_match_pct !== null && (
                              <div className="mono-num text-[var(--color-rh-bright)]">
                                Dynamics phrasing: {takeCompareResult.expressive.dynamic_match_pct.toFixed(0)}%
                              </div>
                            )}
                            {takeCompareResult.expressive.pedal_insights?.[0] && (
                              <div className="text-[var(--color-lh-bright)]">
                                {takeCompareResult.expressive.pedal_insights[0]}
                              </div>
                            )}
                          </div>
                        )}

                        {takeCompareResult.per_bar.length > 0 && (
                          <div className="max-h-[120px] overflow-y-auto space-y-1 pr-0.5">
                            {takeCompareResult.per_bar.slice(0, 24).map((b) => {
                              const barColor =
                                b.accuracy_pct >= 85
                                  ? "text-[var(--tone-good)]"
                                  : b.accuracy_pct >= 60
                                  ? "text-[var(--color-lh-bright)]"
                                  : "text-[var(--tone-bad)]";
                              return (
                                <button
                                  key={b.measure}
                                  type="button"
                                  onClick={() => {
                                    const m = currentSong.measures.find((x) => x.number === b.measure);
                                    if (m) seek(m.start_sec);
                                  }}
                                  className="w-full flex items-center justify-between px-2 py-1 rounded-sm key key-sm bg-[var(--fill)] hover:bg-[var(--fill-hover)] mono-num text-[11.5px] cursor-pointer"
                                  title="Click to jump to this bar"
                                >
                                  <span className="text-[var(--color-text-secondary)]">Bar {b.measure}</span>
                                  <span className="text-[var(--color-text-muted)]">
                                    {b.avg_drift_ms >= 0 ? `+${Math.round(b.avg_drift_ms)}` : Math.round(b.avg_drift_ms)}ms
                                  </span>
                                  <span className={`font-medium ${barColor}`}>{b.accuracy_pct.toFixed(0)}%</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="space-y-2 pt-2.5 border-t border-[var(--color-border-hairline)]">
              <div className="text-[12.5px] text-[var(--color-text-muted)]">Recent Sessions</div>
              {!practiceStats || practiceStats.recent.length === 0 ? (
                <p className="text-[13px] text-[var(--color-text-muted)] leading-relaxed py-2">
                  Play any piece for 15+ seconds to automatically log time, tempo, and accuracy.
                </p>
              ) : (
                practiceStats.recent.map((sess) => (
                  <div key={sess.id} className="px-3 py-2 rounded-md bg-[var(--fill)] border border-[var(--color-border-hairline)]">
                    <div className="truncate text-[13.5px] text-[var(--color-text-primary)]">{sess.song_title}</div>
                    <div className="flex items-center justify-between mt-0.5 mono-num text-[12px] text-[var(--color-text-muted)]">
                      <span>
                        {Math.max(1, Math.round(sess.duration_sec / 60))}m · {sess.speed_pct}%
                      </span>
                      {sess.accuracy_pct !== null && (
                        <span className="text-[var(--tone-good)]">{sess.accuracy_pct.toFixed(0)}%</span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
      </Glass>

      {/* Paste YouTube / Audio Link Modal (Friendly setup guidance for casual pianists) */}
      {urlDialogOpen && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          onClick={() => !urlSubmitting && setUrlDialogOpen(false)}
        >
          <div
            className="w-full max-w-[460px] surface-popover overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[var(--color-border-hairline)]">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[var(--color-lh-bright)]" />
                <span className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
                  Import from YouTube or Web Link
                </span>
              </div>
              <button
                onClick={() => !urlSubmitting && setUrlDialogOpen(false)}
                className="p-1 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitUrl} className="p-4 space-y-3.5">
              {urlPlugin && urlPlugin.status !== "ready" && (
                <div className="rounded-lg border border-[var(--color-lh)]/35 bg-[var(--color-lh)]/10 p-3 space-y-2">
                  <p className="text-[12.5px] text-[var(--color-text-primary)] leading-relaxed">
                    {urlPlugin.status === "needs_ffmpeg"
                      ? "FFmpeg is needed to decode YouTube & web audio. Click Install below to bundle it automatically, or download FFmpeg manually."
                      : "The YouTube & Web Link add-on (yt-dlp + bundled FFmpeg) isn't installed yet."}
                  </p>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={urlPlugin.install_status === "installing"}
                      onClick={() => void installPlugin("url_import")}
                      className="key key-sm surface-raised inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {urlPlugin.install_status === "installing" ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {urlPlugin.install_status === "installing" ? "Installing..." : "Install Add-On (~40 MB)"}
                    </button>
                    <a
                      href="https://ffmpeg.org/download.html"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[12px] text-[var(--color-rh-bright)] hover:underline"
                    >
                      ffmpeg.org <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-[12.5px] text-[var(--color-text-secondary)]">
                  Piano Recording URL
                </label>
                <input
                  type="url"
                  required
                  autoFocus
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full h-[38px] px-3 rounded-md bg-[var(--fill)] border border-[var(--color-border-hairline)] focus:border-[var(--color-border-strong)] text-[13.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12.5px] text-[var(--color-text-secondary)]">
                  Piece Title <span className="text-[var(--color-text-muted)]">(optional — auto-detected from video)</span>
                </label>
                <input
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  placeholder="e.g., Chopin Nocturne Op. 9 No. 2"
                  className="w-full h-[36px] px-3 rounded-md bg-[var(--fill)] border border-[var(--color-border-hairline)] focus:border-[var(--color-border-strong)] text-[13.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none"
                />
              </div>

              <div className="rounded-lg border border-[var(--color-border-hairline)] bg-[var(--fill)] px-3 py-2.5">
                <StudioSwitch
                  label="Isolate Piano from Full Mix"
                  description="Enable if this video has vocals, drums, or strings alongside the piano"
                  checked={transcribeOpts.isolate_piano}
                  onChange={(v) => setTranscribeOpts({ isolate_piano: v })}
                />
              </div>

              {urlError && (
                <p className="text-[12.5px] text-[var(--tone-bad)] bg-[var(--color-record)]/10 border border-[var(--color-record)]/30 rounded-md px-3 py-2">
                  {urlError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={urlSubmitting}
                  onClick={() => setUrlDialogOpen(false)}
                  className="px-3.5 h-[36px] rounded-md text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={urlSubmitting || !urlInput.trim()}
                  className="key surface-raised inline-flex items-center gap-2 px-4 h-[36px] rounded-md key bg-[var(--fill-strong)] hover:bg-[var(--fill-strong)] text-[13.5px] font-medium text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer"
                >
                  {urlSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {urlSubmitting ? "Starting..." : "Fetch & Transcribe"}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* PDF & Photo Sheet Scanner (OMR) Setup Modal (only shown when add-on isn't installed yet) */}
      {scanDialogOpen && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          onClick={() => setScanDialogOpen(false)}
        >
          <div
            className="w-full max-w-[440px] surface-popover overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[var(--color-border-hairline)]">
              <div className="flex items-center gap-2">
                <ScanLine className="w-4 h-4 text-[var(--tone-good)]" />
                <span className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
                  Scan Sheet Music (PDF / Photo)
                </span>
              </div>
              <button
                onClick={() => setScanDialogOpen(false)}
                className="p-1 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3.5">
              {(() => {
                const omrPlugin = plugins.find((p) => p.id === "omr_scanner");
                const ready = omrPlugin?.status === "ready";
                const installing = omrPlugin?.install_status === "installing";
                return (
                  <>
                    <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                      {ready
                        ? "Sheet scanner is ready! Choose a multi-page PDF or photo of piano sheet music to turn it into a playable Grand Staff."
                        : "To scan sheet music PDFs and photos locally, install the free PDF & Photo Sheet Scanner add-on (pypdfium2 + homr)."}
                    </p>
                    {!ready && (
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={installing}
                          onClick={() => void installPlugin("omr_scanner")}
                          className="key key-sm surface-raised inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          {installing ? "Installing..." : "Install Scanner Add-On (~220 MB)"}
                        </button>
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setScanDialogOpen(false)}
                        className="px-3.5 h-[36px] rounded-md text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!ready}
                        onClick={() => {
                          setScanDialogOpen(false);
                          scanInputRef.current?.click();
                        }}
                        className="key surface-raised inline-flex items-center gap-2 px-4 h-[36px] rounded-md key bg-[var(--fill-strong)] hover:bg-[var(--fill-strong)] text-[13.5px] font-medium text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer"
                      >
                        Choose PDF / Photo
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
