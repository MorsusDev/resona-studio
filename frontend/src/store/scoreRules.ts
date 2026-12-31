/** Per-measure clef & hand-split rules shared by the Score tab, the staff context menu, and undo. */

import type { MeasureClefRule, MeasureSplitRule, NoteEvent, ScoreRules, SongDetail } from "../api/client";

export interface BarRange {
  start: number;
  end: number;
}

/** One undo step: the notes plus the rules they were engraved with. */
export interface EditSnapshot {
  notes: NoteEvent[];
  rules: ScoreRules;
}

export function songScoreRules(song: SongDetail): ScoreRules {
  const s = song.settings ?? {};
  const s1 = String(s.staff1_clef ?? "G").toUpperCase();
  const s2 = String(s.staff2_clef ?? "auto").toUpperCase();
  return {
    staff1_clef: s1 === "F" ? "F" : "G",
    staff2_clef: s2 === "F" ? "F" : s2 === "G" ? "G" : "auto",
    measure_clefs: Array.isArray(s.measure_clefs) ? (s.measure_clefs as MeasureClefRule[]) : [],
    measure_split_points: Array.isArray(s.measure_split_points) ? (s.measure_split_points as MeasureSplitRule[]) : [],
  };
}

export function snapshotSong(song: SongDetail): EditSnapshot {
  return { notes: song.notes, rules: songScoreRules(song) };
}

export function sameScoreRules(a: ScoreRules, b: ScoreRules): boolean {
  const key = (r: ScoreRules) =>
    JSON.stringify([
      r.staff1_clef,
      r.staff2_clef,
      r.measure_clefs.map((c) => [c.start_bar, c.end_bar, c.staff, c.clef]),
      r.measure_split_points.map((p) => [p.start_bar, p.end_bar, p.split_point]),
    ]);
  return key(a) === key(b);
}

/** Cut `range` out of every matching rule, keeping the parts that stick out on either side. */
function cutRange<T extends { start_bar: number; end_bar: number }>(
  rules: T[],
  range: BarRange,
  matches: (rule: T) => boolean
): T[] {
  return rules.flatMap((r) => {
    if (!matches(r) || r.end_bar < range.start || r.start_bar > range.end) return [r];
    const parts: T[] = [];
    if (r.start_bar < range.start) parts.push({ ...r, end_bar: range.start - 1 });
    if (r.end_bar > range.end) parts.push({ ...r, start_bar: range.end + 1 });
    return parts;
  });
}

/** Set (or clear, with `clef = null`) the temporary clef of one staff over a bar range. */
export function withBarClef(
  rules: ScoreRules,
  range: BarRange,
  staff: 1 | 2,
  clef: "G" | "F" | null
): ScoreRules {
  const kept = cutRange(rules.measure_clefs, range, (r) => r.staff === staff);
  return {
    ...rules,
    measure_clefs: clef ? [...kept, { start_bar: range.start, end_bar: range.end, staff, clef }] : kept,
  };
}

export function withBarSplit(rules: ScoreRules, range: BarRange, splitPoint: number): ScoreRules {
  const kept = cutRange(rules.measure_split_points, range, () => true);
  return {
    ...rules,
    measure_split_points: [...kept, { start_bar: range.start, end_bar: range.end, split_point: splitPoint }],
  };
}

/** 1-based bar position a note starts in, matching the backend's per-bar rules (0.1 ms tolerance). */
export function barOfNote(onset: number, measures: ReadonlyArray<{ start_sec: number }>): number {
  let bar = 1;
  measures.forEach((m, idx) => {
    if (onset + 1e-4 >= m.start_sec) bar = idx + 1;
  });
  return bar;
}

/**
 * Printed bar range -> bar positions after engraving. They only differ on imported scores with
 * repeats, where playback bars are written out in full once the score is re-engraved.
 */
export function engravedBarRange(song: SongDetail, range: BarRange): BarRange {
  if (!editReplacesOriginalScore(song)) return range;
  const pos = (num: number) => {
    const idx = song.measures.findIndex((m) => m.number === num);
    return idx >= 0 ? idx + 1 : num;
  };
  const start = pos(range.start);
  return { start, end: Math.max(start, pos(range.end)) };
}

/** Imported / scanned scores keep their original engraving until the first edit re-engraves them. */
export function editReplacesOriginalScore(song: SongDetail): boolean {
  const source = String(song.settings?.source ?? "");
  return (source === "musicxml_import" || source === "omr_scan") && song.settings?.engraver_version === undefined;
}
