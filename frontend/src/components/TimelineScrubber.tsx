import React, { useEffect, useMemo, useRef } from "react";
import { Activity } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { computeSongDifficulty } from "../midi/songAnalytics";
import { useStudioStore } from "../store/studioStore";

export const TimelineScrubber: React.FC = () => {
  const barRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const curvePlayheadRef = useRef<HTMLDivElement>(null);
  const curveCanvasRef = useRef<HTMLCanvasElement>(null);
  const playedClipRef = useRef<HTMLDivElement>(null);
  const playedBarsRef = useRef<HTMLDivElement>(null);
  const dragModeRef = useRef<"none" | "seek" | "loopA" | "loopB">("none");

  const currentSong = useStudioStore((s) => s.currentSong);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const loopStart = useStudioStore((s) => s.loopStart);
  const loopEnd = useStudioStore((s) => s.loopEnd);
  const showPerformanceCurves = useStudioStore((s) => s.showPerformanceCurves);
  const showDifficultyHeatmap = useStudioStore((s) => s.showDifficultyHeatmap);
  const backwardsChain = useStudioStore((s) => s.backwardsChain);
  const seek = useStudioStore((s) => s.seek);
  const setLoop = useStudioStore((s) => s.setLoop);
  const addBookmark = useStudioStore((s) => s.addBookmark);
  const removeBookmark = useStudioStore((s) => s.removeBookmark);
  const togglePerformanceCurves = useStudioStore((s) => s.togglePerformanceCurves);

  // GPU-composited playhead needle (0 React re-renders, 0 layout recalc of 300+ waveform/heatmap bars)
  useEffect(() => {
    let rafId = 0;
    let barWidth = barRef.current?.clientWidth || 1;
    let lastPx = -999;

    const ro = new ResizeObserver(() => {
      barWidth = Math.max(1, barRef.current?.clientWidth || 1);
      lastPx = -999;
    });
    if (barRef.current) ro.observe(barRef.current);

    const tick = () => {
      const song = useStudioStore.getState().currentSong;
      const el = playheadRef.current;
      const cEl = curvePlayheadRef.current;
      if (song && song.duration_sec > 0) {
        const frac = Math.max(0, Math.min(1, masterClock.getTime() / song.duration_sec));
        const px = Math.round(frac * barWidth * 2) * 0.5;
        if (px !== lastPx) {
          lastPx = px;
          const xform = `translate3d(${px}px, 0, 0)`;
          if (el) el.style.transform = xform;
          if (cEl) cEl.style.transform = xform;
          // Reveal the bright waveform up to the playhead (two opposing transforms, no layout)
          if (playedClipRef.current) playedClipRef.current.style.transform = `translate3d(${px - barWidth}px, 0, 0)`;
          if (playedBarsRef.current) playedBarsRef.current.style.transform = `translate3d(${barWidth - px}px, 0, 0)`;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const bpmStats = useMemo(() => {
    const ms = currentSong?.measures ?? [];
    const bpms = ms.map((m) => m.bpm).filter((b): b is number => typeof b === "number" && b > 20 && b < 320);
    if (bpms.length < 2) return null;
    return { min: Math.round(Math.min(...bpms)), max: Math.round(Math.max(...bpms)) };
  }, [currentSong?.id, currentSong?.measures]);

  const difficulty = useMemo(() => {
    if (!currentSong) return null;
    return computeSongDifficulty(
      currentSong.notes,
      currentSong.measures,
      currentSong.bpm,
      currentSong.key_signature
    );
  }, [currentSong?.id, currentSong?.notes, currentSong?.measures, currentSong?.bpm, currentSong?.key_signature]);

  // Draw collapsible Expressive Performance Curves (Rubato BPM + RH/LH Dynamics + CC64 Pedal)
  useEffect(() => {
    if (!showPerformanceCurves || !currentSong) return;
    const canvas = curveCanvasRef.current;
    if (!canvas) return;

    const renderCurves = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth));
      const h = Math.max(1, Math.floor(canvas.clientHeight));
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const dur = Math.max(0.5, currentSong.duration_sec);

      // 1. CC64 Sustain Pedal fill along bottom
      const peds = currentSong.pedals ?? [];
      if (peds.length > 1) {
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let i = 0; i < peds.length; i++) {
          const x = (peds[i].time / dur) * w;
          const y = h - peds[i].cc64 * (h * 0.38);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = "rgba(236, 234, 228, 0.11)";
        ctx.fill();
      }

      // 2. Rolling RH / LH velocity dynamics curves
      const bins = Math.min(180, Math.max(48, Math.floor(w / 6)));
      const rhSum = new Float32Array(bins);
      const rhCnt = new Float32Array(bins);
      const lhSum = new Float32Array(bins);
      const lhCnt = new Float32Array(bins);
      for (const n of currentSong.notes) {
        const b = Math.min(bins - 1, Math.max(0, Math.floor((n.onset / dur) * bins)));
        if (n.hand === "L") {
          lhSum[b] += n.velocity / 127;
          lhCnt[b] += 1;
        } else {
          rhSum[b] += n.velocity / 127;
          rhCnt[b] += 1;
        }
      }

      const drawHandCurve = (sum: Float32Array, cnt: Float32Array, stroke: string) => {
        ctx.beginPath();
        let started = false;
        let smooth = 0.5;
        for (let i = 0; i < bins; i++) {
          const raw = cnt[i] > 0 ? sum[i] / cnt[i] : smooth * 0.92;
          smooth = started ? smooth * 0.58 + raw * 0.42 : raw;
          const x = ((i + 0.5) / bins) * w;
          const y = h - 4 - smooth * (h - 14);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      };
      drawHandCurve(lhSum, lhCnt, "rgba(216, 150, 78, 0.65)");
      drawHandCurve(rhSum, rhCnt, "rgba(111, 163, 214, 0.72)");

      // 3. Rubato BPM tempo curve from measures
      const ms = currentSong.measures ?? [];
      const validMs = ms.filter((m) => typeof m.bpm === "number" && (m.bpm ?? 0) > 20);
      if (validMs.length >= 2) {
        const vals = validMs.map((m) => m.bpm as number);
        const minB = Math.min(...vals);
        const maxB = Math.max(...vals);
        const span = Math.max(12, maxB - minB);
        ctx.beginPath();
        validMs.forEach((m, idx) => {
          const midT = (m.start_sec + m.end_sec) * 0.5;
          const x = (midT / dur) * w;
          const norm = ((m.bpm as number) - minB) / span;
          const y = h - 8 - norm * (h - 18);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = "rgba(236, 234, 228, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    renderCurves();
    const ro = new ResizeObserver(renderCurves);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [showPerformanceCurves, currentSong]);

  const secFromPointer = (clientX: number): number => {
    const el = barRef.current;
    if (!el || !currentSong) return 0;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return frac * currentSong.duration_sec;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, mode: "seek" | "loopA" | "loopB") => {
    if (!currentSong || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragModeRef.current = mode;
    const t = secFromPointer(e.clientX);
    if (mode === "seek") seek(t);
    else if (mode === "loopA") setLoop(true, Math.min(t, loopEnd - 0.5), loopEnd);
    else if (mode === "loopB") setLoop(true, loopStart, Math.max(t, loopStart + 0.5));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragModeRef.current === "none" || !currentSong) return;
    const t = secFromPointer(e.clientX);
    if (dragModeRef.current === "seek") seek(t);
    else if (dragModeRef.current === "loopA") setLoop(true, Math.min(t, loopEnd - 0.5), loopEnd);
    else if (dragModeRef.current === "loopB") setLoop(true, loopStart, Math.max(t, loopStart + 0.5));
  };

  const handlePointerUp = () => {
    dragModeRef.current = "none";
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!currentSong) return;
    const t = secFromPointer(e.clientX);
    void addBookmark(t);
  };

  const dur = currentSong?.duration_sec || 1;
  const loopAPct = (loopStart / dur) * 100;
  const loopBPct = (loopEnd / dur) * 100;
  const waveform = currentSong?.waveform ?? [];
  const waveformBars = waveform.map((v, i) => (
    <div
      key={i}
      className="flex-1 bg-[var(--color-text-primary)] rounded-full"
      style={{ height: `${Math.max(10, Math.round(v * 84))}%` }}
    />
  ));
  const bookmarks = currentSong?.bookmarks ?? [];
  const mastery = currentSong?.mastery ?? {};
  const measures = currentSong?.measures ?? [];

  return (
    <div className="group/timeline no-print flex flex-col w-full shrink-0 select-none">
      <div
        ref={barRef}
        onPointerDown={(e) => handlePointerDown(e, "seek")}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onContextMenu={handleContextMenu}
        className="relative h-10 w-full rounded-md overflow-hidden cursor-pointer"
        title="Click or drag to scrub · Right-click or press [B] to drop a section bookmark"
      >
      {/* Waveform: dim ahead of the playhead, bright behind it */}
      <div className="absolute inset-0 flex items-center gap-[1px] opacity-35 pointer-events-none">{waveformBars}</div>
      <div
        ref={playedClipRef}
        className="absolute inset-0 overflow-hidden pointer-events-none will-change-transform"
        style={{ transform: "translate3d(-100%, 0, 0)" }}
      >
        <div
          ref={playedBarsRef}
          className="absolute inset-0 flex items-center gap-[1px] opacity-95 will-change-transform"
          style={{ transform: "translate3d(100%, 0, 0)" }}
        >
          {waveformBars}
        </div>
      </div>

      {/* Auto-Difficulty Heatmap along top edge (calm cerulean -> amber -> crimson by bar difficulty) */}
      {showDifficultyHeatmap && difficulty && measures.length > 0 && (
        <div
          className="pointer-events-none absolute left-0 right-0 top-0 h-[3px] rounded-full overflow-hidden"
          title={`Difficulty Heatmap · Henle ${difficulty.henle}/9 (${difficulty.abrsm})`}
        >
          {measures.map((m) => {
            const d = difficulty.perMeasure[m.number] ?? 0;
            if (d < 0.08) return null;
            const left = (m.start_sec / dur) * 100;
            const w = ((m.end_sec - m.start_sec) / dur) * 100;
            const bg =
              d >= 0.68
                ? "bg-[var(--color-midi-miss)]/90"
                : d >= 0.4
                ? "bg-[var(--color-lh)]/85"
                : "bg-[var(--color-rh)]/55";
            return <div key={m.number} style={{ left: `${left}%`, width: `${w}%` }} className={`absolute top-0 bottom-0 ${bg}`} />;
          })}
        </div>
      )}

      {/* Backwards Chaining Target Span Marker */}
      {currentSong && backwardsChain?.active && measures.length > 0 && (() => {
        const mStart = measures.find((m) => m.number === backwardsChain.targetStartBar);
        const mEnd = measures.find((m) => m.number === backwardsChain.targetEndBar);
        if (!mStart || !mEnd) return null;
        const left = (mStart.start_sec / dur) * 100;
        const width = Math.max(0.6, ((mEnd.end_sec - mStart.start_sec) / dur) * 100);
        return (
          <div
            style={{ left: `${left}%`, width: `${width}%` }}
            className="pointer-events-none absolute top-[3px] bottom-[3px] border border-dashed border-[var(--color-lh)]/55 rounded-[2px]"
          />
        );
      })()}

      {/* Subtle 2.5px Bar-by-Bar Mastery Heatmap along bottom edge (only renders practiced bars) */}
      {measures.length > 0 && Object.keys(mastery).length > 0 && (
        <div className="pointer-events-none absolute left-0 right-0 bottom-0 h-[3px] rounded-full overflow-hidden">
          {measures.map((m) => {
            const pct = mastery[String(m.number)];
            if (pct === undefined) return null;
            const left = (m.start_sec / dur) * 100;
            const w = ((m.end_sec - m.start_sec) / dur) * 100;
            const bg =
              pct >= 85 ? "bg-[var(--color-midi-hit)]" : pct >= 60 ? "bg-[var(--color-warn)]" : "bg-[var(--color-midi-miss)]";
            return <div key={m.number} style={{ left: `${left}%`, width: `${w}%` }} className={`absolute top-0 bottom-0 ${bg}`} />;
          })}
        </div>
      )}

      {/* Warm Amber A-B Loop Bracket */}
      {currentSong && loopEnabled && (
        <div
          style={{ left: `${loopAPct}%`, width: `${Math.max(0.6, loopBPct - loopAPct)}%` }}
          className="absolute top-[2px] bottom-[2px] bg-[var(--color-lh)]/14 border-x-[1.5px] border-[var(--color-lh)]/80 rounded-[2px]"
        >
          <div
            onPointerDown={(e) => handlePointerDown(e, "loopA")}
            className="absolute -left-2 top-0 bottom-0 w-4 cursor-ew-resize"
            title="Drag Loop Start (A)"
          >
            <span className="absolute left-[7px] top-0 w-2 h-[2px] bg-[var(--color-lh)]" />
            <span className="absolute left-[7px] bottom-0 w-2 h-[2px] bg-[var(--color-lh)]" />
          </div>
          <div
            onPointerDown={(e) => handlePointerDown(e, "loopB")}
            className="absolute -right-2 top-0 bottom-0 w-4 cursor-ew-resize"
            title="Drag Loop End (B)"
          >
            <span className="absolute right-[7px] top-0 w-2 h-[2px] bg-[var(--color-lh)]" />
            <span className="absolute right-[7px] bottom-0 w-2 h-[2px] bg-[var(--color-lh)]" />
          </div>
        </div>
      )}

      {/* Section Bookmarks */}
      {bookmarks.map((bm) => {
        const leftPct = (bm.time_sec / dur) * 100;
        return (
          <button
            key={bm.id}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              seek(bm.time_sec);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void removeBookmark(bm.id);
            }}
            style={{ left: `${leftPct}%` }}
            className="group absolute top-0 bottom-0 w-2 -ml-1 flex flex-col items-center cursor-pointer z-10"
            title={`${bm.label} — click to jump · right-click to remove`}
          >
            <span className="w-2 h-2 rounded-full bg-[var(--color-text-primary)] mt-0.5 shadow" />
            <span className="flex-1 w-px bg-[var(--color-text-primary)]/35 group-hover:bg-[var(--color-text-primary)]" />
          </button>
        );
      })}

      {/* Crisp Off-White Playhead Needle (GPU-composited) */}
      <div
        ref={playheadRef}
        className="pointer-events-none absolute top-0 bottom-0 left-0 w-[2px] rounded-full bg-[var(--color-text-primary)] shadow-[0_0_6px_rgba(0,0,0,0.5)] will-change-transform"
        style={{ transform: "translate3d(0px, 0, 0)" }}
      />

      {/* Tiny Collapsible Performance Curves Toggle (top-right corner) */}
      {currentSong && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            togglePerformanceCurves();
          }}
          className={`absolute right-0 top-1/2 -translate-y-1/2 z-20 inline-flex items-center justify-center w-7 h-7 rounded-full transition-[opacity,color] cursor-pointer bg-[var(--surface-solid)] focus-visible:opacity-100 group-hover/timeline:opacity-100 ${
            showPerformanceCurves ? "text-[var(--color-rh-bright)]" : "opacity-0 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          }`}
          title={showPerformanceCurves ? "Hide tempo, dynamics and pedal curves" : "Show tempo, dynamics and pedal curves"}
        >
          <Activity className="w-3.5 h-3.5" />
        </button>
      )}
    </div>

      {/* Collapsible Expressive Performance Curves Micro-Lane */}
      {showPerformanceCurves && currentSong && (
        <div
          onPointerDown={(e) => handlePointerDown(e, "seek")}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className="relative h-[54px] w-full mt-1 rounded-md bg-[var(--well)] overflow-hidden cursor-pointer"
          title="Performance Curves: Rubato BPM (white), RH (blue), LH (amber), Sustain Pedal (fill)"
        >
          <canvas ref={curveCanvasRef} className="block w-full h-full pointer-events-none" />
          <div className="pointer-events-none absolute top-1 left-2 flex items-center gap-2.5 text-[10.5px] mono-num text-[var(--color-text-muted)]">
            <span className="text-[var(--color-text-primary)]/85">
              {bpmStats ? `Rubato ${bpmStats.min}–${bpmStats.max} BPM` : `${Math.round(currentSong.bpm)} BPM`}
            </span>
            <span className="text-[var(--color-rh-bright)]">RH</span>
            <span className="text-[var(--color-lh-bright)]">LH</span>
            <span>Ped</span>
          </div>
          <div
            ref={curvePlayheadRef}
            className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-[var(--color-text-primary)]/85 will-change-transform"
            style={{ transform: "translate3d(0px, 0, 0)" }}
          />
        </div>
      )}
    </div>
  );
};
