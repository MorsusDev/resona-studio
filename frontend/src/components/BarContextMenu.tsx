import React, { useEffect, useMemo, useState } from "react";
import { EyeOff, Minus, Pencil, Plus, Repeat, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { CleanupNotesResponse } from "../api/client";
import { midiToName } from "../midi/theory";
import { songScoreRules, type BarRange } from "../store/scoreRules";
import { useStudioStore } from "../store/studioStore";
import { ContextPopover } from "./NoteContextMenu";

const rowCls =
  "w-full flex items-center gap-2 px-3 py-2 hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent";
const chipCls =
  "h-6 px-2 rounded-sm text-[11.5px] cursor-pointer transition-colors key key-sm bg-[var(--fill)] text-[var(--color-text-secondary)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)]";
const chipOnCls = "h-6 px-2 rounded-sm text-[11.5px] cursor-pointer key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold";

interface StepperProps {
  label: string;
  value: string;
  onStep: (delta: 1 | -1) => void;
}

const Stepper: React.FC<StepperProps> = ({ label, value, onStep }) => (
  <div className="flex items-center gap-1">
    <button type="button" aria-label={`${label}: lower`} onClick={() => onStep(-1)} className={`${chipCls} px-1`}>
      <Minus className="w-3 h-3" />
    </button>
    <span title={label} className="mono-num min-w-[30px] text-center text-[12.5px] text-[var(--color-text-primary)]">
      {value}
    </span>
    <button type="button" aria-label={`${label}: higher`} onClick={() => onStep(1)} className={`${chipCls} px-1`}>
      <Plus className="w-3 h-3" />
    </button>
  </div>
);

interface BarContextMenuProps {
  x: number;
  y: number;
  range: BarRange;
  onClose: () => void;
  onAnnotate: (bar: number) => void;
}

/** Right-click menu for one bar or a bar range on the sheet music staff. */
export const BarContextMenu: React.FC<BarContextMenuProps> = ({ x, y, range, onClose, onAnnotate }) => {
  const song = useStudioStore((s) => s.currentSong);
  const selectBars = useStudioStore((s) => s.selectBars);
  const setBarClef = useStudioStore((s) => s.setBarClef);
  const setBarSplit = useStudioStore((s) => s.setBarSplit);
  const cleanupMeasureNotes = useStudioStore((s) => s.cleanupMeasureNotes);
  const setLoop = useStudioStore((s) => s.setLoop);

  const rules = useMemo(() => (song ? songScoreRules(song) : null), [song]);
  const [splitPitch, setSplitPitch] = useState(() => {
    const rule = rules?.measure_split_points.find((r) => r.start_bar <= range.start && range.start <= r.end_bar);
    return rule?.split_point ?? Number(song?.settings?.split_point ?? 60);
  });
  const [scan, setScan] = useState<CleanupNotesResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    setScan(null);
    void cleanupMeasureNotes({
      start_bar: range.start,
      end_bar: range.end,
      staff: "both",
      mode: "stem_ghosts",
      action: "preview",
    })
      .then((res) => {
        if (!cancelled) setScan(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [range.start, range.end, song?.id, song?.notes, cleanupMeasureNotes]);

  if (!song || !rules) return null;

  const bars = song.measures.map((m) => m.number);
  const firstBar = Math.min(...bars);
  const lastBar = Math.max(...bars);
  const label = range.start === range.end ? `Bar ${range.start}` : `Bars ${range.start}-${range.end}`;

  const activeClef = (staff: 1 | 2) =>
    rules.measure_clefs.find((r) => r.staff === staff && r.start_bar <= range.start && range.end <= r.end_bar)
      ?.clef ?? null;

  const hasClefRule = (staff: 1 | 2) =>
    rules.measure_clefs.some((r) => r.staff === staff && r.start_bar <= range.end && range.start <= r.end_bar);

  const run = (action: () => Promise<unknown>) => {
    onClose();
    void action().catch((err) => console.error("[Resona] Bar edit failed:", err));
  };

  const cleanup = (action: "deactivate" | "restore") =>
    run(() =>
      cleanupMeasureNotes({ start_bar: range.start, end_bar: range.end, staff: "both", mode: "stem_ghosts", action })
    );

  const loopRange = () => {
    const inRange = song.measures.filter((m) => m.number >= range.start && m.number <= range.end);
    if (inRange.length > 0) {
      setLoop(true, inRange[0].start_sec, Math.max(...inRange.map((m) => m.end_sec)));
    }
    onClose();
  };

  const openScoreTools = () => {
    const st = useStudioStore.getState();
    st.setInspectorTab("score");
    if (!st.rightOpen) st.toggleRight();
    onClose();
  };

  const ghosts = scan?.matched_count ?? 0;
  const hidden = scan?.deactivated_in_range ?? 0;

  return (
    <ContextPopover x={x} y={y} width={286} onClose={onClose}>
      <div className="px-3 py-1.5 border-b border-[var(--color-border-hairline)] flex items-center justify-between text-[12.5px]">
        <span className="font-semibold whitespace-nowrap text-[var(--color-text-primary)]">{label}</span>
        <div className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
          <Stepper
            label="First bar"
            value={String(range.start)}
            onStep={(d) =>
              selectBars({ start: Math.max(firstBar, Math.min(range.end, range.start + d)), end: range.end })
            }
          />
          <span className="text-[11px]">to</span>
          <Stepper
            label="Last bar"
            value={String(range.end)}
            onStep={(d) =>
              selectBars({ start: range.start, end: Math.min(lastBar, Math.max(range.start, range.end + d)) })
            }
          />
        </div>
      </div>

      {([1, 2] as const).map((staff) => (
        <div key={staff} className="px-3 py-1.5 flex items-center justify-between">
          <span className="text-[12.5px] text-[var(--color-text-muted)]">{staff === 1 ? "RH clef" : "LH clef"}</span>
          <div className="flex gap-1">
            {(["G", "F"] as const).map((clef) => (
              <button
                key={clef}
                type="button"
                onClick={() => run(() => setBarClef(range, staff, clef))}
                className={activeClef(staff) === clef ? chipOnCls : chipCls}
              >
                {clef === "G" ? "Treble" : "Bass"}
              </button>
            ))}
            <button
              type="button"
              disabled={!hasClefRule(staff)}
              onClick={() => run(() => setBarClef(range, staff, null))}
              title="Go back to this staff's normal clef"
              className={`${chipCls} px-1.5 disabled:opacity-35 disabled:pointer-events-none`}
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>
        </div>
      ))}

      <div
        className="px-3 py-1.5 flex items-center justify-between border-b border-[var(--color-border-hairline)]"
        title="Notes below this pitch go to the left hand, the rest to the right hand"
      >
        <span className="text-[12.5px] text-[var(--color-text-muted)]">Hand split</span>
        <div className="flex items-center gap-1.5">
          <Stepper
            label="Split pitch"
            value={midiToName(splitPitch)}
            onStep={(d) => setSplitPitch((p) => Math.max(36, Math.min(84, p + d)))}
          />
          <button type="button" onClick={() => run(() => setBarSplit(range, splitPitch))} className={chipCls}>
            Apply
          </button>
        </div>
      </div>

      <button type="button" disabled={ghosts === 0} onClick={() => cleanup("deactivate")} className={rowCls}>
        <EyeOff className="w-4 h-4 text-[var(--color-text-secondary)]" />
        {scan === null ? "Checking for ghost notes..." : `Hide Ghost Notes (${ghosts})`}
      </button>
      {hidden > 0 && (
        <button type="button" onClick={() => cleanup("restore")} className={rowCls}>
          <RotateCcw className="w-4 h-4 text-[var(--color-text-secondary)]" />
          Restore Hidden Notes ({hidden})
        </button>
      )}
      <button type="button" onClick={loopRange} className={rowCls}>
        <Repeat className="w-4 h-4 text-[var(--color-text-secondary)]" />
        Loop {label}
      </button>
      <button
        type="button"
        onClick={() => {
          onClose();
          onAnnotate(range.start);
        }}
        className={rowCls}
      >
        <Pencil className="w-4 h-4 text-[var(--color-text-secondary)]" />
        Annotate Bar {range.start}
      </button>
      <button
        type="button"
        onClick={openScoreTools}
        className={`${rowCls} border-t border-[var(--color-border-hairline)]`}
      >
        <SlidersHorizontal className="w-4 h-4 text-[var(--color-text-secondary)]" />
        More in Score Tools
      </button>
    </ContextPopover>
  );
};
