/**
 * Practice readouts that float over the falling notes: what to play next, backwards-chain
 * progress, and the review after a run. Controls are in the dock and the top bar.
 */

import React, { useEffect, useState } from "react";
import { ChevronLeft, Link2, Pause, Play, RotateCcw, Target, X } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import { detectChordName, midiToName } from "../midi/theory";
import { useStudioStore, type ReviewPlaybackMode } from "../store/studioStore";
import { Glass, GlassIconButton, Segmented } from "./ui/Glass";

export const PracticeReadout: React.FC = () => {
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
      <Glass radius={20} className="pointer-events-auto w-full px-4 py-3 flex flex-col gap-2 select-none">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Metrics + Color Legend */}
          <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--color-text-primary)]">
              <Target className="w-4 h-4 text-[var(--tone-good)]" />
              Session Review
            </span>
            <span className="mono-num font-semibold text-[13.5px] text-[var(--tone-good)]">
              {res.accuracy_pct.toFixed(1)}%
            </span>
            <span className="mono-num text-[var(--color-text-muted)]">
              {res.avg_drift_ms >= 0 ? `+${Math.round(res.avg_drift_ms)}` : Math.round(res.avg_drift_ms)}ms drift ·{" "}
              {Math.round(res.tempo_ratio * 100)}% pace
            </span>
            <div className="hidden sm:flex items-center gap-2.5 text-[11.5px] mono-num">
              <span className="inline-flex items-center gap-1 text-[var(--tone-good)]">
                <span className="w-2 h-2 rounded-full bg-[var(--color-midi-hit)]" /> On Time {onTimeCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--tone-early)]">
                <span className="w-2 h-2 rounded-full bg-[#58b9e6]" /> Early {earlyCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--tone-warn)]">
                <span className="w-2 h-2 rounded-full bg-[#e6a94e]" /> Late {lateCount}
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--tone-bad)]">
                <span className="w-2 h-2 rounded-full bg-[var(--color-midi-miss)]" /> Missed {res.missed_count}
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--tone-extra)]">
                <span className="w-2 h-2 rounded-full bg-[#b87cf2]" /> Extra {res.extra_count}
              </span>
            </div>
          </div>

          {/* Replay Mode Switcher + Revisit Weak Bars + Close */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center gap-1 h-[28px] px-2.5 rounded-sm key key-ivory key-sm bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
              {isPlaying ? "Pause" : "Replay"}
            </button>

            <Segmented<ReviewPlaybackMode>
              ariaLabel="What to replay"
              value={reviewPlaybackMode}
              onChange={setReviewPlaybackMode}
              options={[
                { value: "both", label: "Both" },
                { value: "take", label: "My take" },
                { value: "score", label: "Score" },
              ]}
            />

            {res.per_bar.length > 0 && (
              <button
                type="button"
                onClick={revisitWeakBars}
                className="key key-sm surface-raised inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-md text-[12px] font-medium text-[var(--color-lh-bright)] hover:bg-[var(--fill-hover)] cursor-pointer"
                title="Loop the lowest-accuracy bars immediately"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Revisit Weak Bars
              </button>
            )}

            <button
              type="button"
              onClick={clearReviewOverlay}
              className="p-1 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              title="Dismiss review overlay"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Expressive Dynamics / Pedal Coaching + Quick FSRS Spaced Repetition Rating */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-text-secondary)] border-t border-[var(--color-border-hairline)] pt-1.5">
          <div className="flex flex-wrap items-center gap-3">
            {exp?.balance_note && <span>{exp.balance_note}</span>}
            {exp?.dynamic_match_pct !== null && exp?.dynamic_match_pct !== undefined && (
              <span className="mono-num text-[var(--color-rh-bright)]">
                Dynamics match {exp.dynamic_match_pct.toFixed(0)}%
              </span>
            )}
            {exp?.pedal_insights?.[0] && (
              <span className="text-[var(--color-lh-bright)]">{exp.pedal_insights[0]}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[var(--color-text-muted)]">Memory check:</span>
            {fsrsRated ? (
              <span className="text-[var(--tone-good)] font-medium">{fsrsRated}</span>
            ) : (
              (
                [
                  { r: 1, label: "Again", cls: "text-[var(--tone-bad)] hover:bg-[var(--color-midi-miss)]/15" },
                  { r: 2, label: "Hard", cls: "text-[var(--tone-warn)] hover:bg-[#e6a94e]/15" },
                  { r: 3, label: "Good", cls: "text-[var(--tone-good)] hover:bg-[var(--color-midi-hit)]/15" },
                  { r: 4, label: "Easy", cls: "text-[var(--color-rh-bright)] hover:bg-[var(--color-rh)]/15" },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.r}
                  type="button"
                  onClick={() => void handleRateFsrs(btn.r, btn.label)}
                  className={`px-2 py-0.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] text-[11px] font-medium cursor-pointer ${btn.cls}`}
                >
                  {btn.label}
                </button>
              ))
            )}
          </div>
        </div>
      </Glass>
    );
  }

  // Backwards chaining can also run outside the practice stage
  const showTarget = practiceStageOpen && !(practiceMode === "spotlight" && spotlightTier === "recital");
  if (!showTarget && !backwardsChain?.active) return null;

  const describe = (pitches: number[]) => {
    const chord = detectChordName(pitches);
    const names = pitches.slice(0, 6).map((p) => midiToName(p, noteNaming)).join(" ");
    return chord ? `${chord}  (${names})` : names;
  };

  return (
    <div className="flex flex-wrap justify-center items-center gap-2 select-none">
      {showTarget && (
        <Glass variant="clear" radius={22} bezel={14} strength={20} className="flex items-center h-11 px-5 gap-5 text-[15px]">
          <span className="flex items-baseline gap-2 min-w-[130px]">
            <span className="text-[13px] text-[var(--color-text-secondary)]">Next</span>
            <span className="font-semibold text-[var(--color-rh-bright)]">
              {targetPitches.length > 0 ? describe(targetPitches) : "Nothing yet"}
            </span>
          </span>
          <span className="flex items-baseline gap-2 min-w-[130px]">
            <span className="text-[13px] text-[var(--color-text-secondary)]">You</span>
            <span className="font-semibold text-[var(--tone-good)]">
              {livePressedPitches.length > 0 ? describe(livePressedPitches) : "Listening"}
            </span>
          </span>
        </Glass>
      )}

      {backwardsChain?.active && (
        <Glass radius={22} bezel={14} strength={20} className="pointer-events-auto flex items-center gap-2 h-11 pl-4 pr-1.5 text-[13.5px]">
          <Link2 className="w-4 h-4 text-[var(--color-lh-bright)]" />
          <span className="mono-num">
            Bars {backwardsChain.currentStartBar} to {backwardsChain.targetEndBar}
            <span className="text-[var(--color-text-secondary)]">
              , working back to {backwardsChain.targetStartBar}
            </span>
          </span>
          {backwardsChain.currentStartBar > backwardsChain.targetStartBar && (
            <button
              type="button"
              onClick={() => expandBackwardsChain()}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-full key bg-[var(--fill)] hover:bg-[var(--fill-hover)] font-medium cursor-pointer"
              title="Start one bar earlier now"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Add bar {backwardsChain.currentStartBar - 1}
            </button>
          )}
          <GlassIconButton label="Stop chaining" onClick={stopBackwardsChain}>
            <X className="w-3.5 h-3.5" />
          </GlassIconButton>
        </Glass>
      )}
    </div>
  );
};
