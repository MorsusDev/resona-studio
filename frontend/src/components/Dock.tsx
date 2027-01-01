/**
 * Playback dock, floating over the piano keys: everything you touch while playing.
 * Wide windows get one row; narrow windows and the practice stage put the timeline on its own row.
 */

import React, { useEffect, useRef, useState } from "react";
import { Hand, Link2, Minus, Pause, Play, Plus, Repeat, Square, Timer } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import {
  ARRANGEMENT_MODES,
  RHYTHMIC_VARIATIONS,
  type ArrangementMode,
  type RhythmicVariationMode,
} from "../midi/songAnalytics";
import { formatTimecode } from "../midi/theory";
import { useStudioStore, type SpotlightTier } from "../store/studioStore";
import { TimelineScrubber } from "./TimelineScrubber";
import { Glass, GlassIconButton, Segmented } from "./ui/Glass";
import { StudioSelect } from "./ui/StudioControls";

const Divider = () => <span className="w-px h-6 bg-[var(--color-border-hairline)] shrink-0" />;

/** Time and bar. Writes to the DOM directly so playback causes no React renders. Click the bar to jump. */
const PositionReadout: React.FC = () => {
  const timeRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLButtonElement>(null);
  const [jumping, setJumping] = useState(false);
  const seek = useStudioStore((s) => s.seek);
  const currentSong = useStudioStore((s) => s.currentSong);
  const measures = currentSong?.measures;

  useEffect(() => {
    let rafId = 0;
    let lastTime = "";
    let lastBar = "";
    let idx = 0;
    const tick = () => {
      const now = masterClock.getTime();
      const time = formatTimecode(now);
      if (time !== lastTime && timeRef.current) {
        lastTime = time;
        timeRef.current.textContent = time;
      }
      if (measures?.length && barRef.current) {
        if (now < measures[idx].start_sec) idx = 0;
        while (idx < measures.length - 1 && now >= measures[idx].end_sec) idx += 1;
        const bar = `Bar ${measures[idx].number} of ${measures[measures.length - 1].number}`;
        if (bar !== lastBar) {
          lastBar = bar;
          barRef.current.textContent = bar;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [measures, jumping]);

  const jumpTo = (raw: string) => {
    setJumping(false);
    const target = measures?.find((m) => m.number === Number(raw));
    if (target) seek(target.start_sec);
  };

  return (
    <div className="flex flex-col justify-center w-[104px] shrink-0 mono-num leading-tight">
      <span ref={timeRef} className="text-[17px] font-semibold tracking-[-0.01em]">
        00:00.0
      </span>
      {jumping ? (
        <input
          autoFocus
          type="number"
          min={1}
          max={measures?.[measures.length - 1]?.number}
          placeholder="Go to bar"
          aria-label="Go to bar"
          onKeyDown={(e) => {
            if (e.key === "Enter") jumpTo(e.currentTarget.value);
            if (e.key === "Escape") setJumping(false);
          }}
          onBlur={(e) => jumpTo(e.currentTarget.value)}
          className="w-full h-[17px] rounded-sm bg-[var(--fill-strong)] px-1 text-[12px] outline-none placeholder:text-[var(--color-text-secondary)]"
        />
      ) : measures?.length ? (
        <button
          ref={barRef}
          type="button"
          onClick={() => setJumping(true)}
          title="Go to a bar"
          className="text-left text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] truncate cursor-pointer"
        />
      ) : (
        <span className="text-[12px] text-[var(--color-text-secondary)]">No piece open</span>
      )}
    </div>
  );
};

const SpeedControl: React.FC = () => {
  const speed = useStudioStore((s) => s.speed);
  const setSpeed = useStudioStore((s) => s.setSpeed);
  const spotlight = useStudioStore((s) => s.practiceStageOpen && s.practiceMode === "spotlight");
  const tier = useStudioStore((s) => s.spotlightTier);
  // Recital is fixed at 100%, Interpretation never drops below 80%
  const locked = spotlight && tier === "recital";
  const minSpeed = spotlight && tier === "interpretation" ? 0.8 : 0.25;
  return (
    <div className="flex items-center shrink-0" title="Playback speed. Click the number to go back to 100%.">
      <GlassIconButton label="Slower" disabled={locked} onClick={() => setSpeed(Math.max(minSpeed, speed - 0.05))}>
        <Minus className="w-3.5 h-3.5" />
      </GlassIconButton>
      <button
        type="button"
        disabled={locked}
        onClick={() => setSpeed(1)}
        className="w-[46px] h-8 mono-num text-[14px] font-medium text-center rounded-full cursor-pointer disabled:cursor-default"
        aria-label={`Speed ${Math.round(speed * 100)} percent, reset to 100`}
      >
        {Math.round(speed * 100)}%
      </button>
      <GlassIconButton label="Faster" disabled={locked} onClick={() => setSpeed(speed + 0.05)}>
        <Plus className="w-3.5 h-3.5" />
      </GlassIconButton>
    </div>
  );
};

/** Which hands sound. In practice this also decides which hand Wait Mode listens for. */
const HandChips: React.FC = () => {
  const lhEnabled = useStudioStore((s) => s.lhEnabled);
  const rhEnabled = useStudioStore((s) => s.rhEnabled);
  const practiceStageOpen = useStudioStore((s) => s.practiceStageOpen);
  const setHandState = useStudioStore((s) => s.setHandState);
  const setWaitMode = useStudioStore((s) => s.setWaitMode);

  const toggle = (hand: "L" | "R") => {
    const next = { L: lhEnabled, R: rhEnabled };
    next[hand] = !next[hand];
    if (practiceStageOpen && !next.L && !next.R) return;
    setHandState(hand, next[hand]);
    if (practiceStageOpen && useStudioStore.getState().waitMode) {
      setWaitMode(true, next.L && next.R ? "both" : next.L ? "L" : "R");
    }
  };

  const chip = (hand: "L" | "R", on: boolean) => {
    const name = hand === "L" ? "Left" : "Right";
    const color = hand === "L" ? "var(--color-lh)" : "var(--color-rh)";
    return (
      <button
        type="button"
        aria-pressed={on}
        aria-label={`${name} hand`}
        onClick={() => toggle(hand)}
        title={`${on ? "Mute" : "Unmute"} ${name.toLowerCase()} hand [${hand}]`}
        style={on ? { backgroundColor: color } : undefined}
        className={`key h-8 px-3.5 rounded-full text-[13px] font-semibold cursor-pointer ${
          on ? `text-[#141416] ${hand === "L" ? "key-amber" : "key-blue"}` : "bg-[var(--fill)] text-[var(--color-text-muted)] line-through"
        }`}
      >
        {name}
      </button>
    );
  };

  return (
    <div className="flex items-center gap-1.5 shrink-0">
      {chip("L", lhEnabled)}
      {chip("R", rhEnabled)}
    </div>
  );
};

const BarRangeLoop: React.FC = () => {
  const measures = useStudioStore((s) => s.currentSong?.measures) ?? [];
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const loopStart = useStudioStore((s) => s.loopStart);
  const loopEnd = useStudioStore((s) => s.loopEnd);
  const backwardsChain = useStudioStore((s) => s.backwardsChain);
  const setLoop = useStudioStore((s) => s.setLoop);
  const startBackwardsChain = useStudioStore((s) => s.startBackwardsChain);
  const stopBackwardsChain = useStudioStore((s) => s.stopBackwardsChain);
  const total = measures.length;
  if (total < 2) return null;

  const startBar = measures.find((m) => loopStart >= m.start_sec - 0.05 && loopStart < m.end_sec)?.number ?? 1;
  const endBar =
    measures.find((m) => loopEnd > m.start_sec && loopEnd <= m.end_sec + 0.05)?.number ?? Math.min(total, startBar + 3);
  const setRange = (a: number, b: number) => {
    const first = measures[Math.max(1, Math.min(a, b)) - 1];
    const last = measures[Math.min(total, Math.max(a, b)) - 1];
    if (first && last) setLoop(true, first.start_sec, last.end_sec);
  };
  const inputCls =
    "w-11 h-7 rounded-full bg-[var(--fill)] text-center mono-num text-[13px] outline-none focus:bg-[var(--fill-strong)]";

  return (
    <div className="flex items-center gap-1.5 shrink-0 text-[13px]">
      <GlassIconButton
        label="Loop bars"
        active={loopEnabled}
        aria-pressed={loopEnabled}
        tone="amber"
        onClick={() => setLoop(!loopEnabled)}
      >
        <Repeat className="w-4 h-4" />
      </GlassIconButton>
      <span className="text-[var(--color-text-secondary)]">Bars</span>
      <input
        type="number"
        aria-label="First bar of the loop"
        min={1}
        max={total}
        value={startBar}
        onChange={(e) => setRange(Number(e.target.value) || 1, endBar)}
        className={inputCls}
      />
      <span className="text-[var(--color-text-secondary)]">to</span>
      <input
        type="number"
        aria-label="Last bar of the loop"
        min={1}
        max={total}
        value={endBar}
        onChange={(e) => setRange(startBar, Number(e.target.value) || total)}
        className={inputCls}
      />
      <button
        type="button"
        aria-pressed={Boolean(backwardsChain?.active)}
        onClick={() =>
          backwardsChain?.active ? stopBackwardsChain() : startBackwardsChain(startBar, Math.max(startBar + 1, endBar))
        }
        className={`key inline-flex items-center gap-1.5 h-8 px-3 rounded-full font-medium cursor-pointer ${
          backwardsChain?.active
            ? "key-on bg-[var(--color-lh)]/24 text-[var(--color-lh-bright)]"
            : "bg-[var(--fill-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
        }`}
        title="Backwards chaining: learn the last bar first, then add one earlier bar after each clean pass"
      >
        <Link2 className="w-3.5 h-3.5" />
        Chain
      </button>
    </div>
  );
};

const PracticeTools: React.FC = () => {
  const practiceMode = useStudioStore((s) => s.practiceMode);
  const spotlightTier = useStudioStore((s) => s.spotlightTier);
  const arrangementMode = useStudioStore((s) => s.arrangementMode);
  const rhythmicVariation = useStudioStore((s) => s.rhythmicVariation);
  const setSpotlightTier = useStudioStore((s) => s.setSpotlightTier);
  const setArrangementMode = useStudioStore((s) => s.setArrangementMode);
  const setRhythmicVariation = useStudioStore((s) => s.setRhythmicVariation);

  if (practiceMode === "spotlight") {
    return (
      <Segmented<SpotlightTier>
        ariaLabel="Performance level"
        value={spotlightTier}
        onChange={setSpotlightTier}
        options={[
          { value: "rehearsal", label: "Rehearsal", title: "Any tempo, metronome allowed" },
          { value: "interpretation", label: "Interpretation", title: "80% tempo or faster, no metronome" },
          { value: "recital", label: "Recital", title: "Full tempo, no visual help" },
        ]}
      />
    );
  }
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <StudioSelect<ArrangementMode>
        value={arrangementMode}
        title="Arrangement: simpler versions of the piece to practice first"
        className="w-[136px]"
        options={ARRANGEMENT_MODES.map((a) => ({ value: a.id, label: a.label }))}
        onChange={setArrangementMode}
      />
      <StudioSelect<RhythmicVariationMode>
        value={rhythmicVariation}
        title="Rhythm drill: plays the notes in a different rhythm to even out your fingers"
        className="w-[136px]"
        options={RHYTHMIC_VARIATIONS.map((r) => ({ value: r.id, label: r.label }))}
        onChange={setRhythmicVariation}
      />
    </div>
  );
};

export const Dock: React.FC = () => {
  const hasSong = useStudioStore((s) => Boolean(s.currentSong));
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const waitMode = useStudioStore((s) => s.waitMode);
  const metronomeEnabled = useStudioStore((s) => s.metronomeEnabled);
  const practiceStageOpen = useStudioStore((s) => s.practiceStageOpen);
  const practiceMode = useStudioStore((s) => s.practiceMode);
  const togglePlay = useStudioStore((s) => s.togglePlay);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const setLoop = useStudioStore((s) => s.setLoop);
  const setWaitMode = useStudioStore((s) => s.setWaitMode);
  const setMetronome = useStudioStore((s) => s.setMetronome);

  return (
    <div className="@container w-full max-w-[1560px] mx-auto">
      <Glass variant="dock" radius={28} bezel={22} strength={30} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2 py-1.5">
        <div
          className={`order-first basis-full min-w-0 px-2 ${
            practiceStageOpen ? "" : "@[1060px]:order-none @[1060px]:basis-0 @[1060px]:flex-1 @[1060px]:px-0"
          }`}
        >
          <TimelineScrubber />
        </div>

        <div className={`flex items-center gap-2 shrink-0 ${practiceStageOpen ? "" : "@[1060px]:order-first"}`}>
          <button
            type="button"
            onClick={togglePlay}
            disabled={!hasSong}
            aria-label={isPlaying ? "Pause" : "Play"}
            title="Play or pause [Space]"
            className="key key-ivory inline-flex items-center justify-center w-11 h-11 rounded-full bg-[var(--accent)] enabled:hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
          </button>
          <GlassIconButton
            label="Stop"
            title={practiceStageOpen ? "Stop and review this run" : "Stop and go back to the start"}
            disabled={!hasSong}
            onClick={stopPlayback}
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </GlassIconButton>
          <div className="ml-1.5">
            <PositionReadout />
          </div>
        </div>

        <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 ${practiceStageOpen ? "flex-1" : "ml-auto @[1060px]:ml-0"}`}>
          <SpeedControl />
          <Divider />
          {practiceStageOpen ? (
            <BarRangeLoop />
          ) : (
            <GlassIconButton
              label="Loop a section"
              title="Loop a section. Press [ and ] to set the start and end."
              active={loopEnabled}
              aria-pressed={loopEnabled}
              tone="amber"
              disabled={!hasSong}
              onClick={() => setLoop(!loopEnabled)}
            >
              <Repeat className="w-4 h-4" />
            </GlassIconButton>
          )}
          {!(practiceStageOpen && practiceMode === "spotlight") && (
            <div className="flex items-center gap-1.5">
              <GlassIconButton
                label="Wait for me"
                title="Wait Mode: pauses until you play the right notes"
                active={waitMode}
                aria-pressed={waitMode}
                tone="green"
                disabled={!hasSong}
                onClick={() => setWaitMode(!waitMode)}
              >
                <Hand className="w-4 h-4" />
              </GlassIconButton>
              <GlassIconButton
                label="Metronome"
                title="Metronome [M]"
                active={metronomeEnabled}
                aria-pressed={metronomeEnabled}
                onClick={() => setMetronome(!metronomeEnabled)}
              >
                <Timer className="w-4 h-4" />
              </GlassIconButton>
            </div>
          )}
          {practiceStageOpen && (
            <>
              <Divider />
              <PracticeTools />
            </>
          )}
          <div className={practiceStageOpen ? "ml-auto" : ""}>
            <HandChips />
          </div>
        </div>
      </Glass>
    </div>
  );
};
