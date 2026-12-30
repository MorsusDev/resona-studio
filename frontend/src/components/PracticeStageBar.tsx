/**
 * Distraction-Free Practice Stage (Top Bar + Live "To Play -> You Play" Bar + Post-Run Review Panel)
 * Inspired by calm conservatory practice workflows: zero clutter, Spotlight performance tiers,
 * Backwards Chaining status, and immediate visual DTW Post-Run Piano Roll Review.
 */

import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  Hand,
  Link2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Sparkles,
  Square,
  Target,
  Timer,
  X,
} from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import { isMacOSDesktop, subscribeDesktopFullscreen } from "../desktop/tauriBridge";
import {
  ARRANGEMENT_MODES,
  RHYTHMIC_VARIATIONS,
  type ArrangementMode,
  type RhythmicVariationMode,
} from "../midi/songAnalytics";
import { detectChordName, midiToName } from "../midi/theory";
import {
  useStudioStore,
  type LayoutMode,
  type ReviewPlaybackMode,
  type SpotlightTier,
} from "../store/studioStore";
import { StudioSelect } from "./ui/StudioControls";

export const PracticeStageBar: React.FC = () => {
  const isMacDesktop = isMacOSDesktop();
  const [isMacFullscreen, setIsMacFullscreen] = useState(false);

  useEffect(() => {
    if (!isMacDesktop) return;
    return subscribeDesktopFullscreen(setIsMacFullscreen);
  }, [isMacDesktop]);

  const currentSong = useStudioStore((s) => s.currentSong);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const speed = useStudioStore((s) => s.speed);
  const practiceMode = useStudioStore((s) => s.practiceMode);
  const spotlightTier = useStudioStore((s) => s.spotlightTier);
  const rhEnabled = useStudioStore((s) => s.rhEnabled);
  const lhEnabled = useStudioStore((s) => s.lhEnabled);
  const waitMode = useStudioStore((s) => s.waitMode);
  const metronomeEnabled = useStudioStore((s) => s.metronomeEnabled);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const loopStart = useStudioStore((s) => s.loopStart);
  const loopEnd = useStudioStore((s) => s.loopEnd);
  const layout = useStudioStore((s) => s.layout);
  const rhythmicVariation = useStudioStore((s) => s.rhythmicVariation);
  const arrangementMode = useStudioStore((s) => s.arrangementMode);
  const backwardsChain = useStudioStore((s) => s.backwardsChain);

  const exitPracticeStage = useStudioStore((s) => s.exitPracticeStage);
  const setPracticeMode = useStudioStore((s) => s.setPracticeMode);
  const setSpotlightTier = useStudioStore((s) => s.setSpotlightTier);
  const togglePlay = useStudioStore((s) => s.togglePlay);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const setSpeed = useStudioStore((s) => s.setSpeed);
  const setHandState = useStudioStore((s) => s.setHandState);
  const setWaitMode = useStudioStore((s) => s.setWaitMode);
  const setMetronome = useStudioStore((s) => s.setMetronome);
  const setLoop = useStudioStore((s) => s.setLoop);
  const setLayout = useStudioStore((s) => s.setLayout);
  const setRhythmicVariation = useStudioStore((s) => s.setRhythmicVariation);
  const setArrangementMode = useStudioStore((s) => s.setArrangementMode);
  const startBackwardsChain = useStudioStore((s) => s.startBackwardsChain);
  const stopBackwardsChain = useStudioStore((s) => s.stopBackwardsChain);

  const measures = currentSong?.measures ?? [];
  const totalBars = measures.length;

  // Derive current loop bar range for clean "Bars A-B" readout
  const activeStartBar =
    measures.find((m) => loopStart >= m.start_sec - 0.05 && loopStart < m.end_sec)?.number ?? 1;
  const activeEndBar =
    measures.find((m) => loopEnd > m.start_sec && loopEnd <= m.end_sec + 0.05)?.number ??
    Math.min(totalBars, activeStartBar + 3);

  const handleSetBarRange = (aBar: number, bBar: number) => {
    if (!measures.length) return;
    const lo = Math.max(1, Math.min(aBar, bBar));
    const hi = Math.min(measures.length, Math.max(aBar, bBar));
    const mA = measures[lo - 1];
    const mB = measures[hi - 1];
    if (mA && mB) setLoop(true, mA.start_sec, mB.end_sec);
  };

  const handMode = rhEnabled && lhEnabled ? "both" : rhEnabled ? "R" : "L";
  const applyHandMode = (mode: "L" | "R" | "both") => {
    setHandState("R", mode === "both" || mode === "R");
    setHandState("L", mode === "both" || mode === "L");
    if (waitMode) setWaitMode(true, mode);
  };

  return (
    <header
      data-tauri-drag-region
      className={`no-print flex items-center justify-between h-[54px] pr-3 ${
        isMacDesktop && !isMacFullscreen ? "pl-[82px]" : "pl-3"
      } bg-[#121216] border-b border-[var(--color-border-hairline)] shrink-0 z-20 select-none gap-2 overflow-x-auto`}
    >
      {/* Left: Exit Stage + Title + Play Along / Spotlight Mode Switch */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={exitPracticeStage}
          className="surface-raised inline-flex items-center gap-1.5 h-[32px] px-2.5 rounded-md text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer shrink-0"
          title="Exit Practice Stage & restore studio layout [Esc]"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Studio
        </button>

        <div className="surface-recessed flex p-[2px] rounded-md shrink-0">
          <button
            type="button"
            onClick={() => setPracticeMode("play_along")}
            className={`px-2.5 py-1 rounded-[4px] text-[12.5px] font-medium cursor-pointer transition-colors ${
              practiceMode === "play_along"
                ? "bg-[#2a2a32] text-white"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
            }`}
          >
            Play Along
          </button>
          <button
            type="button"
            onClick={() => setPracticeMode("spotlight")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[4px] text-[12.5px] font-medium cursor-pointer transition-colors ${
              practiceMode === "spotlight"
                ? "bg-[#eceae4] text-[#141416] font-semibold"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
            }`}
          >
            <Sparkles className="w-3 h-3" />
            Spotlight
          </button>
        </div>

        {currentSong && (
          <span className="truncate text-[13.5px] text-[var(--color-text-secondary)] hidden xl:inline max-w-[200px]">
            {currentSong.title}
          </span>
        )}
      </div>

      {/* Center: Transport + Hands + Spotlight Tier / Wait Mode + Bar Loop */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="surface-recessed flex items-center h-[38px] px-2 rounded-lg gap-1.5">
          <button
            type="button"
            onClick={stopPlayback}
            className="p-1.5 rounded text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
            title="Stop run & open Post-Run Piano Roll Review"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            className="flex items-center justify-center w-[29px] h-[29px] rounded-full bg-[#eceae4] hover:bg-white text-[#141416] cursor-pointer"
            title="Play / Pause [Space]"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <div className="h-4 w-px bg-[var(--color-border-hairline)] mx-0.5" />

          {/* Speed Control (locked to 100% in Recital, >=80% in Interpretation) */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={practiceMode === "spotlight" && spotlightTier === "recital"}
              onClick={() => {
                const minSpd = practiceMode === "spotlight" && spotlightTier === "interpretation" ? 0.8 : 0.25;
                setSpeed(Math.max(minSpd, speed - 0.05));
              }}
              className="px-1 text-[14px] text-[var(--color-text-muted)] hover:text-white disabled:opacity-30 cursor-pointer"
            >
              −
            </button>
            <span className="mono-num text-[12.5px] text-[var(--color-text-primary)] w-10 text-center">
              {Math.round(speed * 100)}%
            </span>
            <button
              type="button"
              disabled={practiceMode === "spotlight" && spotlightTier === "recital"}
              onClick={() => setSpeed(speed + 0.05)}
              className="px-1 text-[14px] text-[var(--color-text-muted)] hover:text-white disabled:opacity-30 cursor-pointer"
            >
              +
            </button>
          </div>
        </div>

        {/* Hands Selector (L | R | Both) */}
        <div className="surface-recessed flex p-[2px] rounded-md">
          {(
            [
              { id: "L", label: "L" },
              { id: "both", label: "Both" },
              { id: "R", label: "R" },
            ] as const
          ).map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => applyHandMode(h.id)}
              className={`px-2 py-1 rounded-[4px] text-[12px] font-medium cursor-pointer transition-colors ${
                handMode === h.id ? "bg-[#2a2a32] text-white" : "text-[var(--color-text-muted)]"
              }`}
            >
              {h.label}
            </button>
          ))}
        </div>

        {/* Play Along Controls vs. Spotlight Tier Selector */}
        {practiceMode === "play_along" ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setWaitMode(!waitMode)}
              className={`inline-flex items-center gap-1 h-[32px] px-2.5 rounded-md text-[12.5px] font-medium cursor-pointer transition-colors ${
                waitMode
                  ? "bg-[var(--color-midi-hit)]/18 text-[var(--color-midi-hit)] border border-[var(--color-midi-hit)]/40"
                  : "surface-recessed text-[var(--color-text-muted)] hover:text-white"
              }`}
              title="Wait Mode: pauses until you play the expected notes"
            >
              <Hand className="w-3.5 h-3.5" />
              Wait
            </button>
            <button
              type="button"
              onClick={() => setMetronome(!metronomeEnabled)}
              className={`inline-flex items-center justify-center w-[32px] h-[32px] rounded-md cursor-pointer transition-colors ${
                metronomeEnabled
                  ? "bg-white/12 text-white"
                  : "surface-recessed text-[var(--color-text-muted)] hover:text-white"
              }`}
              title="Metronome [M]"
            >
              <Timer className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="surface-recessed flex p-[2px] rounded-md">
            {(
              [
                { id: "rehearsal", label: "Rehearsal", tip: "Any tempo + metronome" },
                { id: "interpretation", label: "Interpretation", tip: "≥80% tempo, no metronome" },
                { id: "recital", label: "Recital", tip: "100% tempo, no visual crutches" },
              ] as ReadonlyArray<{ id: SpotlightTier; label: string; tip: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSpotlightTier(t.id)}
                title={t.tip}
                className={`px-2 py-1 rounded-[4px] text-[12px] font-medium cursor-pointer transition-colors ${
                  spotlightTier === t.id ? "bg-[#2c2c34] text-white" : "text-[var(--color-text-muted)]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {/* Bar-Range Loop + 1-Click Backwards Chaining */}
        {totalBars >= 2 && (
          <div className="hidden md:flex items-center gap-1 surface-recessed h-[32px] px-2 rounded-md text-[12px] mono-num">
            <button
              type="button"
              onClick={() => setLoop(!loopEnabled)}
              className={`p-0.5 rounded cursor-pointer ${
                loopEnabled ? "text-[var(--color-lh)]" : "text-[var(--color-text-muted)] hover:text-white"
              }`}
              title="Toggle bar-range loop"
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
            <span className="text-[var(--color-text-muted)]">Bars</span>
            <input
              type="number"
              min={1}
              max={totalBars}
              value={activeStartBar}
              onChange={(e) => handleSetBarRange(Number(e.target.value) || 1, activeEndBar)}
              className="w-9 bg-transparent text-center text-[var(--color-text-primary)] outline-none border-b border-white/15 focus:border-white/40"
            />
            <span className="text-[var(--color-text-muted)]">–</span>
            <input
              type="number"
              min={1}
              max={totalBars}
              value={activeEndBar}
              onChange={(e) => handleSetBarRange(activeStartBar, Number(e.target.value) || totalBars)}
              className="w-9 bg-transparent text-center text-[var(--color-text-primary)] outline-none border-b border-white/15 focus:border-white/40"
            />
            <button
              type="button"
              onClick={() =>
                backwardsChain?.active
                  ? stopBackwardsChain()
                  : startBackwardsChain(activeStartBar, Math.max(activeStartBar + 1, activeEndBar))
              }
              className={`ml-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-sans cursor-pointer ${
                backwardsChain?.active
                  ? "bg-[var(--color-lh)]/25 text-[var(--color-lh)]"
                  : "text-[var(--color-text-muted)] hover:text-white"
              }`}
              title="Backwards Chaining: master final bar first, then auto-expand backwards 1 bar per clean pass"
            >
              <Link2 className="w-3 h-3" />
              Chain
            </button>
          </div>
        )}
      </div>

      {/* Right: Arrangement + Rhythmic Variation + Layout Mode */}
      <div className="flex items-center gap-2">
        {practiceMode === "play_along" && (
          <>
            <StudioSelect<ArrangementMode>
              value={arrangementMode}
              className="w-[112px] h-[30px] text-[12px] hidden xl:block"
              options={ARRANGEMENT_MODES.map((a) => ({ value: a.id, label: a.label }))}
              onChange={setArrangementMode}
            />
            <StudioSelect<RhythmicVariationMode>
              value={rhythmicVariation}
              className="w-[106px] h-[30px] text-[12px] hidden lg:block"
              options={RHYTHMIC_VARIATIONS.map((r) => ({ value: r.id, label: r.label }))}
              onChange={setRhythmicVariation}
            />
          </>
        )}

        <div className="surface-recessed flex p-[2px] rounded-md">
          {(
            [
              { id: "split", label: "Split" },
              { id: "sheet", label: "Sheet" },
              { id: "waterfall", label: "Roll" },
            ] as ReadonlyArray<{ id: LayoutMode; label: string }>
          ).map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => setLayout(l.id)}
              className={`px-2 py-1 rounded-[4px] text-[12px] font-medium cursor-pointer transition-colors ${
                layout === l.id ? "bg-[#2a2a32] text-white" : "text-[var(--color-text-muted)]"
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
};

/**
 * Compact Practice Ribbon sitting cleanly above the virtual Piano Keyboard:
 * 1. When Post-Run Review is open -> shows Session Review summary, Replay toggle (Both / My Take / Score),
 *    expressive coaching insights, 1-click "Revisit Weak Bars", and FSRS rating buttons.
 * 2. During live Practice Stage -> shows calm "To Play -> You Play" chord/note readout + Backwards Chaining progress.
 */
export const PracticeBottomRibbon: React.FC = () => {
  const currentSong = useStudioStore((s) => s.currentSong);
  const practiceStageOpen = useStudioStore((s) => s.practiceStageOpen);
  const practiceMode = useStudioStore((s) => s.practiceMode);
  const spotlightTier = useStudioStore((s) => s.spotlightTier);
  const reviewOverlay = useStudioStore((s) => s.reviewOverlay);
  const reviewPlaybackMode = useStudioStore((s) => s.reviewPlaybackMode);
  const backwardsChain = useStudioStore((s) => s.backwardsChain);
  const livePressedPitches = useStudioStore((s) => s.livePressedPitches);
  const noteNaming = useStudioStore((s) => s.hardware.noteNaming);
  const isPlaying = useStudioStore((s) => s.isPlaying);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const setReviewPlaybackMode = useStudioStore((s) => s.setReviewPlaybackMode);
  const revisitWeakBars = useStudioStore((s) => s.revisitWeakBars);
  const clearReviewOverlay = useStudioStore((s) => s.clearReviewOverlay);
  const expandBackwardsChain = useStudioStore((s) => s.expandBackwardsChain);
  const stopBackwardsChain = useStudioStore((s) => s.stopBackwardsChain);
  const submitFsrsReview = useStudioStore((s) => s.submitFsrsReview);

  const [targetPitches, setTargetPitches] = useState<number[]>([]);
  const [fsrsRated, setFsrsRated] = useState<string | null>(null);

  useEffect(() => {
    setFsrsRated(null);
  }, [reviewOverlay]);

  // Poll upcoming chord target at 15Hz only when Practice Stage is open & not in Recital tier
  useEffect(() => {
    if (!practiceStageOpen || reviewOverlay || (practiceMode === "spotlight" && spotlightTier === "recital")) {
      setTargetPitches([]);
      return;
    }
    const id = window.setInterval(() => {
      const next = pianoEngine.getNextTargetPitches(masterClock.getTime());
      setTargetPitches((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next
      );
    }, 66);
    return () => window.clearInterval(id);
  }, [practiceStageOpen, reviewOverlay, practiceMode, spotlightTier]);

  // 1. POST-RUN SESSION REVIEW BAR
  if (reviewOverlay) {
    const res = reviewOverlay.result;
    const exp = res.expressive;
    const onTimeCount = (res.note_reviews ?? []).filter((n) => n.status === "on_time").length;
    const earlyCount = (res.note_reviews ?? []).filter((n) => n.status === "early").length;
    const lateCount = (res.note_reviews ?? []).filter((n) => n.status === "late").length;

    const handleRateFsrs = async (rating: 1 | 2 | 3 | 4, label: string) => {
      if (!currentSong) return;
      await submitFsrsReview({
        song_id: currentSong.id,
        song_title: currentSong.title,
        section_id: "",
        section_label: "Full Piece",
        rating,
        start_sec: reviewOverlay.startSec,
        end_sec: reviewOverlay.endSec,
      });
      setFsrsRated(`Scheduled (${label})`);
    };

    return (
      <div className="no-print bg-[#15151a] border-t border-white/12 px-4 py-2.5 flex flex-col gap-2 shrink-0 select-none">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Metrics + Color Legend */}
          <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#eceae4]">
              <Target className="w-4 h-4 text-[var(--color-midi-hit)]" />
              Session Review
            </span>
            <span className="mono-num font-semibold text-[13.5px] text-[var(--color-midi-hit)]">
              {res.accuracy_pct.toFixed(1)}%
            </span>
            <span className="mono-num text-[var(--color-text-muted)]">
              {res.avg_drift_ms >= 0 ? `+${Math.round(res.avg_drift_ms)}` : Math.round(res.avg_drift_ms)}ms drift ·{" "}
              {Math.round(res.tempo_ratio * 100)}% pace
            </span>
            <div className="hidden sm:flex items-center gap-2.5 text-[11.5px] mono-num">
              <span className="inline-flex items-center gap-1 text-[#48b884]">
                <span className="w-2 h-2 rounded-full bg-[#48b884]" /> On Time {onTimeCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[#58b9e6]">
                <span className="w-2 h-2 rounded-full bg-[#58b9e6]" /> Early {earlyCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[#e6a94e]">
                <span className="w-2 h-2 rounded-full bg-[#e6a94e]" /> Late {lateCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[#df646b]">
                <span className="w-2 h-2 rounded-full bg-[#df646b]" /> Missed {res.missed_count}
              </span>
              <span className="inline-flex items-center gap-1 text-[#b87cf2]">
                <span className="w-2 h-2 rounded-full bg-[#b87cf2]" /> Extra {res.extra_count}
              </span>
            </div>
          </div>

          {/* Replay Mode Switcher + Revisit Weak Bars + Close */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center gap-1 h-[28px] px-2.5 rounded bg-[#eceae4] hover:bg-white text-[#141416] text-[12px] font-semibold cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
              {isPlaying ? "Pause" : "Replay"}
            </button>

            <div className="surface-recessed flex p-[2px] rounded-md">
              {(
                [
                  { id: "both", label: "Both" },
                  { id: "take", label: "My Take" },
                  { id: "score", label: "Score" },
                ] as ReadonlyArray<{ id: ReviewPlaybackMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setReviewPlaybackMode(m.id)}
                  className={`px-2 py-0.5 rounded-[4px] text-[11.5px] font-medium cursor-pointer ${
                    reviewPlaybackMode === m.id ? "bg-[#2c2c34] text-white" : "text-[var(--color-text-muted)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {res.per_bar.length > 0 && (
              <button
                type="button"
                onClick={revisitWeakBars}
                className="surface-raised inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-md text-[12px] font-medium text-[var(--color-lh)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
                title="Loop the lowest-accuracy bars immediately"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Revisit Weak Bars
              </button>
            )}

            <button
              type="button"
              onClick={clearReviewOverlay}
              className="p-1 rounded text-[var(--color-text-muted)] hover:text-white cursor-pointer"
              title="Dismiss review overlay"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Expressive Dynamics / Pedal Coaching + Quick FSRS Spaced Repetition Rating */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-secondary)] border-t border-white/6 pt-1.5">
          <div className="flex flex-wrap items-center gap-3">
            {exp?.balance_note && <span>{exp.balance_note}</span>}
            {exp?.dynamic_match_pct !== null && exp?.dynamic_match_pct !== undefined && (
              <span className="mono-num text-[var(--color-rh)]">
                Dynamics match {exp.dynamic_match_pct.toFixed(0)}%
              </span>
            )}
            {exp?.pedal_insights?.[0] && (
              <span className="text-[var(--color-lh)]">{exp.pedal_insights[0]}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[var(--color-text-muted)]">Memory check:</span>
            {fsrsRated ? (
              <span className="text-[var(--color-midi-hit)] font-medium">{fsrsRated}</span>
            ) : (
              (
                [
                  { r: 1, label: "Again", cls: "text-[#df646b] hover:bg-[#df646b]/15" },
                  { r: 2, label: "Hard", cls: "text-[#e6a94e] hover:bg-[#e6a94e]/15" },
                  { r: 3, label: "Good", cls: "text-[#48b884] hover:bg-[#48b884]/15" },
                  { r: 4, label: "Easy", cls: "text-[#6fa3d6] hover:bg-[#6fa3d6]/15" },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.r}
                  type="button"
                  onClick={() => void handleRateFsrs(btn.r, btn.label)}
                  className={`px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[11px] font-medium cursor-pointer ${btn.cls}`}
                >
                  {btn.label}
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  // 2. BACKWARDS CHAINING PILL (even outside Practice Stage if user started chaining from Mix tab)
  const showChordBar = practiceStageOpen && !(practiceMode === "spotlight" && spotlightTier === "recital");
  if (!showChordBar && !backwardsChain?.active) return null;

  const targetChord = detectChordName(targetPitches);
  const playedChord = detectChordName(livePressedPitches);

  return (
    <div className="no-print h-[34px] px-4 bg-[#121216] border-t border-[var(--color-border-hairline)] flex items-center justify-between gap-4 text-[12px] shrink-0 select-none">
      {showChordBar ? (
        <div className="flex items-center gap-4 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="uppercase tracking-[0.06em] text-[10.5px] text-[var(--color-text-muted)]">To Play</span>
            <span className="mono-num font-medium text-[var(--color-rh-bright)] truncate">
              {targetPitches.length > 0
                ? `${targetChord ? `${targetChord} · ` : ""}${targetPitches
                    .slice(0, 6)
                    .map((p) => midiToName(p, noteNaming))
                    .join(" ")}`
                : "—"}
            </span>
          </div>
          <span className="text-[var(--color-text-muted)]">→</span>
          <div className="flex items-center gap-2 min-w-0">
            <span className="uppercase tracking-[0.06em] text-[10.5px] text-[var(--color-text-muted)]">You Play</span>
            <span className="mono-num font-medium text-[var(--color-midi-hit)] truncate">
              {livePressedPitches.length > 0
                ? `${playedChord ? `${playedChord} · ` : ""}${livePressedPitches
                    .slice(0, 6)
                    .map((p) => midiToName(p, noteNaming))
                    .join(" ")}`
                : "Listening..."}
            </span>
          </div>
        </div>
      ) : (
        <div />
      )}

      {backwardsChain?.active && (
        <div className="flex items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[var(--color-lh)]/15 border border-[var(--color-lh)]/35 text-[var(--color-lh)] mono-num text-[11.5px]">
            <Link2 className="w-3 h-3" />
            Backwards Chain: Bar {backwardsChain.currentStartBar}–{backwardsChain.targetEndBar} (target{" "}
            {backwardsChain.targetStartBar}–{backwardsChain.targetEndBar})
          </span>
          {backwardsChain.currentStartBar > backwardsChain.targetStartBar && (
            <button
              type="button"
              onClick={() => expandBackwardsChain()}
              className="surface-raised inline-flex items-center gap-0.5 px-2 py-0.5 rounded text-[11px] text-white hover:bg-[var(--color-bg-hover)] cursor-pointer"
              title="Expand loop 1 bar earlier right now"
            >
              <ChevronLeft className="w-3 h-3" />
              Add Bar {backwardsChain.currentStartBar - 1}
            </button>
          )}
          <button
            type="button"
            onClick={stopBackwardsChain}
            className="text-[var(--color-text-muted)] hover:text-white cursor-pointer"
            title="Stop Backwards Chaining"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
