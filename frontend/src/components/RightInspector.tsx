import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Gauge,
  Link2,
  Merge,
  RefreshCw,
  Wand2,
} from "lucide-react";
import type { FollowMode, MeasureClefRule, MeasureSplitRule, ScoreRules } from "../api/client";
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
  type ScoreFont,
} from "../store/studioStore";
import { songScoreRules } from "../store/scoreRules";
import { MeasureOverridesSection, WrongNoteCleanupCard } from "./ScoreMeasureTools";
import { Glass, Segmented, type SegmentedOption } from "./ui/Glass";
import { StudioSelect, StudioSlider, StudioSwitch } from "./ui/StudioControls";

const KEY_CHOICES = [
  "Auto",
  "C Major", "G Major", "D Major", "A Major", "E Major", "B Major", "F# Major",
  "F Major", "Bb Major", "Eb Major", "Ab Major", "Db Major",
  "A Minor", "E Minor", "B Minor", "F# Minor", "C# Minor", "G# Minor",
  "D Minor", "G Minor", "C Minor", "F Minor", "Bb Minor", "Eb Minor",
].map((k) => ({ value: k, label: k }));

const TABS: ReadonlyArray<SegmentedOption<InspectorTab>> = [
  { value: "practice", label: "Practice" },
  { value: "mix", label: "Sound" },
  { value: "score", label: "Score" },
];

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-center justify-between gap-3 min-h-[30px]">
    <span className="text-[14px] text-[var(--color-text-primary)]">{label}</span>
    {children}
  </div>
);

/** Explains why the chosen tone isn't what you hear, with a way to fix it */
const SoundNotice: React.FC = () => {
  const soundStatus = useStudioStore((s) => s.soundStatus);
  const nativeActive = useStudioStore((s) => Boolean(s.nativeAudioStatus?.active));
  const nativeSoundName = useStudioStore((s) => s.nativeAudioStatus?.soundfont_name);
  const pianoTone = useStudioStore((s) => s.pianoTone);
  const plugin = useStudioStore((s) => s.plugins.find((p) => p.id === "piano_soundfonts"));
  const installPlugin = useStudioStore((s) => s.installPlugin);
  const reloadSounds = useStudioStore((s) => s.reloadSounds);
  const turnOffNativeAudio = useStudioStore((s) => s.turnOffNativeAudio);
  const [busy, setBusy] = useState(false);

  if (!nativeActive && soundStatus === "ok") return null;

  const installing = plugin?.install_status === "installing";
  const installed = plugin?.status === "ready";
  const toneLabel = PIANO_TONES.find((t) => t.id === pianoTone)?.label ?? "This tone";
  const message = nativeActive
    ? `Direct Rust Audio Engine is on. It always plays ${nativeSoundName ?? "its own .sf2 file"}, so you can't pick a tone here.`
    : installing
    ? plugin?.install_message || "Downloading the sound files..."
    : soundStatus === "backup"
    ? "The sound files aren't loaded, so you hear a simple backup piano whichever tone you pick."
    : `${toneLabel} needs a sound file that isn't loaded, so you hear the grand piano instead.`;
  const action = nativeActive ? "Turn it off" : installed ? "Try again" : "Download sounds";
  const run = async () => {
    setBusy(true);
    try {
      await (nativeActive ? turnOffNativeAudio() : installed ? reloadSounds() : installPlugin("piano_soundfonts"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="status" className="rounded-md border border-[var(--color-lh)]/35 bg-[var(--color-lh)]/10 px-3 py-2.5 space-y-2">
      <p className="text-[12.5px] text-[var(--color-text-primary)] leading-snug">{message}</p>
      {!nativeActive && plugin?.install_status === "error" && plugin.install_message && (
        <p className="text-[12px] text-[var(--tone-bad)] leading-snug">{plugin.install_message}</p>
      )}
      {(nativeActive || !installing) && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run()}
          className="key key-sm surface-raised px-2.5 h-[28px] rounded-sm text-[12.5px] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
        >
          {action}
        </button>
      )}
    </div>
  );
};

export const RightInspector: React.FC = () => {
  const sfInputRef = useRef<HTMLInputElement>(null);
  const currentSong = useStudioStore((s) => s.currentSong);
  const inspectorTab = useStudioStore((s) => s.inspectorTab);
  const setInspectorTab = useStudioStore((s) => s.setInspectorTab);
  const scoreFont = useStudioStore((s) => s.scoreFont);
  const setScoreFont = useStudioStore((s) => s.setScoreFont);

  const crossfade = useStudioStore((s) => s.crossfade);
  const audioSyncOffsetMs = useStudioStore((s) => s.audioSyncOffsetMs);
  const audioSource = useStudioStore((s) => s.audioSource);
  const pianoTone = useStudioStore((s) => s.pianoTone);
  const nativeAudioActive = useStudioStore((s) => Boolean(s.nativeAudioStatus?.active));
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
    const hs = String(currentSong.settings?.hand_size ?? "M");
    setHandSize(hs === "S" || hs === "L" ? hs : "M");
  }, [currentSong?.id, currentSong?.key_signature, currentSong?.bpm, currentSong?.time_signature]);

  // Saved clef & split rules also change from the staff's right-click menu and undo
  const savedRulesKey = currentSong ? JSON.stringify(songScoreRules(currentSong)) : "";
  useEffect(() => {
    if (!savedRulesKey) return;
    const rules = JSON.parse(savedRulesKey) as ScoreRules;
    setStaff1Clef(rules.staff1_clef);
    setStaff2Clef(rules.staff2_clef);
    setMeasureClefs(rules.measure_clefs);
    setMeasureSplitPoints(rules.measure_split_points);
  }, [currentSong?.id, savedRulesKey]);

  const engravedTranspose = Number(currentSong?.settings?.transpose ?? 0);
  const transposePendingScore = Boolean(currentSong && transpose !== engravedTranspose);


  return (
    <Glass
      radius={24}
      lens={false} // see LeftSidebar
      role="complementary"
      aria-label="Settings for this piece"
      className="no-print pane-in-right !absolute right-2.5 top-16 bottom-2.5 z-20 w-[310px] flex flex-col overflow-hidden select-none"
    >
      <div className="p-3 pb-2 shrink-0">
        <Segmented<InspectorTab> ariaLabel="Settings" size="md" fill value={inspectorTab} onChange={setInspectorTab} options={TABS} />
      </div>

      {/* SOUND */}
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
                  disabled={nativeAudioActive}
                  title="The sound of the app's own piano"
                  className="flex-1 min-w-0 max-w-[168px]"
                  options={[
                    ...PIANO_TONES.map((t) => ({ value: t.id, label: t.label })),
                    ...(customSoundFontName ? [{ value: "custom" as const, label: customSoundFontName }] : []),
                  ]}
                  onChange={setPianoTone}
                />
                <button
                  onClick={() => sfInputRef.current?.click()}
                  className="key surface-raised flex items-center justify-center w-[32px] h-[32px] rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer shrink-0"
                  title="Load custom .sf2 / .sf3 SoundFont"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <SoundNotice />

            {currentSong?.has_audio && currentSong?.has_piano_stem && (
              <div className="space-y-1.5">
                <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Original Source</span>
                <div className="surface-recessed grid grid-cols-2 p-[3px] rounded-full">
                  <button
                    onClick={() => setAudioSource("mix")}
                    className={`py-1.5 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors ${
                      audioSource === "mix"
                        ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    Full Mix
                  </button>
                  <button
                    onClick={() => setAudioSource("piano")}
                    className={`py-1.5 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors ${
                      audioSource === "piano"
                        ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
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
              {currentSong && !currentSong.has_audio && (
                <p className="text-[12.5px] text-[var(--color-text-muted)] leading-snug">
                  This piece has no original recording, so there is nothing to blend.
                </p>
              )}
            </div>

            {currentSong?.has_audio && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-[var(--color-text-secondary)]">Audio Sync Trim</span>
                  <button
                    type="button"
                    onClick={() => setAudioSyncOffsetMs(0)}
                    className="mono-num text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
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
                  className="flex items-center gap-2 text-[var(--color-text-primary)] hover:text-[var(--color-text-primary)] cursor-pointer"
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
                color="var(--color-rh)"
                title="Right hand volume"
              />
            </div>

            {/* Left Hand (click label/dot to mute/unmute) */}
            <div className={`space-y-2 transition-opacity ${lhEnabled ? "opacity-100" : "opacity-45"}`}>
              <div className="flex items-center justify-between text-[13.5px]">
                <button
                  onClick={() => setHandState("L", !lhEnabled)}
                  className="flex items-center gap-2 text-[var(--color-text-primary)] hover:text-[var(--color-text-primary)] cursor-pointer"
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
                color="var(--color-lh)"
                title="Left hand volume"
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
                className="flex items-center h-[30px] gap-1.5"
                title="Transpose semitones · Double-click to reset"
              >
                <button
                  onClick={() => setTranspose(transpose - 1)}
                  className="key inline-flex items-center justify-center w-7 h-7 rounded-full bg-[var(--fill-hover)] text-[15px] leading-none text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  −
                </button>
                <span className="mono-num text-[13px] text-[var(--color-text-primary)] whitespace-nowrap min-w-[46px] text-center">
                  {transpose > 0 ? `+${transpose}` : transpose} st
                </span>
                <button
                  onClick={() => setTranspose(transpose + 1)}
                  className="key inline-flex items-center justify-center w-7 h-7 rounded-full bg-[var(--fill-hover)] text-[15px] leading-none text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {inspectorTab === "practice" && (
        <div className="flex-1 overflow-y-auto px-4 pt-2 pb-5 space-y-6">
          <section className="space-y-3.5">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-secondary)]">While you play</h3>
            <StudioSwitch
              label="Wait for me"
              description="Pauses until you play the right notes"
              checked={waitMode}
              onChange={(v) => setWaitMode(v)}
              disabled={!currentSong}
            />
            {waitMode && (
              <Row label="Listen for">
                <Segmented<"both" | "L" | "R">
                  ariaLabel="Hand to wait for"
                  value={waitHand}
                  onChange={(h) => setWaitMode(true, h)}
                  options={[
                    { value: "L", label: "Left" },
                    { value: "both", label: "Both" },
                    { value: "R", label: "Right" },
                  ]}
                />
              </Row>
            )}
            <div className="space-y-1">
              <Row label="Follow me">
                <Segmented<FollowMode>
                  ariaLabel="Follow your playing"
                  disabled={!currentSong}
                  value={followMode}
                  onChange={(m) => void setFollowMode(m)}
                  options={[
                    { value: "off", label: "Off" },
                    { value: "midi", label: "MIDI" },
                    { value: "mic", label: "Mic" },
                  ]}
                />
              </Row>
              <p className="text-[12.5px] text-[var(--color-text-muted)] leading-snug">
                The score keeps your tempo and turns its own pages.
              </p>
              {followError && <p className="text-[12.5px] text-[var(--tone-bad)] leading-snug">{followError}</p>}
            </div>
            <Row label="Count in">
              <Segmented<0 | 1 | 2>
                ariaLabel="Bars to count in"
                value={countInBars}
                onChange={setCountInBars}
                options={[
                  { value: 0, label: "Off" },
                  { value: 1, label: "1 bar" },
                  { value: 2, label: "2 bars" },
                ]}
              />
            </Row>
          </section>

          <section className="space-y-3.5 pt-5 border-t border-[var(--color-border-hairline)]">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-secondary)]">Learn it faster</h3>
            <div className="space-y-1">
              <Row label="Arrangement">
                <StudioSelect<ArrangementMode>
                  value={arrangementMode}
                  disabled={!currentSong}
                  className="w-[144px]"
                  options={ARRANGEMENT_MODES.map((a) => ({ value: a.id, label: a.label }))}
                  onChange={setArrangementMode}
                />
              </Row>
              {arrangementMode !== "original" && (
                <p className="text-[12.5px] text-[var(--color-rh-bright)] leading-snug">
                  {ARRANGEMENT_MODES.find((a) => a.id === arrangementMode)?.hint}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Row label="Rhythm drill">
                <StudioSelect<RhythmicVariationMode>
                  value={rhythmicVariation}
                  disabled={!currentSong}
                  className="w-[144px]"
                  options={RHYTHMIC_VARIATIONS.map((r) => ({ value: r.id, label: r.label }))}
                  onChange={setRhythmicVariation}
                />
              </Row>
              {rhythmicVariation !== "straight" && (
                <p className="text-[12.5px] text-[var(--color-lh-bright)] leading-snug">
                  {RHYTHMIC_VARIATIONS.find((r) => r.id === rhythmicVariation)?.hint}
                </p>
              )}
            </div>
            <StudioSwitch
              label="Speed up each loop"
              description="Raises the tempo a little after every pass"
              checked={autoRampEnabled}
              onChange={(v) => setAutoRamp(v)}
            />
            {autoRampEnabled && (
              <StudioSwitch
                label="Only after clean passes"
                description="One wrong note is still fine"
                checked={hardware.cleanAutoRampOnly}
                onChange={(v) => void updateHardware({ cleanAutoRampOnly: v })}
              />
            )}
            {currentSong && currentSong.measures.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  if (backwardsChain?.active) {
                    stopBackwardsChain();
                    return;
                  }
                  const ms = currentSong.measures;
                  const bA = ms.find((m) => loopStart >= m.start_sec - 0.05 && loopStart < m.end_sec)?.number ?? 1;
                  const bB =
                    ms.find((m) => loopEnd > m.start_sec && loopEnd <= m.end_sec + 0.05)?.number ??
                    Math.min(ms.length, bA + 3);
                  startBackwardsChain(bA, Math.max(bA + 1, bB));
                }}
                className={`press w-full flex items-center justify-center gap-2 h-9 rounded-full text-[13.5px] font-medium cursor-pointer ${
                  backwardsChain?.active
                    ? "key key-on bg-[var(--color-lh)]/24 text-[var(--color-lh-bright)]"
                    : "key bg-[var(--fill-hover)] hover:bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                }`}
                title="Learn the last bar of your loop first, then add one earlier bar after each clean pass"
              >
                <Link2 className="w-4 h-4" />
                {backwardsChain?.active
                  ? `Stop chaining (bars ${backwardsChain.currentStartBar} to ${backwardsChain.targetEndBar})`
                  : "Learn backwards from the last bar"}
              </button>
            )}
            <div className="space-y-1">
              <Row label="Memory fade">
                <span className="mono-num text-[13px] text-[var(--color-text-secondary)]">
                  {memoryFadePct === 0 ? "Off" : `${memoryFadePct}% hidden`}
                </span>
              </Row>
              <StudioSlider
                min={0}
                max={100}
                step={25}
                defaultValue={0}
                value={memoryFadePct}
                onChange={setMemoryFadePct}
                disabled={!currentSong}
                className="w-full"
                title="Hides bars so you can test your memory. Hover a bar to peek."
              />
            </div>
          </section>

          <section className="space-y-3.5 pt-5 border-t border-[var(--color-border-hairline)]">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-secondary)]">Falling notes</h3>
            <StudioSwitch label="Show note names" checked={showPitchLabels} onChange={() => togglePitchLabels()} />
          </section>
        </div>
      )}

      {/* SCORE */}
      {inspectorTab === "score" && (
        <>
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
                className="w-full h-[32px] px-2.5 rounded-md bg-[var(--fill)] border border-[var(--color-border-hairline)] focus:border-[var(--color-border-strong)] mono-num text-[14px] text-[var(--color-text-primary)] outline-none"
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
            <div title="The shortest note the sheet music may use. Finer grids catch fast runs but look busier.">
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
                  className="text-[10.5px] px-1.5 py-0.5 rounded-sm bg-[var(--color-lh)]/18 text-[var(--color-lh-bright)] font-medium"
                  title="Click Re-Engrave Score to apply this transposition to the sheet music"
                >
                  Re-Engrave
                </span>
              )}
            </div>
            <div
              onDoubleClick={() => setTranspose(0)}
              className="flex items-center h-[30px] gap-1.5"
              title="Transpose semitones · Click Re-Engrave Score to transpose sheet music & key · Double-click to reset"
            >
              <button
                type="button"
                disabled={!currentSong}
                onClick={() => setTranspose(transpose - 1)}
                className="key inline-flex items-center justify-center w-7 h-7 rounded-full bg-[var(--fill-hover)] text-[15px] leading-none text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40"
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
                className="key inline-flex items-center justify-center w-7 h-7 rounded-full bg-[var(--fill-hover)] text-[15px] leading-none text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40"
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
              title="Roughly where the left and right hand divide"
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
              <div
                className="flex items-center justify-between text-[13.5px]"
                title="Your hand size: small, medium or large. Changes the suggested fingerings."
              >
                <span className="text-[var(--color-text-muted)]">Hand Span</span>
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {(["S", "M", "L"] as const).map((sz) => (
                    <button
                      key={sz}
                      onClick={() => setHandSize(sz)}
                      className={`w-8 py-0.5 rounded-full mono-num text-[12.5px] cursor-pointer ${
                        handSize === sz ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-semibold" : "text-[var(--color-text-muted)]"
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

          {/* Per-Measure Wrong / Ghost-Note Auto Cleanup (Deactivate or Delete) */}
          {currentSong && <WrongNoteCleanupCard song={currentSong} />}

          {/* Confidence-Guided Uncertain Hands Review Stepper */}
          {currentSong && uncertainClusters.length > 0 && activeUncertain && (
            <div className="rounded-md border border-[var(--color-lh)]/35 bg-[var(--fill)] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[12.5px] font-medium text-[var(--color-text-primary)]"
                  title="Steps through the notes where the app wasn't sure which hand plays them"
                >
                  Review Uncertain Hands
                </span>
                <span className="mono-num text-[11.5px] text-[var(--color-lh-bright)]">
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
                  className="key key-sm surface-raised flex items-center justify-center h-[28px] rounded-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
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
                  className="key key-sm surface-raised flex items-center justify-center gap-1 h-[28px] rounded-sm text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  title="Flip selected passage hands [H]"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  Flip
                </button>
                <button
                  type="button"
                  onClick={() => void confirmUncertainHandCluster(activeUncertain.noteIds)}
                  className="key key-sm surface-raised flex items-center justify-center gap-1 h-[28px] rounded-sm text-[11.5px] text-[var(--tone-good)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  title="Confirm hand assignment"
                >
                  <Check className="w-3 h-3" />
                  OK
                </button>
                <button
                  type="button"
                  onClick={() => jumpToUncertainHand(uncertainHandIdx + 1, true)}
                  className="key key-sm surface-raised flex items-center justify-center h-[28px] rounded-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                  title="Next uncertain passage"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Difficulty Grade Card + Heatmap Toggle */}
          {currentSong && difficulty && (
            <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)]"
                  title="A rough level based on speed, stretches, jumps, chords, key and tempo"
                >
                  <Gauge className="w-3.5 h-3.5 text-[var(--color-lh-bright)]" />
                  Difficulty Estimate
                </span>
                <span className="mono-num text-[12px] font-semibold text-[var(--color-text-primary)]">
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
                    className="text-[var(--color-lh-bright)] hover:underline cursor-pointer"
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
            <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text-primary)]"
                  title="Tap along with the music to put the barlines in the right place"
                >
                  <Wand2 className="w-3.5 h-3.5 text-[var(--color-rh-bright)]" />
                  Tap-to-Fix Beat Grid
                </span>
                {tapGridActive && (
                  <span className="mono-num text-[11.5px] text-[var(--tone-good)]">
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
                  className="key surface-recessed w-full h-[30px] rounded-sm text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
                >
                  Tap Beats to Realign Barlines
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-[var(--color-text-muted)] leading-snug">
                    Press <strong className="text-[var(--color-text-primary)]">T</strong> or click Tap on every beat while listening. Snaps cleanly to note onsets.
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
                      className="h-[30px] rounded-sm key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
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
                      className="key surface-raised h-[30px] rounded-sm text-[12px] font-medium text-[var(--tone-good)] disabled:opacity-40 cursor-pointer"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTapGridActive(false);
                        setTappedBeats([]);
                      }}
                      className="key surface-recessed h-[30px] rounded-sm text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {tapNotice && <p className="text-[11px] text-[var(--tone-good)]">{tapNotice}</p>}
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
                className="key surface-recessed w-full flex items-center justify-center gap-1.5 h-[32px] rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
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
                className="key surface-recessed w-full flex items-center justify-center gap-1.5 h-[32px] rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
                title="Merges tiny same-pitch gaps (<45ms) caused by transcription splits"
              >
                <Merge className="w-3.5 h-3.5" />
                Join Chopped Notes
              </button>
              {joinNotice && <p className="text-[11.5px] text-[var(--color-text-muted)] text-center">{joinNotice}</p>}
            </div>
          )}
        </div>
        {/* Always in reach, however far the settings are scrolled */}
        <div className="shrink-0 px-4 pt-3 pb-4 border-t border-[var(--color-border-hairline)]">
          <button
            disabled={!currentSong || Boolean(busyMessage)}
            title="Redraws the sheet music with the settings above"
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
            className={`key surface-raised w-full flex items-center justify-center gap-2 h-[38px] rounded-md hover:bg-[var(--fill-hover)] text-[14px] font-medium text-[var(--color-text-primary)] disabled:opacity-35 cursor-pointer transition-colors ${
              transposePendingScore ? "border border-[var(--color-lh)]/55" : ""
            }`}
          >
            <RefreshCw className={`w-4 h-4 ${busyMessage ? "animate-spin" : ""}`} />
            {busyMessage ?? "Re-Engrave Score"}
          </button>
        </div>
        </>
      )}
    </Glass>
  );
};
