import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowUpCircle,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  Link2,
  Loader2,
  Merge,
  RefreshCw,
  Wand2,
} from "lucide-react";
import type { FollowMode, MeasureClefRule, MeasureSplitRule, StemModelId } from "../api/client";
import { masterClock } from "../audio/masterClock";
import { PIANO_TONES, type PianoToneId } from "../audio/pianoEngine";
import {
  ARRANGEMENT_MODES,
  computeSongDifficulty,
  RHYTHMIC_VARIATIONS,
  type ArrangementMode,
  type RhythmicVariationMode,
} from "../midi/songAnalytics";
import { midiToName } from "../midi/theory";
import {
  computeUncertainHandClusters,
  useStudioStore,
  type InspectorTab,
  type RollFxPreset,
  type ScoreFont,
} from "../store/studioStore";
import { MidiHardwarePanel } from "./MidiHardwarePanel";
import { MeasureOverridesSection, WrongNoteCleanupCard } from "./ScoreMeasureTools";
import { StudioSelect, StudioSlider, StudioSwitch } from "./ui/StudioControls";

const KEY_CHOICES = [
  "Auto",
  "C Major", "G Major", "D Major", "A Major", "E Major", "B Major", "F# Major",
  "F Major", "Bb Major", "Eb Major", "Ab Major", "Db Major",
  "A Minor", "E Minor", "B Minor", "F# Minor", "C# Minor", "G# Minor",
  "D Minor", "G Minor", "C Minor", "F Minor", "Bb Minor", "Eb Minor",
].map((k) => ({ value: k, label: k }));

export const RightInspector: React.FC = () => {
  const sfInputRef = useRef<HTMLInputElement>(null);
  const system = useStudioStore((s) => s.system);
  const plugins = useStudioStore((s) => s.plugins);
  const installPlugin = useStudioStore((s) => s.installPlugin);
  const appVersion = useStudioStore((s) => s.appVersion);
  const updateStatus = useStudioStore((s) => s.updateStatus);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const checkForUpdates = useStudioStore((s) => s.checkForUpdates);
  const setUpdateModalOpen = useStudioStore((s) => s.setUpdateModalOpen);
  const currentSong = useStudioStore((s) => s.currentSong);
  const inspectorTab = useStudioStore((s) => s.inspectorTab);
  const setInspectorTab = useStudioStore((s) => s.setInspectorTab);
  const scoreFont = useStudioStore((s) => s.scoreFont);
  const setScoreFont = useStudioStore((s) => s.setScoreFont);

  const crossfade = useStudioStore((s) => s.crossfade);
  const audioSyncOffsetMs = useStudioStore((s) => s.audioSyncOffsetMs);
  const audioSource = useStudioStore((s) => s.audioSource);
  const pianoTone = useStudioStore((s) => s.pianoTone);
  const customSoundFontName = useStudioStore((s) => s.customSoundFontName);
  const masterVolume = useStudioStore((s) => s.masterVolume);
  const rhEnabled = useStudioStore((s) => s.rhEnabled);
  const lhEnabled = useStudioStore((s) => s.lhEnabled);
  const rhVolume = useStudioStore((s) => s.rhVolume);
  const lhVolume = useStudioStore((s) => s.lhVolume);
  const transpose = useStudioStore((s) => s.transpose);
  const waitMode = useStudioStore((s) => s.waitMode);
  const waitHand = useStudioStore((s) => s.waitHand);
  const followMode = useStudioStore((s) => s.followMode);
  const followError = useStudioStore((s) => s.followError);
  const countInBars = useStudioStore((s) => s.countInBars);
  const autoRampEnabled = useStudioStore((s) => s.autoRampEnabled);
  const rhythmicVariation = useStudioStore((s) => s.rhythmicVariation);
  const arrangementMode = useStudioStore((s) => s.arrangementMode);
  const backwardsChain = useStudioStore((s) => s.backwardsChain);
  const showDifficultyHeatmap = useStudioStore((s) => s.showDifficultyHeatmap);
  const loopStart = useStudioStore((s) => s.loopStart);
  const loopEnd = useStudioStore((s) => s.loopEnd);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const hardware = useStudioStore((s) => s.hardware);
  const uncertainHandIdx = useStudioStore((s) => s.uncertainHandIdx);
  const memoryFadePct = useStudioStore((s) => s.memoryFadePct);
  const showPitchLabels = useStudioStore((s) => s.showPitchLabels);
  const rollFxPreset = useStudioStore((s) => s.rollFxPreset);
  const transcribeOpts = useStudioStore((s) => s.transcribeOpts);
  const busyMessage = useStudioStore((s) => s.busyMessage);

  const setCrossfade = useStudioStore((s) => s.setCrossfade);
  const setAudioSyncOffsetMs = useStudioStore((s) => s.setAudioSyncOffsetMs);
  const setAudioSource = useStudioStore((s) => s.setAudioSource);
  const setPianoTone = useStudioStore((s) => s.setPianoTone);
  const loadCustomSoundFont = useStudioStore((s) => s.loadCustomSoundFont);
  const setMasterVolume = useStudioStore((s) => s.setMasterVolume);
  const setHandState = useStudioStore((s) => s.setHandState);
  const setTranspose = useStudioStore((s) => s.setTranspose);
  const setWaitMode = useStudioStore((s) => s.setWaitMode);
  const setFollowMode = useStudioStore((s) => s.setFollowMode);
  const setCountInBars = useStudioStore((s) => s.setCountInBars);
  const setAutoRamp = useStudioStore((s) => s.setAutoRamp);
  const setRhythmicVariation = useStudioStore((s) => s.setRhythmicVariation);
  const setArrangementMode = useStudioStore((s) => s.setArrangementMode);
  const startBackwardsChain = useStudioStore((s) => s.startBackwardsChain);
  const stopBackwardsChain = useStudioStore((s) => s.stopBackwardsChain);
  const toggleDifficultyHeatmap = useStudioStore((s) => s.toggleDifficultyHeatmap);
  const autoGenerateBookmarks = useStudioStore((s) => s.autoGenerateBookmarks);
  const applyTappedBeatGrid = useStudioStore((s) => s.applyTappedBeatGrid);
  const togglePlay = useStudioStore((s) => s.togglePlay);
  const seek = useStudioStore((s) => s.seek);
  const updateHardware = useStudioStore((s) => s.updateHardware);
  const jumpToUncertainHand = useStudioStore((s) => s.jumpToUncertainHand);
  const confirmUncertainHandCluster = useStudioStore((s) => s.confirmUncertainHandCluster);
  const flipSelectedNoteHand = useStudioStore((s) => s.flipSelectedNoteHand);
  const autoJoinChoppedNotes = useStudioStore((s) => s.autoJoinChoppedNotes);
  const setMemoryFadePct = useStudioStore((s) => s.setMemoryFadePct);
  const togglePitchLabels = useStudioStore((s) => s.togglePitchLabels);
  const setRollFxPreset = useStudioStore((s) => s.setRollFxPreset);
  const setTranscribeOpts = useStudioStore((s) => s.setTranscribeOpts);
  const applyPedalSustainToCurrentSong = useStudioStore((s) => s.applyPedalSustainToCurrentSong);
  const reEngraveCurrent = useStudioStore((s) => s.reEngraveCurrent);

  const [scoreBpm, setScoreBpm] = useState<string>("");
  const [scoreKey, setScoreKey] = useState<string>("Auto");
  const [scoreTimeSig, setScoreTimeSig] = useState<string>("4/4");
  const [scoreQuant, setScoreQuant] = useState<string>("4");
  const [scoreSplit, setScoreSplit] = useState<number>(60);
  const [scoreChords, setScoreChords] = useState<boolean>(true);
  const [scoreFingerings, setScoreFingerings] = useState<boolean>(true);
  const [scoreDynamics, setScoreDynamics] = useState<boolean>(true);
  const [scoreRubato, setScoreRubato] = useState<boolean>(true);
  const [scoreAutoOttava, setScoreAutoOttava] = useState<boolean>(true);
  const [staff1Clef, setStaff1Clef] = useState<"G" | "F">("G");
  const [staff2Clef, setStaff2Clef] = useState<"auto" | "F" | "G">("auto");
  const [measureClefs, setMeasureClefs] = useState<MeasureClefRule[]>([]);
  const [measureSplitPoints, setMeasureSplitPoints] = useState<MeasureSplitRule[]>([]);
  const [handSize, setHandSize] = useState<"S" | "M" | "L">("M");
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const [sectionNotice, setSectionNotice] = useState<string | null>(null);
  const [tapGridActive, setTapGridActive] = useState(false);
  const [tappedBeats, setTappedBeats] = useState<number[]>([]);
  const [tapNotice, setTapNotice] = useState<string | null>(null);

  const difficulty = useMemo(
    () =>
      currentSong
        ? computeSongDifficulty(
            currentSong.notes,
            currentSong.measures,
            currentSong.bpm,
            currentSong.key_signature
          )
        : null,
    [currentSong?.id, currentSong?.notes, currentSong?.measures, currentSong?.bpm, currentSong?.key_signature]
  );

  // Capture beat taps on 'T' key while Tap-to-Fix Beat Grid mode is armed
  useEffect(() => {
    if (!tapGridActive) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key.toLowerCase() === "t") {
        e.preventDefault();
        const t = Math.round(masterClock.getTime() * 1000) / 1000;
        setTappedBeats((prev) => (prev.length && t - prev[prev.length - 1] < 0.14 ? prev : [...prev, t]));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tapGridActive]);

  const impliedTapBpm = useMemo(() => {
    if (tappedBeats.length < 2) return null;
    const diffs: number[] = [];
    for (let i = 1; i < tappedBeats.length; i++) {
      const d = tappedBeats[i] - tappedBeats[i - 1];
      if (d > 0.18 && d < 2.5) diffs.push(d);
    }
    if (!diffs.length) return null;
    const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    return Math.round(60 / avg);
  }, [tappedBeats]);

  const uncertainClusters = useMemo(
    () => (currentSong ? computeUncertainHandClusters(currentSong.notes, currentSong.measures) : []),
    [currentSong?.notes, currentSong?.measures]
  );
  const activeUncertain = uncertainClusters[uncertainHandIdx % Math.max(1, uncertainClusters.length)] ?? null;

  useEffect(() => {
    if (!currentSong) return;
    setScoreBpm(String(Math.round(currentSong.bpm)));
    setScoreKey(currentSong.key_signature);
    setScoreTimeSig(currentSong.time_signature);
    setScoreQuant(String(Number(currentSong.settings?.quantize_grid ?? 4)));
    setScoreSplit(Number(currentSong.settings?.split_point ?? 60));
    setScoreChords(Boolean(currentSong.settings?.show_chords ?? true));
    setScoreFingerings(Boolean(currentSong.settings?.show_fingerings ?? true));
    setScoreDynamics(Boolean(currentSong.settings?.show_dynamics ?? true));
    setScoreRubato(Boolean(currentSong.settings?.rubato_beat_track ?? false));
    setScoreAutoOttava(Boolean(currentSong.settings?.auto_ottava ?? true));
    const s1 = String(currentSong.settings?.staff1_clef ?? "G").toUpperCase();
    setStaff1Clef(s1 === "F" ? "F" : "G");
    const s2 = String(currentSong.settings?.staff2_clef ?? "auto").toLowerCase();
    setStaff2Clef(s2 === "f" ? "F" : s2 === "g" ? "G" : "auto");
    setMeasureClefs(
      Array.isArray(currentSong.settings?.measure_clefs)
        ? (currentSong.settings.measure_clefs as MeasureClefRule[])
        : []
    );
    setMeasureSplitPoints(
      Array.isArray(currentSong.settings?.measure_split_points)
        ? (currentSong.settings.measure_split_points as MeasureSplitRule[])
        : []
    );
    const hs = String(currentSong.settings?.hand_size ?? "M");
    setHandSize(hs === "S" || hs === "L" ? hs : "M");
  }, [currentSong?.id, currentSong?.key_signature, currentSong?.bpm, currentSong?.time_signature]);

  const engravedTranspose = Number(currentSong?.settings?.transpose ?? 0);
  const transposePendingScore = Boolean(currentSong && transpose !== engravedTranspose);

  const stemPlugin = plugins.find((p) => p.id === "stem_separator");

  const tabs: Array<{ id: InspectorTab; label: string }> = [
    { id: "mix", label: "Mix" },
    { id: "score", label: "Score" },
    { id: "midi", label: "MIDI" },
    { id: "ai", label: "AI" },
  ];

  return (
    <aside className="no-print flex flex-col w-full h-full bg-[var(--color-bg-panel)] overflow-hidden select-none">
      {/* Clean 4-Tab Progressive Disclosure Header: Mix | Score | MIDI | AI */}
      <div className="grid grid-cols-4 h-[45px] border-b border-[var(--color-border-hairline)] shrink-0">
        {tabs.map((t) => {
          const active = inspectorTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setInspectorTab(t.id)}
              className={`relative flex items-center justify-center text-[14px] font-medium transition-colors cursor-pointer ${
                active ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
              }`}
            >
              {t.label}
              {active && <span className="absolute bottom-0 left-3.5 right-3.5 h-[2px] bg-[#eceae4]" />}
            </button>
          );
        })}
      </div>

      {/* TAB 1: MIX & PRACTICE (Calm, Airy Default View) */}
      {inspectorTab === "mix" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Audio & Hand Balance */}
          <div className="space-y-4">
            {/* Piano Tone Selector + Custom .sf2/.sf3 Drop-In */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] text-[var(--color-text-secondary)] whitespace-nowrap shrink-0">Tone</span>
              <div className="flex items-center gap-1.5 flex-1 min-w-0 justify-end">
                <input
                  ref={sfInputRef}
                  type="file"
                  accept=".sf2,.sf3,.dls"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void loadCustomSoundFont(f);
                    e.target.value = "";
                  }}
                />
                <StudioSelect<PianoToneId>
                  value={pianoTone}
                  className="flex-1 min-w-0 max-w-[168px]"
                  options={[
                    ...PIANO_TONES.map((t) => ({ value: t.id, label: t.label })),
                    ...(customSoundFontName ? [{ value: "custom" as const, label: customSoundFontName }] : []),
                  ]}
                  onChange={setPianoTone}
                />
                <button
                  onClick={() => sfInputRef.current?.click()}
                  className="surface-raised flex items-center justify-center w-[32px] h-[32px] rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer shrink-0"
                  title="Load custom .sf2 / .sf3 SoundFont"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {currentSong?.has_audio && currentSong?.has_piano_stem && (
              <div className="space-y-1.5">
                <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Original Source</span>
                <div className="surface-recessed grid grid-cols-2 p-[3px] rounded-md">
                  <button
                    onClick={() => setAudioSource("mix")}
                    className={`py-1.5 rounded-[4px] text-[12.5px] font-medium cursor-pointer transition-colors ${
                      audioSource === "mix"
                        ? "bg-[#2a2a30] text-[var(--color-text-primary)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    Full Mix
                  </button>
                  <button
                    onClick={() => setAudioSource("piano")}
                    className={`py-1.5 rounded-[4px] text-[12.5px] font-medium cursor-pointer transition-colors ${
                      audioSource === "piano"
                        ? "bg-[#2a2a30] text-[var(--color-text-primary)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    Piano Stem
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex justify-between text-[13.5px]">
                <button
                  type="button"
                  disabled={!currentSong?.has_audio}
                  onClick={() => setCrossfade(0)}
                  className={`cursor-pointer disabled:cursor-default transition-colors ${
                    crossfade < 0.5
                      ? "text-[var(--color-text-primary)] font-medium"
                      : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                  }`}
                  title="Switch to 100% original audio"
                >
                  {currentSong?.has_piano_stem
                    ? audioSource === "piano"
                      ? "Piano Stem"
                      : "Full Mix"
                    : "Original"}
                </button>
                <button
                  type="button"
                  disabled={!currentSong?.has_audio}
                  onClick={() => setCrossfade(1)}
                  className={`cursor-pointer disabled:cursor-default transition-colors ${
                    crossfade >= 0.5
                      ? "text-[var(--color-text-primary)] font-medium"
                      : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                  }`}
                  title="Switch to 100% Grand Piano"
                >
                  Grand Piano
                </button>
              </div>
              <StudioSlider
                min={0}
                max={1}
                step={0.05}
                defaultValue={1.0}
                disabled={!currentSong?.has_audio}
                value={currentSong?.has_audio ? crossfade : 1}
                onChange={setCrossfade}
                className="w-full"
                title="Click Original or Grand Piano to solo, or drag to blend"
              />
            </div>

            {currentSong?.has_audio && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-[var(--color-text-secondary)]">Audio Sync Trim</span>
                  <button
                    type="button"
                    onClick={() => setAudioSyncOffsetMs(0)}
                    className="mono-num text-[12px] text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
                    title="Click to reset audio sync offset to 0 ms"
                  >
                    {audioSyncOffsetMs > 0 ? `+${audioSyncOffsetMs}` : audioSyncOffsetMs} ms
                  </button>
                </div>
                <StudioSlider
                  min={-150}
                  max={150}
                  step={5}
                  defaultValue={0}
                  value={audioSyncOffsetMs}
                  onChange={setAudioSyncOffsetMs}
                  className="w-full"
                  title="Fine-tune original audio alignment against notes (useful for Bluetooth headphones or delayed recordings)"
                />
              </div>
            )}

            {/* Right Hand (click label/dot to mute/unmute) */}
            <div className={`space-y-2 transition-opacity ${rhEnabled ? "opacity-100" : "opacity-45"}`}>
              <div className="flex items-center justify-between text-[13.5px]">
                <button
                  onClick={() => setHandState("R", !rhEnabled)}
                  className="flex items-center gap-2 text-[var(--color-text-primary)] hover:text-white cursor-pointer"
                  title="Click to mute/unmute Right Hand [R]"
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full transition-opacity ${
                      rhEnabled ? "bg-[var(--color-rh)]" : "bg-[var(--color-text-muted)]"
                    }`}
                  />
                  Right Hand
                </button>
                <span className="mono-num text-[13px] text-[var(--color-text-secondary)]">
                  {rhEnabled ? `${Math.round(rhVolume * 100)}%` : "Muted"}
                </span>
              </div>
              <StudioSlider
                min={0}
                max={1}
                step={0.05}
                defaultValue={1.0}
                value={rhVolume}
                onChange={(v) => setHandState("R", true, v)}
                className="w-full"
                title="Right Hand level"
              />
            </div>

            {/* Left Hand (click label/dot to mute/unmute) */}
            <div className={`space-y-2 transition-opacity ${lhEnabled ? "opacity-100" : "opacity-45"}`}>
              <div className="flex items-center justify-between text-[13.5px]">
                <button
                  onClick={() => setHandState("L", !lhEnabled)}
                  className="flex items-center gap-2 text-[var(--color-text-primary)] hover:text-white cursor-pointer"
                  title="Click to mute/unmute Left Hand [L]"
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full transition-opacity ${
                      lhEnabled ? "bg-[var(--color-lh)]" : "bg-[var(--color-text-muted)]"
                    }`}
                  />
                  Left Hand
                </button>
                <span className="mono-num text-[13px] text-[var(--color-text-secondary)]">
                  {lhEnabled ? `${Math.round(lhVolume * 100)}%` : "Muted"}
                </span>
              </div>
              <StudioSlider
                min={0}
                max={1}
                step={0.05}
                defaultValue={0.9}
                value={lhVolume}
                onChange={(v) => setHandState("L", true, v)}
                className="w-full"
                title="Left Hand level"
              />
            </div>

            {/* Master */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Master</span>
                <span className="mono-num text-[13px] text-[var(--color-text-secondary)]">
                  {Math.round(masterVolume * 100)}%
                </span>
              </div>
              <StudioSlider
                min={0}
                max={1}
                step={0.05}
                defaultValue={0.95}
                value={masterVolume}
                onChange={setMasterVolume}
                className="w-full"
                title="Master volume"
              />
            </div>

            {/* Transpose Stepper */}
            <div className="flex items-center justify-between pt-1">
              <span className="text-[13.5px] text-[var(--color-text-secondary)]">Transpose</span>
              <div
                onDoubleClick={() => setTranspose(0)}
                className="surface-recessed flex items-center h-[30px] px-2 rounded-md gap-1.5"
                title="Transpose semitones · Double-click to reset"
              >
                <button
                  onClick={() => setTranspose(transpose - 1)}
                  className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                >
                  −
                </button>
                <span className="mono-num text-[13px] text-[var(--color-text-primary)] whitespace-nowrap min-w-[46px] text-center">
                  {transpose > 0 ? `+${transpose}` : transpose} st
                </span>
                <button
                  onClick={() => setTranspose(transpose + 1)}
                  className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>
          </div>

          <div className="h-px bg-[var(--color-border-hairline)]" />

          {/* Practice Section */}
          <div className="space-y-4">
            <div className="text-[15.5px] font-medium text-[var(--color-text-primary)]">Practice</div>

            <div className="space-y-2.5">
              <StudioSwitch label="Wait Mode" checked={waitMode} onChange={(v) => setWaitMode(v)} disabled={!currentSong} />
              {waitMode && (
                <div className="flex items-center justify-between text-[13px] pl-0.5">
                  <span className="text-[var(--color-text-muted)]">Wait for hand</span>
                  <div className="surface-recessed flex p-[2px] rounded-md">
                    {(
                      [
                        { id: "both", label: "Both" },
                        { id: "R", label: "RH" },
                        { id: "L", label: "LH" },
                      ] as const
                    ).map((h) => (
                      <button
                        key={h.id}
                        onClick={() => setWaitMode(true, h.id)}
                        className={`px-2.5 py-0.5 rounded-[4px] text-[12.5px] cursor-pointer transition-colors ${
                          waitHand === h.id ? "bg-[#2c2c32] text-white font-medium" : "text-[var(--color-text-muted)]"
                        }`}
                      >
                        {h.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Hands-Free Score Following (mutually exclusive with Wait Mode) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[14px]">
                <span className="text-[var(--color-text-primary)]">Follow Mode</span>
                <div className="surface-recessed flex p-[2px] rounded-md">
                  {(
                    [
                      { id: "off", label: "Off" },
                      { id: "midi", label: "MIDI" },
                      { id: "mic", label: "Mic" },
                    ] as ReadonlyArray<{ id: FollowMode; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      disabled={!currentSong}
                      onClick={() => void setFollowMode(m.id)}
                      className={`px-2.5 py-0.5 rounded-[4px] text-[12.5px] cursor-pointer transition-colors disabled:opacity-40 ${
                        followMode === m.id
                          ? m.id === "off"
                            ? "bg-[#2c2c32] text-white font-medium"
                            : "bg-[var(--color-midi-hit)]/22 text-[var(--color-midi-hit)] font-medium"
                          : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                Play freely with rubato — auto-scrolls the score bar by bar.
              </p>
              {followError && (
                <p className="text-[11.5px] text-[var(--color-midi-miss)] leading-snug">{followError}</p>
              )}
            </div>

            {/* Count-In Bars */}
            <div className="flex items-center justify-between text-[14px]">
              <span className="text-[var(--color-text-primary)]">Count-In</span>
              <div className="surface-recessed flex p-[2px] rounded-md">
                {([0, 1, 2] as const).map((b) => (
                  <button
                    key={b}
                    onClick={() => setCountInBars(b)}
                    className={`px-2.5 py-0.5 rounded-[4px] mono-num text-[12.5px] cursor-pointer transition-colors ${
                      countInBars === b ? "bg-[#2c2c32] text-white font-medium" : "text-[var(--color-text-muted)]"
                    }`}
                  >
                    {b === 0 ? "Off" : `${b}b`}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <StudioSwitch label="Auto Tempo Ramp" checked={autoRampEnabled} onChange={(v) => setAutoRamp(v)} />
              {autoRampEnabled && (
                <div className="pl-2.5 border-l border-[var(--color-border-hairline)]">
                  <StudioSwitch
                    label="Clean Rounds Only"
                    description="Only bumps tempo when a loop pass has ≤1 miss"
                    checked={hardware.cleanAutoRampOnly}
                    onChange={(v) => void updateHardware({ cleanAutoRampOnly: v })}
                  />
                </div>
              )}
            </div>

            {/* Easy Piano Auto-Simplification (Non-Destructive Arrangement Switch) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[13.5px]">
                <span className="text-[var(--color-text-primary)]">Arrangement</span>
                <StudioSelect<ArrangementMode>
                  value={arrangementMode}
                  disabled={!currentSong}
                  className="w-[126px]"
                  options={ARRANGEMENT_MODES.map((a) => ({ value: a.id, label: a.label }))}
                  onChange={setArrangementMode}
                />
              </div>
              {arrangementMode !== "original" && (
                <p className="text-[11.5px] text-[var(--color-rh)] leading-snug">
                  {ARRANGEMENT_MODES.find((a) => a.id === arrangementMode)?.hint}
                </p>
              )}
            </div>

            {/* Rhythmic Variation Conservatory Drill */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[13.5px]">
                <span className="text-[var(--color-text-primary)]">Rhythm Drill</span>
                <StudioSelect<RhythmicVariationMode>
                  value={rhythmicVariation}
                  disabled={!currentSong}
                  className="w-[126px]"
                  options={RHYTHMIC_VARIATIONS.map((r) => ({ value: r.id, label: r.label }))}
                  onChange={setRhythmicVariation}
                />
              </div>
              {rhythmicVariation !== "straight" && (
                <p className="text-[11.5px] text-[var(--color-lh)] leading-snug">
                  {RHYTHMIC_VARIATIONS.find((r) => r.id === rhythmicVariation)?.hint}
                </p>
              )}
            </div>

            {/* Backwards Chaining Quick Launcher */}
            {currentSong && currentSong.measures.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  if (backwardsChain?.active) {
                    stopBackwardsChain();
                    return;
                  }
                  const ms = currentSong.measures;
                  const bA =
                    ms.find((m) => loopStart >= m.start_sec - 0.05 && loopStart < m.end_sec)?.number ?? 1;
                  const bB =
                    ms.find((m) => loopEnd > m.start_sec && loopEnd <= m.end_sec + 0.05)?.number ??
                    Math.min(ms.length, bA + 3);
                  startBackwardsChain(bA, Math.max(bA + 1, bB));
                }}
                className={`w-full flex items-center justify-center gap-1.5 h-[32px] rounded-md text-[12.5px] font-medium cursor-pointer transition-colors ${
                  backwardsChain?.active
                    ? "bg-[var(--color-lh)]/20 border border-[var(--color-lh)]/45 text-[var(--color-lh)]"
                    : "surface-recessed text-[var(--color-text-secondary)] hover:text-white hover:bg-[var(--color-bg-hover)]"
                }`}
                title="Master the final bar of your loop first, then auto-expand 1 bar earlier on each clean pass"
              >
                <Link2 className="w-3.5 h-3.5" />
                {backwardsChain?.active
                  ? `Stop Chain (Bar ${backwardsChain.currentStartBar}–${backwardsChain.targetEndBar})`
                  : "Backwards Chain Loop"}
              </button>
            )}

            <StudioSwitch label="Key Labels" checked={showPitchLabels} onChange={() => togglePitchLabels()} />

            {/* Falling-Notes Visual FX Intensity */}
            <div className="flex items-center justify-between text-[14px]">
              <span className="text-[var(--color-text-primary)]">Visual FX</span>
              <div className="surface-recessed flex p-[2px] rounded-md">
                {(
                  [
                    { id: "cinema", label: "Cinema" },
                    { id: "studio", label: "Studio" },
                    { id: "minimal", label: "Clean" },
                  ] as ReadonlyArray<{ id: RollFxPreset; label: string }>
                ).map((fx) => (
                  <button
                    key={fx.id}
                    onClick={() => setRollFxPreset(fx.id)}
                    className={`px-2 py-0.5 rounded-[4px] text-[12px] cursor-pointer transition-colors ${
                      rollFxPreset === fx.id
                        ? "bg-[#2c2c32] text-white font-medium"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    {fx.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Memory Fade Memorization Drill */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Memory Fade</span>
                <span className="mono-num text-[13px] text-[var(--color-text-muted)]">
                  {memoryFadePct === 0 ? "Off" : `${memoryFadePct}%`}
                </span>
              </div>
              <StudioSlider
                min={0}
                max={100}
                step={25}
                defaultValue={0}
                value={memoryFadePct}
                onChange={setMemoryFadePct}
                disabled={!currentSong}
                className="w-full"
                title="Hides measures on the score to test memorization (hover a bar to peek)"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SCORE ENGRAVING */}
      {inspectorTab === "score" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] text-[var(--color-text-muted)] mb-1.5">Tempo (BPM)</label>
              <input
                type="number"
                min={30}
                max={240}
                value={scoreBpm}
                onChange={(e) => setScoreBpm(e.target.value)}
                disabled={!currentSong}
                className="w-full h-[32px] px-2.5 rounded-md bg-[var(--color-bg-canvas)] border border-[var(--color-border-hairline)] focus:border-white/25 mono-num text-[14px] text-[var(--color-text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="block text-[12.5px] text-[var(--color-text-muted)] mb-1.5">Time Signature</label>
              <StudioSelect
                value={scoreTimeSig}
                disabled={!currentSong}
                mono
                className="w-full"
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "4/4", label: "4/4" },
                  { value: "3/4", label: "3/4" },
                  { value: "6/8", label: "6/8" },
                  { value: "2/4", label: "2/4" },
                ]}
                onChange={setScoreTimeSig}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] text-[var(--color-text-muted)] mb-1.5">Key Signature</label>
              <StudioSelect value={scoreKey} disabled={!currentSong} className="w-full" options={KEY_CHOICES} onChange={setScoreKey} />
            </div>
            <div>
              <label className="block text-[12.5px] text-[var(--color-text-muted)] mb-1.5">Quantize Grid</label>
              <StudioSelect
                value={scoreQuant}
                disabled={!currentSong}
                className="w-full"
                options={[
                  { value: "2", label: "1/8 (Clean)" },
                  { value: "4", label: "1/16 (Detail)" },
                  { value: "8", label: "1/32 (Fine)" },
                  { value: "16", label: "1/64 (Ultra)" },
                ]}
                onChange={setScoreQuant}
              />
            </div>
          </div>

          {/* Score Transpose (synced with Mix Transpose; Re-Engrave updates sheet & key signature) */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[13.5px] text-[var(--color-text-secondary)]">Transpose</span>
              {transposePendingScore && (
                <span
                  className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--color-lh)]/18 text-[var(--color-lh)] font-medium"
                  title="Click Re-Engrave Score to apply this transposition to the sheet music"
                >
                  Re-Engrave
                </span>
              )}
            </div>
            <div
              onDoubleClick={() => setTranspose(0)}
              className="surface-recessed flex items-center h-[30px] px-2 rounded-md gap-1.5"
              title="Transpose semitones · Click Re-Engrave Score to transpose sheet music & key · Double-click to reset"
            >
              <button
                type="button"
                disabled={!currentSong}
                onClick={() => setTranspose(transpose - 1)}
                className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer disabled:opacity-40"
              >
                −
              </button>
              <span className="mono-num text-[13px] text-[var(--color-text-primary)] whitespace-nowrap min-w-[46px] text-center">
                {transpose > 0 ? `+${transpose}` : transpose} st
              </span>
              <button
                type="button"
                disabled={!currentSong}
                onClick={() => setTranspose(transpose + 1)}
                className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[13.5px] text-[var(--color-text-secondary)] whitespace-nowrap">Engraving Font</span>
            <StudioSelect<ScoreFont>
              value={scoreFont}
              className="w-[126px]"
              options={[
                { value: "Leland", label: "Leland" },
                { value: "Bravura", label: "Bravura" },
                { value: "Petaluma", label: "Petaluma" },
              ]}
              onChange={setScoreFont}
            />
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-[13.5px]">
              <span className="text-[var(--color-text-secondary)]">Hand Split Anchor</span>
              <span className="mono-num text-[var(--color-text-primary)]">{midiToName(scoreSplit)}</span>
            </div>
            <StudioSlider
              min={48}
              max={72}
              step={1}
              defaultValue={60}
              value={scoreSplit}
              onChange={setScoreSplit}
              disabled={!currentSong}
              className="w-full"
              title="Middle C hand-split anchor"
            />
          </div>

          <div className="h-px bg-[var(--color-border-hairline)]" />

          <div className="space-y-3.5">
            <StudioSwitch
              label="Rubato Beat-Track"
              description="Adapts barlines to natural tempo rubato"
              checked={scoreRubato}
              onChange={setScoreRubato}
              disabled={!currentSong}
            />
            <StudioSwitch
              label="Auto 8va / 15ma Lines"
              description="Uses 8va, 8vb, 15ma, 15mb for extreme notes"
              checked={scoreAutoOttava}
              onChange={setScoreAutoOttava}
              disabled={!currentSong}
            />
            <StudioSwitch label="Chord Symbols" checked={scoreChords} onChange={setScoreChords} disabled={!currentSong} />
            <StudioSwitch label="Dynamics & Pedal" checked={scoreDynamics} onChange={setScoreDynamics} disabled={!currentSong} />
            <StudioSwitch label="Auto Fingerings (1–5)" checked={scoreFingerings} onChange={setScoreFingerings} disabled={!currentSong} />

            {scoreFingerings && (
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-muted)]">Hand Span</span>
                <div className="surface-recessed flex p-[2px] rounded-md">
                  {(["S", "M", "L"] as const).map((sz) => (
                    <button
                      key={sz}
                      onClick={() => setHandSize(sz)}
                      className={`w-8 py-0.5 rounded-[4px] mono-num text-[12.5px] cursor-pointer ${
                        handSize === sz ? "bg-[#2c2c32] text-white font-semibold" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Per-Measure Manual Split Points & Permanent/Temporary Clefs */}
          <MeasureOverridesSection
            song={currentSong}
            measureSplits={measureSplitPoints}
            onChangeMeasureSplits={setMeasureSplitPoints}
            staff1Clef={staff1Clef}
            onChangeStaff1Clef={setStaff1Clef}
            staff2Clef={staff2Clef}
            onChangeStaff2Clef={setStaff2Clef}
            measureClefs={measureClefs}
            onChangeMeasureClefs={setMeasureClefs}
          />

          <button
            disabled={!currentSong || Boolean(busyMessage)}
            onClick={() =>
              void reEngraveCurrent({
                bpm: Number(scoreBpm) || null,
                key_signature: scoreKey === "Auto" ? null : scoreKey,
                time_signature: scoreTimeSig,
                quantize_grid: Number(scoreQuant),
                split_point: scoreSplit,
                show_chords: scoreChords,
                show_fingerings: scoreFingerings,
                show_dynamics: scoreDynamics,
                hand_size: handSize,
                rubato_beat_track: scoreRubato,
                transpose,
                auto_ottava: scoreAutoOttava,
                staff1_clef: staff1Clef,
                staff2_clef: staff2Clef,
                measure_clefs: measureClefs,
                measure_split_points: measureSplitPoints,
              })
            }
            className={`surface-raised w-full flex items-center justify-center gap-2 h-[38px] rounded-md hover:bg-[var(--color-bg-hover)] text-[14px] font-medium text-[var(--color-text-primary)] disabled:opacity-35 cursor-pointer transition-colors ${
              transposePendingScore ? "border border-[var(--color-lh)]/55" : ""
            }`}
          >
            <RefreshCw className={`w-4 h-4 ${busyMessage ? "animate-spin" : ""}`} />
            {busyMessage ?? "Re-Engrave Score"}
          </button>

          {/* Per-Measure Wrong / Ghost-Note Auto Cleanup (Deactivate or Delete) */}
          {currentSong && <WrongNoteCleanupCard song={currentSong} />}

          {/* Confidence-Guided Uncertain Hands Review Stepper */}
          {currentSong && uncertainClusters.length > 0 && activeUncertain && (
            <div className="rounded-md border border-[var(--color-lh)]/35 bg-[var(--color-bg-canvas)]/80 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  Review Uncertain Hands
                </span>
                <span className="mono-num text-[11.5px] text-[var(--color-lh)]">
                  {(uncertainHandIdx % uncertainClusters.length) + 1} / {uncertainClusters.length}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                {activeUncertain.measure ? `Bar ${activeUncertain.measure}` : `${activeUncertain.startSec.toFixed(1)}s`} ·{" "}
                {activeUncertain.noteIds.length} note{activeUncertain.noteIds.length === 1 ? "" : "s"} (
                {Math.round(activeUncertain.minConfidence * 100)}% conf)
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                <button
                  type="button"
                  onClick={() => jumpToUncertainHand(uncertainHandIdx - 1, true)}
                  className="surface-raised flex items-center justify-center h-[28px] rounded text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
                  title="Previous uncertain passage"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    jumpToUncertainHand(uncertainHandIdx, true);
                    void flipSelectedNoteHand();
                  }}
                  className="surface-raised flex items-center justify-center gap-1 h-[28px] rounded text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
                  title="Flip selected passage hands [H]"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  Flip
                </button>
                <button
                  type="button"
                  onClick={() => void confirmUncertainHandCluster(activeUncertain.noteIds)}
                  className="surface-raised flex items-center justify-center gap-1 h-[28px] rounded text-[11.5px] text-[var(--color-midi-hit)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
                  title="Confirm hand assignment"
                >
                  <Check className="w-3 h-3" />
                  OK
                </button>
                <button
                  type="button"
                  onClick={() => jumpToUncertainHand(uncertainHandIdx + 1, true)}
                  className="surface-raised flex items-center justify-center h-[28px] rounded text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
                  title="Next uncertain passage"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Difficulty Grade Card + Heatmap Toggle */}
          {currentSong && difficulty && (
            <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--color-bg-canvas)]/75 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  <Gauge className="w-3.5 h-3.5 text-[var(--color-lh)]" />
                  Difficulty Estimate
                </span>
                <span className="mono-num text-[12px] font-semibold text-[#eceae4]">
                  Henle {difficulty.henle}/9 · {difficulty.abrsm}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)] mono-num">
                <span>{difficulty.factors.densityNps} notes/s · span {difficulty.factors.maxHandSpan}st</span>
                {difficulty.peakBar && (
                  <button
                    type="button"
                    onClick={() => {
                      const m = currentSong.measures.find((x) => x.number === difficulty.peakBar);
                      if (m) seek(m.start_sec);
                    }}
                    className="text-[var(--color-lh)] hover:underline cursor-pointer"
                    title="Jump to hardest measure"
                  >
                    Peak: Bar {difficulty.peakBar}
                  </button>
                )}
              </div>
              <StudioSwitch
                label="Difficulty Heatmap"
                description="Color-codes hardest bars along top of scrubber"
                checked={showDifficultyHeatmap}
                onChange={toggleDifficultyHeatmap}
              />
            </div>
          )}

          {/* Tap-to-Fix Rubato Beat Grid (Non-Destructive) */}
          {currentSong && (
            <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--color-bg-canvas)]/75 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)]">
                  <Wand2 className="w-3.5 h-3.5 text-[var(--color-rh)]" />
                  Tap-to-Fix Beat Grid
                </span>
                {tapGridActive && (
                  <span className="mono-num text-[11.5px] text-[var(--color-midi-hit)]">
                    {tappedBeats.length} taps{impliedTapBpm ? ` · ~${impliedTapBpm} BPM` : ""}
                  </span>
                )}
              </div>
              {!tapGridActive ? (
                <button
                  type="button"
                  onClick={() => {
                    setTappedBeats([]);
                    setTapNotice(null);
                    setTapGridActive(true);
                    if (!isPlaying) togglePlay();
                  }}
                  className="surface-recessed w-full h-[30px] rounded text-[12px] text-[var(--color-text-secondary)] hover:text-white hover:bg-[var(--color-bg-hover)] cursor-pointer"
                >
                  Tap Beats to Realign Barlines
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-[var(--color-text-muted)] leading-snug">
                    Press <strong className="text-white">T</strong> or click Tap on every beat while listening. Snaps cleanly to note onsets.
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const t = Math.round(masterClock.getTime() * 1000) / 1000;
                        setTappedBeats((prev) =>
                          prev.length && t - prev[prev.length - 1] < 0.14 ? prev : [...prev, t]
                        );
                      }}
                      className="h-[30px] rounded bg-[#eceae4] hover:bg-white text-[#141416] text-[12px] font-semibold cursor-pointer"
                    >
                      Tap (T)
                    </button>
                    <button
                      type="button"
                      disabled={tappedBeats.length < 4 || Boolean(busyMessage)}
                      onClick={() => {
                        const taps = [...tappedBeats];
                        setTapGridActive(false);
                        void applyTappedBeatGrid(taps, scoreTimeSig, true).then(() => {
                          setTapNotice(`Applied ${taps.length}-beat custom grid.`);
                          window.setTimeout(() => setTapNotice(null), 4000);
                        });
                      }}
                      className="surface-raised h-[30px] rounded text-[12px] font-medium text-[var(--color-midi-hit)] disabled:opacity-40 cursor-pointer"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTapGridActive(false);
                        setTappedBeats([]);
                      }}
                      className="surface-recessed h-[30px] rounded text-[12px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {tapNotice && <p className="text-[11px] text-[var(--color-midi-hit)]">{tapNotice}</p>}
            </div>
          )}

          {/* Auto-Detect Song Structure (Auto-Bookmarks) & Join Chopped Notes */}
          {currentSong && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  void autoGenerateBookmarks().then((n) => {
                    setSectionNotice(
                      n > 0 ? `Detected ${n} structural section bookmark${n === 1 ? "" : "s"}.` : "Sections already marked."
                    );
                    window.setTimeout(() => setSectionNotice(null), 3500);
                  });
                }}
                className="surface-recessed w-full flex items-center justify-center gap-1.5 h-[32px] rounded-md hover:bg-[var(--color-bg-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-white cursor-pointer transition-colors"
                title="Detects Intro, Section A/B, and Coda via chroma self-similarity"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                Auto-Detect Sections
              </button>
              {sectionNotice && <p className="text-[11.5px] text-[var(--color-text-muted)] text-center">{sectionNotice}</p>}

              <button
                type="button"
                onClick={() => {
                  void autoJoinChoppedNotes().then((n) => {
                    setJoinNotice(n > 0 ? `Joined ${n} chopped note fragment${n === 1 ? "" : "s"}.` : "No chopped notes found.");
                    window.setTimeout(() => setJoinNotice(null), 3500);
                  });
                }}
                className="surface-recessed w-full flex items-center justify-center gap-1.5 h-[32px] rounded-md hover:bg-[var(--color-bg-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-white cursor-pointer transition-colors"
                title="Merges tiny same-pitch gaps (<45ms) caused by transcription splits"
              >
                <Merge className="w-3.5 h-3.5" />
                Join Chopped Notes
              </button>
              {joinNotice && <p className="text-[11.5px] text-[var(--color-text-muted)] text-center">{joinNotice}</p>}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MIDI & HARDWARE ERGONOMICS */}
      {inspectorTab === "midi" && <MidiHardwarePanel />}

      {/* TAB 3: RESONA-AMT V1.0 TRANSCRIPTION */}
      {inspectorTab === "ai" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          <div>
            <div className="text-[15px] font-medium text-[var(--color-text-primary)]">Resona-AMT V1.0</div>
            <p className="text-[13px] text-[var(--color-text-muted)] mt-1 leading-relaxed">
              {system?.gpu_name ?? "Local CPU"} · Settings apply to your next imported audio recording.
            </p>
          </div>

          <div className="space-y-2">
            <span className="block text-[13px] text-[var(--color-text-secondary)]">Transcription Mode</span>
            <div className="surface-recessed grid grid-cols-2 p-[3px] rounded-md">
              <button
                onClick={() => setTranscribeOpts({ tta: false })}
                className={`py-2 rounded-[4px] text-[13px] font-medium cursor-pointer transition-colors ${
                  !transcribeOpts.tta ? "bg-[#2a2a30] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
                }`}
              >
                Fast (1-pass)
              </button>
              <button
                onClick={() => setTranscribeOpts({ tta: true })}
                className={`py-2 rounded-[4px] text-[13px] font-medium cursor-pointer transition-colors ${
                  transcribeOpts.tta ? "bg-[#2a2a30] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
                }`}
              >
                Studio (3× TTA)
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-[13.5px]">
              <span className="text-[var(--color-text-secondary)]">Note Sensitivity</span>
              <span className="mono-num text-[var(--color-text-primary)]">
                {transcribeOpts.note_bias >= 0 ? `+${transcribeOpts.note_bias.toFixed(1)}` : transcribeOpts.note_bias.toFixed(1)}
              </span>
            </div>
            <StudioSlider
              min={-1.0}
              max={3.0}
              step={0.1}
              defaultValue={1.2}
              value={transcribeOpts.note_bias}
              onChange={(v) => setTranscribeOpts({ note_bias: v })}
              className="w-full"
              title="Calibrated V1.0 default is +1.2"
            />
          </div>

          <StudioSwitch
            label="Rubato Beat-Track"
            description="Tracks real pianist tempo changes for cleaner barlines"
            checked={transcribeOpts.rubato_beat_track}
            onChange={(v) => setTranscribeOpts({ rubato_beat_track: v })}
          />

          <div className="space-y-2.5">
            <StudioSwitch
              label="Isolate Piano from Full Mix"
              description="Separates piano out of pop, anime, or band tracks before transcribing"
              checked={transcribeOpts.isolate_piano}
              onChange={(v) => setTranscribeOpts({ isolate_piano: v })}
            />

            {transcribeOpts.isolate_piano && (
              <div className="space-y-2 pl-2.5 border-l border-[var(--color-border-hairline)]">
                <div className="space-y-1.5">
                  <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Stem Model</span>
                  <StudioSelect<StemModelId>
                    value={transcribeOpts.stem_model}
                    className="w-full"
                    options={[
                      { value: "bs_roformer_sw", label: "BS-RoFormer SW (Best)" },
                      { value: "htdemucs_6s", label: "HTDemucs 6s (Fast)" },
                    ]}
                    onChange={(v) => setTranscribeOpts({ stem_model: v })}
                  />
                </div>
                {stemPlugin && stemPlugin.status !== "ready" && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-lh)]/35 bg-[var(--color-lh)]/10 px-2.5 py-2">
                    <span className="text-[11.5px] text-[var(--color-text-primary)] leading-snug">
                      Add-on required (~350 MB)
                    </span>
                    <button
                      type="button"
                      disabled={stemPlugin.install_status === "installing"}
                      onClick={() => void installPlugin("stem_separator")}
                      className="surface-raised inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      {stemPlugin.install_status === "installing" ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Download className="w-3 h-3" />
                      )}
                      {stemPlugin.install_status === "installing" ? "Installing" : "Install"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <StudioSwitch
              label="Extend Notes by Pedal"
              description="Extends note durations using predicted CC64 sustain"
              checked={transcribeOpts.extend_pedal}
              onChange={(v) => setTranscribeOpts({ extend_pedal: v })}
            />
            {currentSong &&
              (currentSong.pedals?.length ?? 0) > 0 &&
              !currentSong.settings?.extend_pedal && (
                <button
                  type="button"
                  disabled={Boolean(busyMessage)}
                  onClick={() => void applyPedalSustainToCurrentSong()}
                  className="surface-raised w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  Apply Sustain Pedal to Current Song
                </button>
              )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[13.5px] text-[var(--color-text-secondary)]">Device</span>
            <StudioSelect<"cuda" | "cpu">
              value={transcribeOpts.device}
              className="w-[146px]"
              options={
                system?.cuda_available
                  ? [
                      { value: "cuda", label: "NVIDIA GPU" },
                      { value: "cpu", label: "CPU" },
                    ]
                  : [{ value: "cpu", label: "CPU" }]
              }
              onChange={(v) => setTranscribeOpts({ device: v })}
            />
          </div>

          {plugins.length > 0 && (
            <>
              <div className="h-px bg-[var(--color-border-hairline)]" />
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                    Local Add-Ons
                  </span>
                  <span className="text-[11.5px] text-[var(--color-text-muted)]">100% offline</span>
                </div>
                <div className="space-y-2">
                  {plugins.map((p) => {
                    const installing = p.install_status === "installing";
                    const dotColor =
                      p.status === "ready"
                        ? "bg-[var(--color-midi-hit)]"
                        : p.status === "needs_ffmpeg"
                        ? "bg-[var(--color-midi-miss)]"
                        : "bg-[var(--color-lh)]";
                    const statusLabel =
                      installing
                        ? "Installing"
                        : p.status === "ready"
                        ? "Ready"
                        : p.status === "needs_ffmpeg"
                        ? "Needs FFmpeg"
                        : "Optional";
                    return (
                      <div
                        key={p.id}
                        className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--color-bg-canvas)]/70 p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
                            <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
                              {p.name}
                            </span>
                          </div>
                          <span className="mono-num text-[11px] text-[var(--color-text-muted)] shrink-0">
                            {p.size_label}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                          {p.install_message || p.detail}
                        </p>
                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-[11px] text-[var(--color-text-secondary)]">{statusLabel}</span>
                          <div className="flex items-center gap-1.5">
                            {p.status === "needs_ffmpeg" && p.help_url && (
                              <a
                                href={p.help_url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rh)] hover:underline"
                              >
                                Get FFmpeg <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            {p.can_install && (
                              <button
                                disabled={installing}
                                onClick={() => void installPlugin(p.id)}
                                className="surface-raised inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50 cursor-pointer"
                              >
                                {installing ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Download className="w-3 h-3" />
                                )}
                                {installing ? "Installing..." : "Install"}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <div className="h-px bg-[var(--color-border-hairline)]" />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="mono-num text-[11.5px] text-[var(--color-text-muted)]">
              Resona Studio {appVersion ? `v${appVersion}` : ""}
            </span>
            {updateInfo?.update_available ? (
              <button
                type="button"
                onClick={() => setUpdateModalOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#48b884]/14 hover:bg-[#48b884]/22 border border-[#48b884]/35 text-[#68c99a] text-[11.5px] font-medium cursor-pointer transition-colors"
              >
                <ArrowUpCircle className="w-3 h-3" />
                Update v{updateInfo.latest_version}
              </button>
            ) : (
              <button
                type="button"
                disabled={updateStatus === "checking"}
                onClick={() => void checkForUpdates({ manual: true })}
                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-text-secondary)] hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
              >
                {updateStatus === "checking" ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
                {updateStatus === "checking" ? "Checking..." : "Check for updates"}
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
