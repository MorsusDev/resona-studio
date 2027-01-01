import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  EyeOff,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  CleanupNotesMode,
  CleanupNotesResponse,
  MeasureClefRule,
  MeasureSplitRule,
  SongDetail,
} from "../api/client";
import { masterClock } from "../audio/masterClock";
import { midiToName } from "../midi/theory";
import { useStudioStore } from "../store/studioStore";
import { StudioSelect } from "./ui/StudioControls";

const SPLIT_PITCH_OPTIONS = Array.from({ length: 49 }, (_, idx) => {
  const midi = 36 + idx; // C2 .. C6
  return { value: String(midi), label: midiToName(midi) };
});

function currentMeasureNumber(song: SongDetail | null): number {
  if (!song || song.measures.length === 0) return 1;
  const now = masterClock.getTime();
  const found = song.measures.find((m) => now >= m.start_sec - 0.02 && now < m.end_sec);
  return found ? found.number : 1;
}

interface MeasureOverridesSectionProps {
  song: SongDetail | null;
  measureSplits: MeasureSplitRule[];
  onChangeMeasureSplits: (next: MeasureSplitRule[]) => void;
  staff1Clef: "G" | "F";
  onChangeStaff1Clef: (v: "G" | "F") => void;
  staff2Clef: "auto" | "F" | "G";
  onChangeStaff2Clef: (v: "auto" | "F" | "G") => void;
  measureClefs: MeasureClefRule[];
  onChangeMeasureClefs: (next: MeasureClefRule[]) => void;
}

export const MeasureOverridesSection: React.FC<MeasureOverridesSectionProps> = ({
  song,
  measureSplits,
  onChangeMeasureSplits,
  staff1Clef,
  onChangeStaff1Clef,
  staff2Clef,
  onChangeStaff2Clef,
  measureClefs,
  onChangeMeasureClefs,
}) => {
  const maxBar = Math.max(1, song?.measures.length ?? 1);
  const [splitsOpen, setSplitsOpen] = useState(false);
  const [clefsOpen, setClefsOpen] = useState(false);

  const [spStart, setSpStart] = useState("1");
  const [spEnd, setSpEnd] = useState("1");
  const [spPitch, setSpPitch] = useState("60");

  const [clStart, setClStart] = useState("1");
  const [clEnd, setClEnd] = useState("1");
  const [clStaff, setClStaff] = useState<"1" | "2">("2");
  const [clType, setClType] = useState<"G" | "F">("G");

  useEffect(() => {
    setSpStart("1");
    setSpEnd("1");
    setClStart("1");
    setClEnd("1");
  }, [song?.id]);

  const selectedBars = useStudioStore((s) => s.selectedBars);
  useEffect(() => {
    if (!selectedBars) return;
    setSpStart(String(selectedBars.start));
    setSpEnd(String(selectedBars.end));
    setClStart(String(selectedBars.start));
    setClEnd(String(selectedBars.end));
  }, [selectedBars]);

  const addSplitRule = () => {
    const sb = Math.max(1, Math.min(maxBar, parseInt(spStart, 10) || 1));
    const eb = Math.max(sb, Math.min(maxBar, parseInt(spEnd, 10) || sb));
    const pitch = Math.max(21, Math.min(108, parseInt(spPitch, 10) || 60));
    onChangeMeasureSplits([...measureSplits, { start_bar: sb, end_bar: eb, split_point: pitch }]);
  };

  const addClefRule = () => {
    const sb = Math.max(1, Math.min(maxBar, parseInt(clStart, 10) || 1));
    const eb = Math.max(sb, Math.min(maxBar, parseInt(clEnd, 10) || sb));
    onChangeMeasureClefs([
      ...measureClefs,
      { start_bar: sb, end_bar: eb, staff: clStaff === "1" ? 1 : 2, clef: clType },
    ]);
  };

  return (
    <div className="space-y-2.5">
      {/* Per-Measure Manual Split Points */}
      <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)]">
        <button
          type="button"
          disabled={!song}
          onClick={() => setSplitsOpen((v) => !v)}
          title="Choose where the left and right hand divide, for some bars only"
          className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-white/[0.02] cursor-pointer disabled:opacity-40"
        >
          <span className="inline-flex items-center gap-1.5">
            {splitsOpen ? <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" /> : <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />}
            Per-Measure Split Points
          </span>
          {measureSplits.length > 0 && (
            <span className="mono-num text-[11px] px-1.5 py-0.5 rounded-sm bg-[var(--color-rh)]/18 text-[var(--color-rh-bright)]">
              {measureSplits.length}
            </span>
          )}
        </button>

        {splitsOpen && song && (
          <div className="px-3 pb-3 pt-1 space-y-2 border-t border-[var(--color-border-hairline)]">
            <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
              <span>Override LH/RH split on specific bars</span>
              <button
                type="button"
                onClick={() => {
                  const b = String(currentMeasureNumber(song));
                  setSpStart(b);
                  setSpEnd(b);
                }}
                className="text-[var(--color-rh-bright)] hover:underline cursor-pointer"
              >
                Use current bar
              </button>
            </div>
            <div className="grid grid-cols-[1fr_1fr_1.3fr_auto] gap-1.5 items-center">
              <input
                type="number"
                min={1}
                max={maxBar}
                value={spStart}
                onChange={(e) => setSpStart(e.target.value)}
                placeholder="From"
                title="Start bar"
                className="h-[28px] px-2 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
              />
              <input
                type="number"
                min={1}
                max={maxBar}
                value={spEnd}
                onChange={(e) => setSpEnd(e.target.value)}
                placeholder="To"
                title="End bar"
                className="h-[28px] px-2 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
              />
              <StudioSelect
                value={spPitch}
                mono
                className="w-full"
                options={SPLIT_PITCH_OPTIONS}
                onChange={setSpPitch}
              />
              <button
                type="button"
                onClick={addSplitRule}
                className="key key-sm surface-raised flex items-center justify-center w-[28px] h-[28px] rounded-sm hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
                title="Add split rule (click Re-Engrave to apply)"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {measureSplits.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {measureSplits.map((r, idx) => (
                  <span
                    key={`${r.start_bar}-${r.end_bar}-${r.split_point}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[11px] text-[var(--color-text-primary)]"
                  >
                    {r.start_bar === r.end_bar ? `B${r.start_bar}` : `B${r.start_bar}–${r.end_bar}`}: {midiToName(r.split_point)}
                    <button
                      type="button"
                      onClick={() => onChangeMeasureSplits(measureSplits.filter((_, i) => i !== idx))}
                      className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                      title="Remove split rule"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Permanent & Temporary Per-Measure Clefs */}
      <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)]">
        <button
          type="button"
          disabled={!song}
          onClick={() => setClefsOpen((v) => !v)}
          title="Change the clef for the whole piece, or only for some bars"
          className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-white/[0.02] cursor-pointer disabled:opacity-40"
        >
          <span className="inline-flex items-center gap-1.5">
            {clefsOpen ? <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" /> : <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />}
            Clefs &amp; Temp Clefs
          </span>
          {(measureClefs.length > 0 || staff1Clef !== "G" || staff2Clef !== "auto") && (
            <span className="mono-num text-[11px] px-1.5 py-0.5 rounded-sm bg-[var(--color-lh)]/18 text-[var(--color-lh-bright)]">
              {measureClefs.length > 0 ? `${measureClefs.length} temp` : "Custom"}
            </span>
          )}
        </button>

        {clefsOpen && song && (
          <div className="px-3 pb-3 pt-1.5 space-y-2.5 border-t border-[var(--color-border-hairline)]">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-[var(--color-text-muted)] mb-1">RH Permanent</label>
                <StudioSelect<"G" | "F">
                  value={staff1Clef}
                  className="w-full"
                  options={[
                    { value: "G", label: "Treble (G)" },
                    { value: "F", label: "Bass (F)" },
                  ]}
                  onChange={onChangeStaff1Clef}
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--color-text-muted)] mb-1">LH Permanent</label>
                <StudioSelect<"auto" | "F" | "G">
                  value={staff2Clef}
                  className="w-full"
                  options={[
                    { value: "auto", label: "Auto" },
                    { value: "F", label: "Bass (F)" },
                    { value: "G", label: "Treble (G)" },
                  ]}
                  onChange={onChangeStaff2Clef}
                />
              </div>
            </div>

            <div className="space-y-1.5 pt-1 border-t border-[var(--color-border-hairline)]/60">
              <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
                <span>Temporary clef for bars</span>
                <button
                  type="button"
                  onClick={() => {
                    const b = String(currentMeasureNumber(song));
                    setClStart(b);
                    setClEnd(b);
                  }}
                  className="shrink-0 text-[var(--color-lh-bright)] hover:underline cursor-pointer"
                >
                  Use current bar
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={maxBar}
                  value={clStart}
                  onChange={(e) => setClStart(e.target.value)}
                  title="Start bar"
                  className="h-[28px] px-1.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
                />
                <input
                  type="number"
                  min={1}
                  max={maxBar}
                  value={clEnd}
                  onChange={(e) => setClEnd(e.target.value)}
                  title="End bar"
                  className="h-[28px] px-1.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
                />
              </div>
              <div className="grid grid-cols-[1fr_1.3fr_auto] gap-1.5 items-center">
                <StudioSelect<"1" | "2">
                  value={clStaff}
                  className="w-full min-w-0"
                  title="Staff to change: right hand (RH) or left hand (LH)"
                  options={[
                    { value: "1", label: "RH" },
                    { value: "2", label: "LH" },
                  ]}
                  onChange={setClStaff}
                />
                <StudioSelect<"G" | "F">
                  value={clType}
                  className="w-full min-w-0"
                  title="Clef to use in these bars. The normal clef comes back after them."
                  options={[
                    { value: "G", label: "Treble" },
                    { value: "F", label: "Bass" },
                  ]}
                  onChange={setClType}
                />
                <button
                  type="button"
                  onClick={addClefRule}
                  className="key key-sm surface-raised flex items-center justify-center w-[28px] h-[28px] rounded-sm hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
                  title="Add temporary clef (click Re-Engrave to apply)"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              {measureClefs.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {measureClefs.map((r, idx) => (
                    <span
                      key={`${r.start_bar}-${r.end_bar}-${r.staff}-${r.clef}-${idx}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[11px] text-[var(--color-text-primary)]"
                    >
                      {r.start_bar === r.end_bar ? `B${r.start_bar}` : `B${r.start_bar}–${r.end_bar}`} ·{" "}
                      {r.staff === 1 ? "RH" : "LH"} {r.clef === "G" ? "Treble" : "Bass"}
                      <button
                        type="button"
                        onClick={() => onChangeMeasureClefs(measureClefs.filter((_, i) => i !== idx))}
                        className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                        title="Remove temporary clef"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface WrongNoteCleanupCardProps {
  song: SongDetail;
}

export const WrongNoteCleanupCard: React.FC<WrongNoteCleanupCardProps> = ({ song }) => {
  const cleanupMeasureNotes = useStudioStore((s) => s.cleanupMeasureNotes);
  const busyMessage = useStudioStore((s) => s.busyMessage);

  const maxBar = Math.max(1, song.measures.length);
  const [open, setOpen] = useState(false);
  const [startBar, setStartBar] = useState("1");
  const [endBar, setEndBar] = useState("1");
  const [staff, setStaff] = useState<"both" | "R" | "L">("both");
  const [mode, setMode] = useState<CleanupNotesMode>("stem_ghosts");
  const [preview, setPreview] = useState<CleanupNotesResponse | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const totalDeactivated = useMemo(
    () => song.notes.filter((n) => n.deactivated).length,
    [song.notes]
  );

  useEffect(() => {
    setStartBar("1");
    setEndBar(String(Math.min(maxBar, 1)));
    setPreview(null);
    setNotice(null);
  }, [song.id, maxBar]);

  const selectedBars = useStudioStore((s) => s.selectedBars);
  useEffect(() => {
    if (!selectedBars) return;
    setStartBar(String(selectedBars.start));
    setEndBar(String(selectedBars.end));
  }, [selectedBars]);

  const parsedRange = useMemo(() => {
    const sb = Math.max(1, Math.min(maxBar, parseInt(startBar, 10) || 1));
    const eb = Math.max(sb, Math.min(maxBar, parseInt(endBar, 10) || sb));
    return { sb, eb };
  }, [startBar, endBar, maxBar]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void cleanupMeasureNotes({
      start_bar: parsedRange.sb,
      end_bar: parsedRange.eb,
      staff,
      mode,
      action: "preview",
    })
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, song.id, song.notes, parsedRange.sb, parsedRange.eb, staff, mode, cleanupMeasureNotes]);

  const runAction = async (action: "deactivate" | "delete" | "restore" | "delete_deactivated") => {
    try {
      const res = await cleanupMeasureNotes({
        start_bar: parsedRange.sb,
        end_bar: parsedRange.eb,
        staff,
        mode,
        action,
      });
      if (!res) return;
      const n = res.matched_count;
      const msg =
        action === "deactivate"
          ? `Deactivated ${n} note${n === 1 ? "" : "s"} (hidden from score & print).`
          : action === "delete"
            ? `Deleted ${n} wrong note${n === 1 ? "" : "s"}.`
            : action === "restore"
              ? `Restored ${n} hidden note${n === 1 ? "" : "s"}.`
              : `Permanently deleted ${n} hidden note${n === 1 ? "" : "s"}.`;
      setNotice(msg);
      window.setTimeout(() => setNotice(null), 4000);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Cleanup failed");
    }
  };

  return (
    <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Finds notes that were probably picked up by mistake, so you can hide or delete them"
        className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-white/[0.02] cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          {open ? <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" /> : <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />}
          <Scissors className="w-3.5 h-3.5 text-[var(--tone-bad)]" />
          Wrong-Note Cleanup
        </span>
        {totalDeactivated > 0 && (
          <span className="mono-num text-[11px] px-1.5 py-0.5 rounded-sm bg-[var(--fill)] text-[var(--color-text-secondary)]">
            {totalDeactivated} hidden
          </span>
        )}
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1.5 space-y-2.5 border-t border-[var(--color-border-hairline)]">
          <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
            <span>Bars to scan</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const b = String(currentMeasureNumber(song));
                  setStartBar(b);
                  setEndBar(b);
                }}
                className="text-[var(--color-rh-bright)] hover:underline cursor-pointer"
              >
                Current bar
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartBar("1");
                  setEndBar(String(maxBar));
                }}
                className="text-[var(--color-text-secondary)] hover:underline cursor-pointer"
              >
                All ({maxBar})
              </button>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-1.5">
            <input
              type="number"
              min={1}
              max={maxBar}
              value={startBar}
              onChange={(e) => setStartBar(e.target.value)}
              title="Start measure"
              className="h-[28px] px-2 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
            />
            <input
              type="number"
              min={1}
              max={maxBar}
              value={endBar}
              onChange={(e) => setEndBar(e.target.value)}
              title="End measure"
              className="h-[28px] px-2 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
            />
            <StudioSelect<"both" | "R" | "L">
              value={staff}
              className="w-full"
              options={[
                { value: "both", label: "Both" },
                { value: "R", label: "RH" },
                { value: "L", label: "LH" },
              ]}
              onChange={setStaff}
            />
          </div>

          <div>
            <label className="block text-[11px] text-[var(--color-text-muted)] mb-1">Detection Rule</label>
            <StudioSelect<CleanupNotesMode>
              value={mode}
              className="w-full"
              options={[
                { value: "stem_ghosts", label: "Same-Stem Ghosts (Safe)" },
                { value: "stem_monophonic", label: "Same-Stem Extras (Keep 1/Stem)" },
                { value: "quiet_notes", label: "Quiet / Blip Notes" },
              ]}
              onChange={setMode}
            />
          </div>

          <div className="flex items-center justify-between text-[11.5px] px-2 py-1.5 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)]">
            <span className="inline-flex items-center gap-1.5 text-[var(--color-text-secondary)]">
              <Sparkles className="w-3 h-3 text-[var(--color-lh-bright)]" />
              {preview
                ? `${preview.matched_count} wrong note${preview.matched_count === 1 ? "" : "s"} found`
                : "Scanning..."}
            </span>
            {preview && preview.deactivated_in_range > 0 && (
              <span className="mono-num text-[11px] text-[var(--color-text-muted)]">
                {preview.deactivated_in_range} hidden
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={!preview || preview.matched_count === 0 || Boolean(busyMessage)}
              onClick={() => void runAction("deactivate")}
              className="key surface-raised flex items-center justify-center gap-1 h-[30px] rounded-sm text-[11.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-35 cursor-pointer"
              title="Deactivate flagged notes so they are not printed or played (reversible)"
            >
              <EyeOff className="w-3.5 h-3.5" />
              Deactivate
            </button>
            <button
              type="button"
              disabled={!preview || preview.matched_count === 0 || Boolean(busyMessage)}
              onClick={() => void runAction("delete")}
              className="key surface-raised flex items-center justify-center gap-1 h-[30px] rounded-sm text-[11.5px] font-medium text-[var(--tone-bad)] hover:bg-rose-500/12 disabled:opacity-35 cursor-pointer"
              title="Permanently delete flagged wrong notes in this range"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          </div>

          {preview && preview.deactivated_in_range > 0 && (
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={Boolean(busyMessage)}
                onClick={() => void runAction("restore")}
                className="key key-sm surface-recessed flex items-center justify-center gap-1 h-[27px] rounded-sm text-[11px] text-[var(--tone-good)] hover:bg-[var(--fill-hover)] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Restore Hidden
              </button>
              <button
                type="button"
                disabled={Boolean(busyMessage)}
                onClick={() => void runAction("delete_deactivated")}
                className="key key-sm surface-recessed flex items-center justify-center gap-1 h-[27px] rounded-sm text-[11px] text-[var(--tone-bad)] hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Purge Hidden
              </button>
            </div>
          )}

          {notice && <p className="text-[11px] text-[var(--tone-good)] leading-snug">{notice}</p>}
        </div>
      )}
    </div>
  );
};
