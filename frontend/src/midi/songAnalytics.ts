/**
 * Resona Studio Song Analytics & Practice Science Engine:
 * - Automatic Difficulty Grading (Henle 1–9 / ABRSM Grade estimate + per-measure difficulty heatmap)
 * - Automatic Song Structure Detection (12-bin bar chroma self-similarity + novelty -> Auto-Bookmarks)
 * - Conservatory Rhythmic Variation Engine (Long-Short dotted, Short-Long Lombardic, 4+1 Grouping)
 */

import type { BookmarkItem, MeasureMeta, NoteEvent } from "../api/client";

export type RhythmicVariationMode = "straight" | "long_short" | "short_long" | "group_4";

export const RHYTHMIC_VARIATIONS: ReadonlyArray<{ id: RhythmicVariationMode; label: string; hint: string }> = [
  { id: "straight", label: "Straight", hint: "Original written rhythm" },
  { id: "long_short", label: "Long–Short", hint: "Dotted rhythm (3:1 feel) for finger evenness" },
  { id: "short_long", label: "Short–Long", hint: "Lombardic (1:3 feel) to target weak fingers" },
  { id: "group_4", label: "4+1 Pause", hint: "Sprint 4 subdivisions, rest on beat anchor" },
];

export interface SongDifficultyAnalysis {
  henle: number; // 1..9
  abrsm: string; // "Prep", "Grade 1".."Grade 8", "DipABRSM"
  score01: number; // 0..1
  peakBar: number | null;
  perMeasure: Record<number, number>; // measureNumber -> 0..1 difficulty
  factors: {
    densityNps: number;
    maxHandSpan: number;
    avgPolyphony: number;
    jumpRate: number;
  };
}

const KEY_ACCIDENTALS: Record<string, number> = {
  "C Major": 0, "A Minor": 0,
  "G Major": 1, "E Minor": 1, "F Major": 1, "D Minor": 1,
  "D Major": 2, "B Minor": 2, "Bb Major": 2, "G Minor": 2,
  "A Major": 3, "F# Minor": 3, "Eb Major": 3, "C Minor": 3,
  "E Major": 4, "C# Minor": 4, "Ab Major": 4, "F Minor": 4,
  "B Major": 5, "G# Minor": 5, "Db Major": 5, "Bb Minor": 5,
  "F# Major": 6, "Eb Minor": 6,
};

export function computeSongDifficulty(
  notes: NoteEvent[],
  measures: MeasureMeta[],
  bpm: number,
  keySignature = "C Major"
): SongDifficultyAnalysis {
  if (!notes.length || !measures.length) {
    return {
      henle: 1,
      abrsm: "Prep",
      score01: 0,
      peakBar: null,
      perMeasure: {},
      factors: { densityNps: 0, maxHandSpan: 0, avgPolyphony: 0, jumpRate: 0 },
    };
  }

  const perMeasure: Record<number, number> = {};
  let totalDur = 0;
  let globalMaxSpan = 0;
  let totalJumps = 0;
  let totalTransitions = 0;
  let polySum = 0;
  let polySamples = 0;

  let mPtr = 0;
  const notesByMeasure = new Map<number, NoteEvent[]>();
  for (const n of notes) {
    while (mPtr + 1 < measures.length && n.onset >= measures[mPtr].end_sec) {
      mPtr++;
    }
    const mNum = measures[Math.min(mPtr, measures.length - 1)].number;
    const arr = notesByMeasure.get(mNum) ?? [];
    arr.push(n);
    notesByMeasure.set(mNum, arr);
  }

  const barScores: Array<{ num: number; raw: number }> = [];

  for (const m of measures) {
    const dur = Math.max(0.4, m.end_sec - m.start_sec);
    totalDur += dur;
    const mNotes = notesByMeasure.get(m.number) ?? [];
    if (mNotes.length === 0) {
      perMeasure[m.number] = 0;
      continue;
    }

    const nps = mNotes.length / dur;
    let barSpan = 0;
    let barJumps = 0;
    let barPolySum = 0;
    let clusters = 0;

    // Group into simultaneous chord clusters (<=45ms) per hand to measure hand stretches & leaps
    for (const hand of ["R", "L"] as const) {
      const hNotes = mNotes.filter((n) => n.hand === hand);
      let prevCenter: number | null = null;
      let idx = 0;
      while (idx < hNotes.length) {
        const t0 = hNotes[idx].onset;
        let minP = hNotes[idx].pitch;
        let maxP = hNotes[idx].pitch;
        let count = 1;
        idx++;
        while (idx < hNotes.length && hNotes[idx].onset - t0 <= 0.045) {
          minP = Math.min(minP, hNotes[idx].pitch);
          maxP = Math.max(maxP, hNotes[idx].pitch);
          count++;
          idx++;
        }
        const span = maxP - minP;
        barSpan = Math.max(barSpan, span);
        globalMaxSpan = Math.max(globalMaxSpan, span);
        barPolySum += count;
        clusters += 1;

        const center = (minP + maxP) * 0.5;
        if (prevCenter !== null) {
          const leap = Math.abs(center - prevCenter);
          totalTransitions += 1;
          if (leap >= 10) {
            barJumps += 1;
            totalJumps += 1;
          }
        }
        prevCenter = center;
      }
    }

    const avgPoly = clusters > 0 ? barPolySum / clusters : 1;
    polySum += barPolySum;
    polySamples += clusters;

    // Normalize individual measure difficulty into [0, 1]
    const densityF = Math.min(1, nps / 12.5);
    const spanF = Math.min(1, Math.max(0, (barSpan - 5) / 10));
    const polyF = Math.min(1, Math.max(0, (avgPoly - 1) / 3.0));
    const jumpF = Math.min(1, barJumps / 4.0);
    const raw = Math.min(1, densityF * 0.42 + spanF * 0.22 + polyF * 0.18 + jumpF * 0.18);
    perMeasure[m.number] = Math.round(raw * 1000) / 1000;
    barScores.push({ num: m.number, raw });
  }

  const sortedRaw = barScores.map((b) => b.raw).sort((a, b) => a - b);
  const p75 = sortedRaw.length ? sortedRaw[Math.floor(sortedRaw.length * 0.75)] : 0;
  const p92 = sortedRaw.length ? sortedRaw[Math.min(sortedRaw.length - 1, Math.floor(sortedRaw.length * 0.92))] : 0;
  const accCount = KEY_ACCIDENTALS[keySignature] ?? 1;
  const keyBonus = Math.min(0.12, accCount * 0.018);
  const tempoBonus = bpm > 132 ? Math.min(0.1, (bpm - 132) / 600) : 0;

  const overall = Math.max(0.05, Math.min(1.0, p75 * 0.55 + p92 * 0.35 + keyBonus + tempoBonus));
  const henle = Math.max(1, Math.min(9, Math.round(1 + overall * 8)));

  let abrsm = "Grade 1";
  if (henle <= 1) abrsm = "Prep / Gr. 1";
  else if (henle === 2) abrsm = "Grade 2–3";
  else if (henle === 3) abrsm = "Grade 4";
  else if (henle === 4) abrsm = "Grade 5";
  else if (henle === 5) abrsm = "Grade 6";
  else if (henle === 6) abrsm = "Grade 7";
  else if (henle === 7) abrsm = "Grade 8";
  else if (henle === 8) abrsm = "DipABRSM";
  else abrsm = "FRSM Concert";

  const peak = barScores.reduce<{ num: number | null; raw: number }>(
    (acc, cur) => (cur.raw > acc.raw ? cur : acc),
    { num: null, raw: -1 }
  );

  return {
    henle,
    abrsm,
    score01: Math.round(overall * 1000) / 1000,
    peakBar: peak.num,
    perMeasure,
    factors: {
      densityNps: Math.round((notes.length / Math.max(1, totalDur)) * 10) / 10,
      maxHandSpan: globalMaxSpan,
      avgPolyphony: Math.round((polySum / Math.max(1, polySamples)) * 10) / 10,
      jumpRate: Math.round((totalJumps / Math.max(1, totalTransitions)) * 100),
    },
  };
}

/**
 * Automatic Song Structure Detection (Auto-Bookmarks):
 * Computes 12-bin pitch-class chroma vectors per measure, evaluates a checkerboard
 * self-similarity novelty curve across 4-bar windows, detects structural boundaries,
 * and clusters repeated sections into readable labels (Intro, Section A, Section B, A', Coda).
 */
export function detectAutoBookmarks(notes: NoteEvent[], measures: MeasureMeta[]): BookmarkItem[] {
  const nBars = measures.length;
  if (nBars < 8 || notes.length < 16) {
    return measures.length > 0
      ? [{ id: "bm_auto_1", time_sec: measures[0].start_sec, label: "Bar 1 · Opening" }]
      : [];
  }

  // 1. Build L2-normalized 12-bin chroma + note density feature vector per measure
  const barFeats: Float32Array[] = Array.from({ length: nBars }, () => new Float32Array(13));
  let mIdx = 0;
  for (const n of notes) {
    while (mIdx + 1 < nBars && n.onset >= measures[mIdx].end_sec) mIdx++;
    const vec = barFeats[Math.min(mIdx, nBars - 1)];
    const dur = Math.max(0.05, Math.min(2.0, n.offset - n.onset));
    const weight = (n.velocity / 127) * (0.4 + dur);
    vec[((n.pitch % 12) + 12) % 12] += weight;
    vec[12] += 0.15;
  }
  for (const vec of barFeats) {
    let norm = 0;
    for (let k = 0; k < 13; k++) norm += vec[k] * vec[k];
    norm = Math.sqrt(norm);
    if (norm > 1e-5) {
      for (let k = 0; k < 13; k++) vec[k] /= norm;
    }
  }

  const cosSim = (a: Float32Array, b: Float32Array): number => {
    let dot = 0;
    for (let k = 0; k < 13; k++) dot += a[k] * b[k];
    return dot;
  };

  // 2. Compute novelty score at each measure boundary using a symmetric L-bar kernel
  const L = nBars >= 32 ? 4 : 2;
  const novelty = new Float32Array(nBars);
  for (let i = L; i < nBars - L; i++) {
    let within = 0;
    let across = 0;
    let wCnt = 0;
    let aCnt = 0;
    for (let p = i - L; p < i; p++) {
      for (let q = i - L; q < i; q++) {
        within += cosSim(barFeats[p], barFeats[q]);
        wCnt++;
      }
      for (let q = i; q < i + L; q++) {
        across += cosSim(barFeats[p], barFeats[q]);
        aCnt++;
      }
    }
    for (let p = i; p < i + L; p++) {
      for (let q = i; q < i + L; q++) {
        within += cosSim(barFeats[p], barFeats[q]);
        wCnt++;
      }
    }
    novelty[i] = Math.max(0, within / Math.max(1, wCnt) - across / Math.max(1, aCnt));
  }

  // 3. Pick top local novelty peaks spaced at least minGap bars apart (favoring 4-bar phrases)
  const minGap = nBars >= 40 ? 8 : 4;
  const maxSections = Math.min(8, Math.max(3, Math.floor(nBars / 8) + 1));
  const candidates: Array<{ barIdx: number; score: number }> = [];
  for (let i = L; i < nBars - L; i++) {
    if (novelty[i] <= 0.04) continue;
    if (novelty[i] >= novelty[i - 1] && novelty[i] >= novelty[i + 1]) {
      const phraseBoost = i % 4 === 0 ? 1.18 : 1.0;
      candidates.push({ barIdx: i, score: novelty[i] * phraseBoost });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const boundaries: number[] = [0];
  for (const c of candidates) {
    if (boundaries.length >= maxSections) break;
    if (boundaries.every((b) => Math.abs(b - c.barIdx) >= minGap)) {
      boundaries.push(c.barIdx);
    }
  }
  boundaries.sort((a, b) => a - b);

  // 4. Average chroma per segment to label repeated sections (A, B, A', Coda)
  const segProfiles: Float32Array[] = boundaries.map((startIdx, idx) => {
    const endIdx = idx + 1 < boundaries.length ? boundaries[idx + 1] : nBars;
    const avg = new Float32Array(13);
    for (let b = startIdx; b < endIdx; b++) {
      for (let k = 0; k < 13; k++) avg[k] += barFeats[b][k];
    }
    let norm = 0;
    for (let k = 0; k < 13; k++) norm += avg[k] * avg[k];
    norm = Math.sqrt(norm) || 1;
    for (let k = 0; k < 13; k++) avg[k] /= norm;
    return avg;
  });

  const prototypes: Array<{ letter: string; vec: Float32Array; count: number }> = [];
  const letters = ["A", "B", "C", "D", "E", "F"];
  const bookmarks: BookmarkItem[] = [];

  boundaries.forEach((bIdx, sIdx) => {
    const m = measures[bIdx];
    const nextIdx = sIdx + 1 < boundaries.length ? boundaries[sIdx + 1] : nBars;
    const spanBars = nextIdx - bIdx;
    const vec = segProfiles[sIdx];

    let label: string;
    if (sIdx === 0 && spanBars <= 4 && boundaries.length >= 3) {
      label = "Intro";
    } else if (sIdx === boundaries.length - 1 && spanBars <= 6 && boundaries.length >= 3) {
      label = "Coda";
    } else {
      let matched: { letter: string; vec: Float32Array; count: number } | null = null;
      let bestSim = 0.86;
      for (const proto of prototypes) {
        const sim = cosSim(vec, proto.vec);
        if (sim > bestSim) {
          bestSim = sim;
          matched = proto;
        }
      }
      if (matched) {
        matched.count += 1;
        label = `Section ${matched.letter}'`;
      } else {
        const letter = letters[prototypes.length % letters.length];
        prototypes.push({ letter, vec, count: 1 });
        label = `Section ${letter}`;
      }
    }

    bookmarks.push({
      id: `bm_auto_${m.number}_${sIdx}`,
      time_sec: Math.round(m.start_sec * 100) / 100,
      label: `${label} (Bar ${m.number})`,
    });
  });

  return bookmarks;
}

/**
 * Conservatory Rhythmic Variation Engine:
 * Non-destructively warps note timings inside each beat so even eighth/sixteenth passages
 * become Long–Short (dotted), Short–Long (Lombardic), or 4+1 pause grouping drills.
 */
export function warpTimeForRhythmicVariation(
  t: number,
  mode: RhythmicVariationMode,
  measures: MeasureMeta[],
  fallbackBpm: number
): number {
  if (mode === "straight" || t < 0) return t;

  // Locate local beat length (quarter note)
  let beatSec = 60 / Math.max(30, fallbackBpm || 120);
  let anchorSec = 0;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i];
    if (t >= m.start_sec && t < m.end_sec) {
      anchorSec = m.start_sec;
      const mBpm = m.bpm && m.bpm > 25 ? m.bpm : fallbackBpm || 120;
      beatSec = 60 / mBpm;
      break;
    }
  }

  const rel = t - anchorSec;
  const beatIdx = Math.floor(rel / beatSec);
  const beatStart = anchorSec + beatIdx * beatSec;
  const frac = Math.max(0, Math.min(0.9999, (rel - beatIdx * beatSec) / beatSec));

  let warpedFrac = frac;
  if (mode === "long_short") {
    // 0.0 -> 0.0, 0.5 -> 0.72, 1.0 -> 1.0 (classic 3:1 dotted swing feel)
    warpedFrac = frac < 0.5 ? frac * 1.44 : 0.72 + (frac - 0.5) * 0.56;
  } else if (mode === "short_long") {
    // 0.0 -> 0.0, 0.5 -> 0.28, 1.0 -> 1.0 (Lombardic snap)
    warpedFrac = frac < 0.5 ? frac * 0.56 : 0.28 + (frac - 0.5) * 1.44;
  } else if (mode === "group_4") {
    // Compress 4 subdivisions into first 68% of beat, holding a breathing pause on the final 32%
    warpedFrac = Math.min(0.96, frac * 0.68);
  }

  return Math.round((beatStart + warpedFrac * beatSec) * 10000) / 10000;
}

export function applyRhythmicVariationToNotes(
  notes: NoteEvent[],
  mode: RhythmicVariationMode,
  measures: MeasureMeta[],
  fallbackBpm: number
): NoteEvent[] {
  if (mode === "straight" || notes.length === 0) return notes;
  return notes
    .map((n) => {
      const onset = warpTimeForRhythmicVariation(n.onset, mode, measures, fallbackBpm);
      const rawOff = warpTimeForRhythmicVariation(n.offset, mode, measures, fallbackBpm);
      const offset = Math.max(onset + 0.05, rawOff);
      return { ...n, onset, offset };
    })
    .sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
}

/**
 * Easy Piano Auto-Simplification Engine (Non-Destructive Arrangement Modes):
 * - "original": full transcribed/engraved notes
 * - "block_chords": Early Intermediate — top RH melody skyline + clean LH chord blocks on strong beats
 * - "simple_bass": Beginner — clean RH melody + sustained LH root/fifth bass notes on bar downbeats
 */
export type ArrangementMode = "original" | "block_chords" | "simple_bass";

export const ARRANGEMENT_MODES: ReadonlyArray<{ id: ArrangementMode; label: string; hint: string }> = [
  { id: "original", label: "Original", hint: "Full piece notes" },
  { id: "block_chords", label: "Easy (Chords)", hint: "Melody + clean LH block chords" },
  { id: "simple_bass", label: "Beginner (Bass)", hint: "Melody + single root bass notes" },
];

const TRIAD_TEMPLATES: ReadonlyArray<{ intervals: readonly [number, number, number]; bonus: number }> = [
  { intervals: [0, 4, 7], bonus: 1.2 },
  { intervals: [0, 3, 7], bonus: 1.2 },
  { intervals: [0, 3, 6], bonus: 0.45 },
  { intervals: [0, 5, 7], bonus: 0.2 },
];

function detectSegmentTriadTs(
  segNotes: NoteEvent[],
  lhNotes: NoteEvent[]
): { rootPc: number; intervals: readonly [number, number, number] } | null {
  const pool = segNotes.length >= 3 ? segNotes : lhNotes;
  if (pool.length === 0) return null;

  const pcW = new Array<number>(12).fill(0);
  let lowestPitch = 128;
  for (const n of pool) {
    if (n.pitch < lowestPitch) lowestPitch = n.pitch;
  }
  const bassPc = lowestPitch % 12;
  let totalW = 0;
  for (const n of pool) {
    const dur = Math.max(0.06, n.offset - n.onset);
    const velW = 0.6 + 0.4 * (n.velocity / 127);
    const isBass = n.pitch <= lowestPitch + 2 || (n.pitch < 55 && n.hand === "L");
    const w = dur * velW * (isBass ? 2.2 : 1.0);
    pcW[n.pitch % 12] += w;
    totalW += w;
  }
  if (totalW <= 1e-6) return null;

  const activePcs: number[] = [];
  for (let pc = 0; pc < 12; pc++) {
    if (pcW[pc] / totalW >= 0.07) activePcs.push(pc);
  }
  const activeSet = new Set(activePcs);

  let bestScore = -1e9;
  let best: { rootPc: number; intervals: readonly [number, number, number] } | null = null;
  if (activePcs.length >= 3) {
    for (const root of activePcs) {
      for (const tmpl of TRIAD_TEMPLATES) {
        const pcs = tmpl.intervals.map((iv) => (root + iv) % 12);
        if (!pcs.every((pc) => activeSet.has(pc))) continue;
        const cov = pcs.reduce((s, pc) => s + pcW[pc], 0) / totalW;
        if (cov < 0.66) continue;
        let sc = cov * 10 + tmpl.bonus;
        if (root === bassPc) sc += 1.6;
        else if (pcs.includes(bassPc)) sc += 0.6;
        else sc -= 1.0;
        if (sc > bestScore) {
          bestScore = sc;
          best = { rootPc: root, intervals: tmpl.intervals };
        }
      }
    }
  }
  if (best) return best;

  const relSet = new Set(segNotes.map((n) => (n.pitch - bassPc + 120) % 12));
  const intervals: readonly [number, number, number] =
    relSet.has(3) && !relSet.has(4) ? (relSet.has(6) && !relSet.has(7) ? [0, 3, 6] : [0, 3, 7]) : [0, 4, 7];
  return { rootPc: bassPc, intervals };
}

function voiceLeadBassTs(rootPc: number, prevBass: number | null, low = 36, high = 53): number {
  const cands: number[] = [];
  for (let p = low; p <= high; p++) {
    if (p % 12 === rootPc) cands.push(p);
  }
  if (cands.length === 0) {
    let p = 36 + rootPc;
    while (p > high && p - 12 >= 28) p -= 12;
    return p;
  }
  const target = prevBass ?? 45;
  return cands.reduce((best, p) =>
    Math.abs(p - target) < Math.abs(best - target) ||
    (Math.abs(p - target) === Math.abs(best - target) && Math.abs(p - 45) < Math.abs(best - 45))
      ? p
      : best
  );
}

function voiceLeadTriadTs(
  rootPc: number,
  intervals: readonly [number, number, number],
  prevVoicing: number[] | null,
  low = 48,
  high = 64
): number[] {
  const pcs = intervals.map((iv) => (rootPc + iv) % 12);
  const effHigh = Math.max(low + 5, Math.min(67, high));
  const cands: number[][] = [];

  for (let inv = 0; inv < 3; inv++) {
    const ordered = [pcs[inv], pcs[(inv + 1) % 3], pcs[(inv + 2) % 3]];
    for (let oct = 2; oct <= 5; oct++) {
      const p0 = (oct + 1) * 12 + ordered[0];
      if (p0 < low || p0 > effHigh) continue;
      const v = [p0];
      for (let j = 1; j < ordered.length; j++) {
        const last = v[v.length - 1];
        const step = ((ordered[j] - last) % 12 + 12) % 12 || 12;
        v.push(last + step);
      }
      if (v[v.length - 1] <= effHigh && v[v.length - 1] - v[0] <= 12) {
        cands.push(v);
      }
    }
  }

  if (cands.length === 0) {
    const dyadLow = Math.max(43, low - 5);
    const p0 = voiceLeadBassTs(rootPc, prevVoicing ? prevVoicing[0] : 50, dyadLow, Math.max(dyadLow, effHigh - 5));
    if (p0 + 7 <= effHigh) return [p0, p0 + 7];
    if (p0 + intervals[1] <= effHigh) return [p0, p0 + intervals[1]];
    return [p0];
  }

  const center = 55;
  if (prevVoicing && prevVoicing.length > 0) {
    const prevMean = prevVoicing.reduce((a, b) => a + b, 0) / prevVoicing.length;
    const prevSet = new Set(prevVoicing);
    let best = cands[0];
    let bestCost = 1e9;
    for (const c of cands) {
      let motion = 0;
      let common = 0;
      for (const p of c) {
        let minD = 99;
        for (const q of prevVoicing) minD = Math.min(minD, Math.abs(p - q));
        motion += minD;
        if (prevSet.has(p)) common += 1;
      }
      const cMean = c.reduce((a, b) => a + b, 0) / c.length;
      const cost = motion - 1.5 * common + 0.18 * Math.abs(cMean - prevMean) + 0.08 * Math.abs(cMean - center);
      if (cost < bestCost) {
        bestCost = cost;
        best = c;
      }
    }
    return best;
  }

  return cands.reduce((best, c) => {
    const bm = best.reduce((a, b) => a + b, 0) / best.length;
    const cm = c.reduce((a, b) => a + b, 0) / c.length;
    return Math.abs(cm - center) < Math.abs(bm - center) ? c : best;
  });
}

export function simplifySongArrangement(
  notes: NoteEvent[],
  measures: MeasureMeta[],
  mode: ArrangementMode,
  timeSignature = "4/4"
): NoteEvent[] {
  if (mode === "original" || notes.length === 0) return notes;

  const [beatsNumRaw, beatTypeRaw] = (timeSignature || "4/4").split("/").map((x) => parseInt(x, 10));
  const beatsNum = [2, 3, 4, 6].includes(beatsNumRaw) ? beatsNumRaw : 4;
  const beatType = [4, 8].includes(beatTypeRaw) ? beatTypeRaw : 4;

  const beatSecAt = (t: number): number => {
    for (const m of measures) {
      if (t >= m.start_sec && t < m.end_sec) {
        if (m.bpm && m.bpm > 20) return 60 / m.bpm;
        const quarters = beatsNum * (4 / beatType);
        return Math.max(0.25, (m.end_sec - m.start_sec) / Math.max(1, quarters));
      }
    }
    return 0.5;
  };

  // 1. Right-Hand Beat-Relative Skyline Melody Extraction
  const rh = notes.filter((n) => n.hand === "R").sort((a, b) => a.onset - b.onset || b.pitch - a.pitch);
  const rhOut: NoteEvent[] = [];
  let lastRhOnset = -10;
  let i = 0;
  while (i < rh.length) {
    const t0 = rh[i].onset;
    let topNote = rh[i];
    let secondNote: NoteEvent | null = null;
    i++;
    while (i < rh.length && rh[i].onset - t0 <= 0.055) {
      if (rh[i].pitch > topNote.pitch) {
        secondNote = topNote;
        topNote = rh[i];
      } else if (!secondNote || rh[i].pitch > secondNote.pitch) {
        secondNote = rh[i];
      }
      i++;
    }
    const beatSec = beatSecAt(topNote.onset);
    const minRhGap = mode === "simple_bass" ? Math.max(0.08, 0.44 * beatSec) : Math.max(0.055, 0.22 * beatSec);
    if (topNote.onset - lastRhOnset >= minRhGap) {
      if (rhOut.length > 0) {
        const prev = rhOut[rhOut.length - 1];
        if (prev.offset > topNote.onset - 0.015) {
          prev.offset = Math.max(prev.onset + 0.06, topNote.onset - 0.015);
        }
      }
      const topCopy = { ...topNote };
      rhOut.push(topCopy);
      if (
        mode === "block_chords" &&
        secondNote &&
        topNote.pitch - secondNote.pitch >= 3 &&
        topNote.pitch - secondNote.pitch <= 9 &&
        topNote.velocity >= 76
      ) {
        rhOut.push({
          ...secondNote,
          onset: topCopy.onset,
          offset: Math.min(secondNote.offset, topCopy.offset),
        });
      }
      lastRhOnset = topNote.onset;
    }
  }

  // 2. Left-Hand Meter-Aware, Voice-Led Harmonic Accompaniment
  const lhOut: NoteEvent[] = [];
  let prevBass: number | null = null;
  let prevTriad: number[] | null = null;
  let lhSeq = 0;

  const emitLh = (pitch: number, onset: number, offset: number, vel: number) => {
    lhSeq += 1;
    lhOut.push({
      id: `simp_l_${lhSeq}`,
      pitch: Math.max(21, Math.min(108, pitch)),
      onset: Math.max(0, onset),
      offset: Math.max(onset + 0.08, offset),
      velocity: Math.max(32, Math.min(92, Math.round(vel))),
      hand: "L",
    });
  };

  if (measures.length > 0) {
    for (const m of measures) {
      const mAll = notes.filter((n) => n.onset >= m.start_sec - 0.04 && n.onset < m.end_sec - 0.04);
      const mLh = mAll.filter((n) => n.hand === "L");
      if (mLh.length === 0) continue;

      const mRh = rhOut.filter((n) => n.onset >= m.start_sec - 0.04 && n.onset < m.end_sec - 0.04);
      const rhFloor = mRh.length > 0 ? Math.min(...mRh.map((n) => n.pitch)) : 72;
      const lhCeiling = Math.max(50, Math.min(64, rhFloor - 2));
      const avgVel = mLh.reduce((s, n) => s + n.velocity, 0) / mLh.length;
      const softVel = Math.min(76, Math.max(48, avgVel - 4));
      const barDur = Math.max(0.35, m.end_sec - m.start_sec);

      const triadInfo = detectSegmentTriadTs(mAll, mLh);
      if (!triadInfo) continue;

      if (mode === "simple_bass") {
        if (beatsNum === 4 && beatType === 4) {
          const midT = m.start_sec + 0.5 * barDur;
          const t1 = detectSegmentTriadTs(
            mAll.filter((n) => n.onset < midT - 0.04),
            mLh.filter((n) => n.onset < midT - 0.04)
          );
          const t2 = detectSegmentTriadTs(
            mAll.filter((n) => n.onset >= midT - 0.04),
            mLh.filter((n) => n.onset >= midT - 0.04)
          );
          if (t1 && t2 && t1.rootPc !== t2.rootPc) {
            const b1 = voiceLeadBassTs(t1.rootPc, prevBass, 36, Math.min(53, lhCeiling - 3));
            const b2 = voiceLeadBassTs(t2.rootPc, b1, 36, Math.min(53, lhCeiling - 3));
            emitLh(b1, m.start_sec, midT - 0.04, softVel);
            emitLh(b2, midT, m.end_sec - 0.05, softVel);
            prevBass = b2;
            continue;
          }
        }
        const bassP = voiceLeadBassTs(triadInfo.rootPc, prevBass, 36, Math.min(53, lhCeiling - 3));
        emitLh(bassP, m.start_sec, m.end_sec - 0.05, softVel);
        prevBass = bassP;
        continue;
      }

      if (beatsNum === 3 && beatType === 4) {
        const beatDur = barDur / 3;
        const bassP = voiceLeadBassTs(triadInfo.rootPc, prevBass, 36, Math.min(50, lhCeiling - 5));
        const voicing = voiceLeadTriadTs(triadInfo.rootPc, triadInfo.intervals, prevTriad, Math.max(48, bassP + 5), lhCeiling);
        emitLh(bassP, m.start_sec, m.start_sec + beatDur * 0.94, softVel + 2);
        for (const p of voicing) emitLh(p, m.start_sec + beatDur, m.end_sec - 0.05, softVel - 4);
        prevBass = bassP;
        prevTriad = voicing;
      } else if ((beatsNum === 6 && beatType === 8) || (beatsNum === 2 && beatType === 4)) {
        const midT = m.start_sec + 0.5 * barDur;
        const bassP = voiceLeadBassTs(triadInfo.rootPc, prevBass, 36, Math.min(50, lhCeiling - 5));
        const voicing = voiceLeadTriadTs(triadInfo.rootPc, triadInfo.intervals, prevTriad, Math.max(48, bassP + 5), lhCeiling);
        emitLh(bassP, m.start_sec, midT - 0.04, softVel);
        for (const p of voicing) emitLh(p, midT, m.end_sec - 0.05, softVel - 4);
        prevBass = bassP;
        prevTriad = voicing;
      } else {
        const midT = m.start_sec + 0.5 * barDur;
        const h1All = mAll.filter((n) => n.onset < midT - 0.04);
        const h2All = mAll.filter((n) => n.onset >= midT - 0.04);
        const h1Lh = mLh.filter((n) => n.onset < midT - 0.04);
        const h2Lh = mLh.filter((n) => n.onset >= midT - 0.04);

        const t1 = detectSegmentTriadTs(h1All, h1Lh) ?? triadInfo;
        const v1 = voiceLeadTriadTs(t1.rootPc, t1.intervals, prevTriad, 48, lhCeiling);
        for (const p of v1) emitLh(p, m.start_sec, midT - 0.04, softVel);
        prevTriad = v1;
        prevBass = v1[0];

        if (h2Lh.length > 0) {
          const t2 = detectSegmentTriadTs(h2All, h2Lh) ?? t1;
          const v2 = voiceLeadTriadTs(t2.rootPc, t2.intervals, prevTriad, 48, lhCeiling);
          for (const p of v2) emitLh(p, midT, m.end_sec - 0.05, softVel - 3);
          prevTriad = v2;
          prevBass = v2[0];
        }
      }
    }
  }

  return [...rhOut, ...lhOut].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
}
