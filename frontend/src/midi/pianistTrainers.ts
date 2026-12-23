/**
 * Resona Studio Musicianship Engine:
 * - Circle of Fifths (12 keys + relative minors + diatonic chords I–vii°)
 * - Jazz & Classical Voicing Explorer (Triad, Maj7, Dom7, Min7, Shell, Drop-2, Rootless A/B)
 * - Canonical Conservatory Scales & Arpeggios Generator (1–5 fingerings + playable Grand Staff MusicXML)
 * - Endless Sight-Reading Generator (Prep -> Grade 5, voice-led Grand Staff MusicXML + NoteEvents)
 * - Interactive Ear Trainer (Intervals, Chord Qualities & Inversions, Cadence Progressions)
 */

import type { NoteEvent } from "../api/client";
import { NOTE_NAMES } from "./theory";

// --- 1. CIRCLE OF FIFTHS & DIATONIC HARMONY ---
export interface CircleKeyInfo {
  majorLabel: string;
  minorLabel: string;
  pc: number;
  fifths: number;
  sharpsFlats: string;
}

export const CIRCLE_OF_FIFTHS: ReadonlyArray<CircleKeyInfo> = [
  { majorLabel: "C", minorLabel: "Am", pc: 0, fifths: 0, sharpsFlats: "0" },
  { majorLabel: "G", minorLabel: "Em", pc: 7, fifths: 1, sharpsFlats: "1♯" },
  { majorLabel: "D", minorLabel: "Bm", pc: 2, fifths: 2, sharpsFlats: "2♯" },
  { majorLabel: "A", minorLabel: "F♯m", pc: 9, fifths: 3, sharpsFlats: "3♯" },
  { majorLabel: "E", minorLabel: "C♯m", pc: 4, fifths: 4, sharpsFlats: "4♯" },
  { majorLabel: "B", minorLabel: "G♯m", pc: 11, fifths: 5, sharpsFlats: "5♯" },
  { majorLabel: "F♯", minorLabel: "D♯m", pc: 6, fifths: 6, sharpsFlats: "6♯" },
  { majorLabel: "D♭", minorLabel: "B♭m", pc: 1, fifths: -5, sharpsFlats: "5♭" },
  { majorLabel: "A♭", minorLabel: "Fm", pc: 8, fifths: -4, sharpsFlats: "4♭" },
  { majorLabel: "E♭", minorLabel: "Cm", pc: 3, fifths: -3, sharpsFlats: "3♭" },
  { majorLabel: "B♭", minorLabel: "Gm", pc: 10, fifths: -2, sharpsFlats: "2♭" },
  { majorLabel: "F", minorLabel: "Dm", pc: 5, fifths: -1, sharpsFlats: "1♭" },
];

export interface DiatonicChord {
  roman: string;
  symbol: string;
  pitches: number[];
}

const MAJOR_SCALE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];
const DIATONIC_QUALITIES: ReadonlyArray<{ roman: string; suffix: string; intervals: number[] }> = [
  { roman: "I", suffix: "maj7", intervals: [0, 4, 7, 11] },
  { roman: "ii", suffix: "m7", intervals: [0, 3, 7, 10] },
  { roman: "iii", suffix: "m7", intervals: [0, 3, 7, 10] },
  { roman: "IV", suffix: "maj7", intervals: [0, 4, 7, 11] },
  { roman: "V", suffix: "7", intervals: [0, 4, 7, 10] },
  { roman: "vi", suffix: "m7", intervals: [0, 3, 7, 10] },
  { roman: "vii°", suffix: "m7♭5", intervals: [0, 3, 6, 10] },
];

export function getDiatonicChordsForKey(rootPc: number): DiatonicChord[] {
  return DIATONIC_QUALITIES.map((q, deg) => {
    const chordPc = (rootPc + MAJOR_SCALE_OFFSETS[deg]) % 12;
    const bass = 48 + chordPc;
    const rhBase = 60 + chordPc - (chordPc > 6 ? 12 : 0);
    const pitches = [bass, ...q.intervals.map((iv) => rhBase + iv)];
    return {
      roman: q.roman,
      symbol: `${NOTE_NAMES[chordPc]}${q.suffix}`,
      pitches,
    };
  });
}

// --- 2. JAZZ & CLASSICAL VOICING EXPLORER ---
export interface VoicingSpec {
  id: string;
  label: string;
  formula: string;
  lhOffsets: number[]; // relative to root octave 3 (48 + pc)
  rhOffsets: number[]; // relative to root octave 4 (60 + pc)
}

export const VOICING_SPECS: ReadonlyArray<VoicingSpec> = [
  { id: "triad", label: "Major Triad", formula: "1 · 3 · 5", lhOffsets: [0], rhOffsets: [0, 4, 7] },
  { id: "maj7", label: "Major 7", formula: "1 · 3 · 5 · 7", lhOffsets: [0], rhOffsets: [0, 4, 7, 11] },
  { id: "dom7", label: "Dominant 7", formula: "1 · 3 · 5 · ♭7", lhOffsets: [0], rhOffsets: [0, 4, 7, 10] },
  { id: "min7", label: "Minor 7", formula: "1 · ♭3 · 5 · ♭7", lhOffsets: [0], rhOffsets: [0, 3, 7, 10] },
  { id: "shell_maj7", label: "Shell Maj7", formula: "LH 1–7 · RH 3–5–9", lhOffsets: [0, 11], rhOffsets: [4, 7, 14] },
  { id: "drop2_maj7", label: "Drop-2 Maj7", formula: "5 · 1 · 3 · 7", lhOffsets: [-5, 0], rhOffsets: [4, 11] },
  { id: "rootless_a", label: "Bill Evans A (m9)", formula: "♭3 · 5 · ♭7 · 9", lhOffsets: [3, 7, 10, 14], rhOffsets: [] },
  { id: "rootless_b", label: "Bill Evans B (13)", formula: "♭7 · 9 · 3 · 13", lhOffsets: [-2, 2, 4, 9], rhOffsets: [] },
];

export function buildVoicingPitches(rootPc: number, voicingId: string): number[] {
  const spec = VOICING_SPECS.find((v) => v.id === voicingId) ?? VOICING_SPECS[1];
  const lhRoot = 48 + rootPc;
  const rhRoot = 60 + rootPc - (rootPc > 7 ? 12 : 0);
  const raw = [...spec.lhOffsets.map((o) => lhRoot + o), ...spec.rhOffsets.map((o) => rhRoot + o)];
  return Array.from(new Set(raw.map((p) => Math.max(21, Math.min(108, p))))).sort((a, b) => a - b);
}

// --- 3. MUSICXML BUILDER (GRAND STAFF WITH FINGERINGS FOR VEROVIO) ---
const SHARP_SPELLINGS: ReadonlyArray<{ step: string; alter: number }> = [
  { step: "C", alter: 0 },
  { step: "C", alter: 1 },
  { step: "D", alter: 0 },
  { step: "D", alter: 1 },
  { step: "E", alter: 0 },
  { step: "F", alter: 0 },
  { step: "F", alter: 1 },
  { step: "G", alter: 0 },
  { step: "G", alter: 1 },
  { step: "A", alter: 0 },
  { step: "A", alter: 1 },
  { step: "B", alter: 0 },
];

const FLAT_SPELLINGS: ReadonlyArray<{ step: string; alter: number }> = [
  { step: "C", alter: 0 },
  { step: "D", alter: -1 },
  { step: "D", alter: 0 },
  { step: "E", alter: -1 },
  { step: "E", alter: 0 },
  { step: "F", alter: 0 },
  { step: "G", alter: -1 },
  { step: "G", alter: 0 },
  { step: "A", alter: -1 },
  { step: "A", alter: 0 },
  { step: "B", alter: -1 },
  { step: "B", alter: 0 },
];

function midiToXmlPitch(midi: number, useFlats: boolean): { step: string; alter: number; octave: number } {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  const sp = useFlats ? FLAT_SPELLINGS[pc] : SHARP_SPELLINGS[pc];
  return { step: sp.step, alter: sp.alter, octave };
}

interface MeasureNoteSpec {
  pitches: number[]; // length 0 = rest, length >= 1 = note or chord
  divisions: number; // in units of divisions=2 (1=eighth, 2=quarter, 4=half, 6=dotted half, 8=whole)
  finger?: number;
}

function durationXmlType(divs: number): { type: string; dot: boolean } {
  if (divs >= 8) return { type: "whole", dot: false };
  if (divs === 6) return { type: "half", dot: true };
  if (divs === 4) return { type: "half", dot: false };
  if (divs === 3) return { type: "quarter", dot: true };
  if (divs === 2) return { type: "quarter", dot: false };
  return { type: "eighth", dot: false };
}

function renderStaffNotesXml(
  items: MeasureNoteSpec[],
  staffNum: 1 | 2,
  voiceNum: 1 | 2,
  useFlats: boolean
): string {
  let xml = "";
  for (const it of items) {
    const { type, dot } = durationXmlType(it.divisions);
    if (it.pitches.length === 0) {
      xml += `<note><rest/><duration>${it.divisions}</duration><voice>${voiceNum}</voice><type>${type}</type>${
        dot ? "<dot/>" : ""
      }<staff>${staffNum}</staff></note>`;
      continue;
    }
    it.pitches.forEach((p, idx) => {
      const { step, alter, octave } = midiToXmlPitch(p, useFlats);
      const chordTag = idx > 0 ? "<chord/>" : "";
      const alterTag = alter !== 0 ? `<alter>${alter}</alter>` : "";
      const fingerTag =
        idx === 0 && it.finger
          ? `<notations><technical><fingering>${it.finger}</fingering></technical></notations>`
          : "";
      xml += `<note>${chordTag}<pitch><step>${step}</step>${alterTag}<octave>${octave}</octave></pitch><duration>${
        it.divisions
      }</duration><voice>${voiceNum}</voice><type>${type}</type>${
        dot ? "<dot/>" : ""
      }<staff>${staffNum}</staff>${fingerTag}</note>`;
    });
  }
  return xml;
}

function buildGrandStaffMusicXml(opts: {
  title: string;
  fifths: number;
  beats: number;
  beatType: number;
  bpm: number;
  rhMeasures: MeasureNoteSpec[][];
  lhMeasures: MeasureNoteSpec[][];
}): string {
  const { title, fifths, beats, beatType, bpm, rhMeasures, lhMeasures } = opts;
  const useFlats = fifths < 0;
  const divisions = 2; // 2 divisions per quarter note -> 1 = eighth, 2 = quarter, 4 = half
  const measureDivs = Math.round((beats * 4 * divisions) / beatType);
  const count = Math.max(rhMeasures.length, lhMeasures.length);

  let measuresXml = "";
  for (let m = 0; m < count; m++) {
    const rh = rhMeasures[m] ?? [{ pitches: [], divisions: measureDivs }];
    const lh = lhMeasures[m] ?? [{ pitches: [], divisions: measureDivs }];
    const attrs =
      m === 0
        ? `<attributes><divisions>${divisions}</divisions><key><fifths>${fifths}</fifths></key><time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(
            bpm
          )}</per-minute></metronome></direction-type><sound tempo="${Math.round(bpm)}"/></direction>`
        : "";
    const barline = m === count - 1 ? `<barline location="right"><bar-style>light-heavy</bar-style></barline>` : "";
    measuresXml += `<measure number="${m + 1}">${attrs}${renderStaffNotesXml(
      rh,
      1,
      1,
      useFlats
    )}<backup><duration>${measureDivs}</duration></backup>${renderStaffNotesXml(
      lh,
      2,
      2,
      useFlats
    )}${barline}</measure>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>${title.replace(/[<>&]/g, "")}</work-title></work>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">${measuresXml}</part>
</score-partwise>`;
}

// --- 4. CANONICAL SCALES & ARPEGGIOS DRILL GENERATOR (CONSERVATORY FINGERINGS 1-5) ---
export type ScaleDrillType =
  | "major"
  | "natural_minor"
  | "harmonic_minor"
  | "melodic_minor"
  | "major_arpeggio"
  | "minor_arpeggio";

export const SCALE_DRILL_TYPES: ReadonlyArray<{ id: ScaleDrillType; label: string }> = [
  { id: "major", label: "Major Scale (2 Oct)" },
  { id: "natural_minor", label: "Natural Minor (2 Oct)" },
  { id: "harmonic_minor", label: "Harmonic Minor (2 Oct)" },
  { id: "melodic_minor", label: "Melodic Minor (2 Oct)" },
  { id: "major_arpeggio", label: "Major Arpeggio (2 Oct)" },
  { id: "minor_arpeggio", label: "Minor Arpeggio (2 Oct)" },
];

// Standard conservatory RH/LH 2-octave fingerings (15 ascending notes)
function canonicalScaleFingerings(rootPc: number): { rh: number[]; lh: number[] } {
  // F major (pc=5) uses 1-2-3-4-1-2-3-4 in RH
  if (rootPc === 5) {
    return {
      rh: [1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 1, 2, 3, 4],
      lh: [5, 4, 3, 2, 1, 3, 2, 1, 4, 3, 2, 1, 3, 2, 1],
    };
  }
  // B major (pc=11) uses 4-3-2-1-4-3-2-1 in LH
  if (rootPc === 11) {
    return {
      rh: [1, 2, 3, 1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 5],
      lh: [4, 3, 2, 1, 4, 3, 2, 1, 3, 2, 1, 4, 3, 2, 1],
    };
  }
  // Black-key scales (Bb/Eb/Ab/Db/F#) start on thumb-off fingers
  if (rootPc === 10 || rootPc === 3 || rootPc === 8) {
    return {
      rh: [3, 1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 1, 2, 3],
      lh: [3, 2, 1, 4, 3, 2, 1, 3, 2, 1, 4, 3, 2, 1, 3],
    };
  }
  if (rootPc === 1 || rootPc === 6) {
    return {
      rh: [2, 3, 1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 1, 2],
      lh: [3, 2, 1, 4, 3, 2, 1, 3, 2, 1, 4, 3, 2, 1, 2],
    };
  }
  // Standard white-key C / G / D / A / E fingerings
  return {
    rh: [1, 2, 3, 1, 2, 3, 4, 1, 2, 3, 1, 2, 3, 4, 5],
    lh: [5, 4, 3, 2, 1, 3, 2, 1, 4, 3, 2, 1, 3, 2, 1],
  };
}

export interface GeneratedExercise {
  title: string;
  bpm: number;
  musicxml: string;
  notes: NoteEvent[];
  durationSec: number;
}

export function generateScaleOrArpeggioDrill(
  rootPc: number,
  drillType: ScaleDrillType,
  bpm = 84
): GeneratedExercise {
  const keyInfo = CIRCLE_OF_FIFTHS.find((k) => k.pc === rootPc) ?? CIRCLE_OF_FIFTHS[0];
  const isArp = drillType === "major_arpeggio" || drillType === "minor_arpeggio";
  const stepSec = 60 / bpm / 2; // eighth notes

  let ascIntervals: number[];
  let descIntervals: number[];
  let rhFingAsc: number[];
  let lhFingAsc: number[];

  if (isArp) {
    const third = drillType === "major_arpeggio" ? 4 : 3;
    ascIntervals = [0, third, 7, 12, 12 + third, 19, 24];
    descIntervals = [...ascIntervals].reverse().slice(1);
    rhFingAsc = [1, 2, 3, 1, 2, 3, 5];
    lhFingAsc = [5, 4, 2, 1, 4, 2, 1];
  } else {
    const base =
      drillType === "major"
        ? [0, 2, 4, 5, 7, 9, 11]
        : drillType === "natural_minor"
        ? [0, 2, 3, 5, 7, 8, 10]
        : drillType === "harmonic_minor"
        ? [0, 2, 3, 5, 7, 8, 11]
        : [0, 2, 3, 5, 7, 9, 11];
    ascIntervals = [...base, ...base.map((x) => x + 12), 24];
    const descBase = drillType === "melodic_minor" ? [0, 2, 3, 5, 7, 8, 10] : base;
    descIntervals = [...descBase, ...descBase.map((x) => x + 12), 24].reverse().slice(1);
    const cf = canonicalScaleFingerings(rootPc);
    rhFingAsc = cf.rh;
    lhFingAsc = cf.lh;
  }

  const allIntervals = [...ascIntervals, ...descIntervals];
  const rhFings = [...rhFingAsc, ...[...rhFingAsc].reverse().slice(1)];
  const lhFings = [...lhFingAsc, ...[...lhFingAsc].reverse().slice(1)];

  const rhStart = 60 + rootPc - (rootPc > 7 ? 12 : 0);
  const lhStart = rhStart - 12;

  const notes: NoteEvent[] = [];
  const rhSeq: MeasureNoteSpec[] = [];
  const lhSeq: MeasureNoteSpec[] = [];

  allIntervals.forEach((iv, idx) => {
    const onset = idx * stepSec;
    const isLast = idx === allIntervals.length - 1;
    const dur = isLast ? stepSec * 4 : stepSec * 0.92;
    const divs = isLast ? 4 : 1;
    const rhP = rhStart + iv;
    const lhP = lhStart + iv;

    notes.push({
      id: `dr_r_${idx}`,
      pitch: rhP,
      onset,
      offset: onset + dur,
      velocity: 84,
      hand: "R",
      finger: rhFings[idx],
    });
    notes.push({
      id: `dr_l_${idx}`,
      pitch: lhP,
      onset,
      offset: onset + dur,
      velocity: 78,
      hand: "L",
      finger: lhFings[idx],
    });
    rhSeq.push({ pitches: [rhP], divisions: divs, finger: rhFings[idx] });
    lhSeq.push({ pitches: [lhP], divisions: divs, finger: lhFings[idx] });
  });

  // Pack cleanly into 4/4 measures (8 divisions per bar)
  const packMeasures = (seq: MeasureNoteSpec[]): MeasureNoteSpec[][] => {
    const out: MeasureNoteSpec[][] = [];
    let cur: MeasureNoteSpec[] = [];
    let acc = 0;
    for (const item of seq) {
      if (acc + item.divisions > 8) {
        if (acc < 8) cur.push({ pitches: [], divisions: 8 - acc });
        out.push(cur);
        cur = [];
        acc = 0;
      }
      cur.push(item);
      acc += item.divisions;
      if (acc === 8) {
        out.push(cur);
        cur = [];
        acc = 0;
      }
    }
    if (cur.length > 0) {
      if (acc < 8) cur.push({ pitches: [], divisions: 8 - acc });
      out.push(cur);
    }
    return out;
  };

  const label = SCALE_DRILL_TYPES.find((d) => d.id === drillType)?.label ?? "Scale Drill";
  const title = `${NOTE_NAMES[rootPc]} ${label}`;
  const musicxml = buildGrandStaffMusicXml({
    title,
    fifths: drillType.includes("minor") ? ((keyInfo.fifths - 3 + 12) % 12) - 5 : keyInfo.fifths,
    beats: 4,
    beatType: 4,
    bpm,
    rhMeasures: packMeasures(rhSeq),
    lhMeasures: packMeasures(lhSeq),
  });

  const durationSec = Math.max(2, allIntervals.length * stepSec + 1.0);
  return {
    title,
    bpm,
    musicxml,
    notes: notes.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch),
    durationSec,
  };
}

// --- 5. ENDLESS SIGHT-READING GENERATOR (PREP -> GRADE 5) ---
export interface SightReadingOptions {
  level: 1 | 2 | 3 | 4 | 5;
  keyPc: number;
  timeSig: "4/4" | "3/4" | "2/4";
  bars: 4 | 8;
  bpm: number;
}

// Diatonic harmonic progressions (scale degrees 0..6)
const PROGRESSION_TEMPLATES: ReadonlyArray<number[]> = [
  [0, 3, 4, 0],
  [0, 5, 3, 4],
  [0, 1, 4, 0],
  [0, 3, 1, 4],
  [0, 5, 1, 4],
];

export function generateSightReadingExercise(opts: SightReadingOptions): GeneratedExercise {
  const { level, keyPc, timeSig, bars, bpm } = opts;
  const keyInfo = CIRCLE_OF_FIFTHS.find((k) => k.pc === keyPc) ?? CIRCLE_OF_FIFTHS[0];
  const beats = timeSig === "3/4" ? 3 : timeSig === "2/4" ? 2 : 4;
  const measureDivs = beats * 2; // divisions = 2 per quarter note
  const eighthSec = 60 / bpm / 2;

  const scaleMidi = (baseOctaveMidi: number, degree: number): number => {
    const oct = Math.floor(degree / 7);
    const d = ((degree % 7) + 7) % 7;
    return baseOctaveMidi + oct * 12 + MAJOR_SCALE_OFFSETS[d];
  };

  const rhRoot = 60 + keyPc - (keyPc > 6 ? 12 : 0);
  const lhRoot = rhRoot - 12;

  const progBase = PROGRESSION_TEMPLATES[Math.floor(Math.random() * PROGRESSION_TEMPLATES.length)];
  const chordDegs: number[] = [];
  for (let b = 0; b < bars; b++) {
    if (b === bars - 1) chordDegs.push(0); // resolve to tonic I
    else if (b === bars - 2) chordDegs.push(4); // dominant V cadence
    else chordDegs.push(progBase[b % progBase.length]);
  }

  // Rhythmic cells per bar (sum === measureDivs)
  const rhythmCells = (barIdx: number): number[] => {
    if (barIdx === bars - 1) return [measureDivs]; // sustained cadence bar
    if (beats === 4) {
      if (level === 1) return [2, 2, 4];
      if (level === 2) return Math.random() < 0.5 ? [2, 2, 2, 2] : [4, 2, 2];
      if (level === 3) return Math.random() < 0.5 ? [2, 1, 1, 2, 2] : [3, 1, 2, 2];
      return Math.random() < 0.5 ? [1, 1, 2, 1, 1, 2] : [2, 1, 1, 1, 1, 2];
    }
    if (beats === 3) {
      if (level <= 2) return [2, 2, 2];
      return Math.random() < 0.5 ? [2, 1, 1, 2] : [3, 1, 2];
    }
    return level <= 2 ? [2, 2] : [1, 1, 2];
  };

  const rhMeasures: MeasureNoteSpec[][] = [];
  const lhMeasures: MeasureNoteSpec[][] = [];
  const notes: NoteEvent[] = [];

  let curMelDeg = level === 1 ? 0 : [0, 2, 4][Math.floor(Math.random() * 3)];
  let noteCounter = 0;

  for (let b = 0; b < bars; b++) {
    const deg = chordDegs[b];
    const barStartSec = b * measureDivs * eighthSec;
    const chordTones = [deg, deg + 2, deg + 4];
    const cells = rhythmCells(b);
    const rhBar: MeasureNoteSpec[] = [];
    let divPos = 0;

    for (let c = 0; c < cells.length; c++) {
      const d = cells[c];
      if (b === bars - 1) {
        curMelDeg = 0; // clean tonic resolution
      } else if (c === 0) {
        // Snap downbeat to nearest chord tone within comfortable voice-leading range
        let best = chordTones[0];
        let bestDist = 99;
        for (const ct of [...chordTones, ...chordTones.map((x) => x + 7)]) {
          const dist = Math.abs(ct - curMelDeg);
          if (dist < bestDist && ct >= 0 && ct <= (level >= 4 ? 10 : 7)) {
            bestDist = dist;
            best = ct;
          }
        }
        curMelDeg = best;
      } else {
        const maxJump = level <= 2 ? 1 : level === 3 ? 2 : 3;
        const step = Math.floor(Math.random() * (maxJump * 2 + 1)) - maxJump;
        const maxDeg = level <= 2 ? 5 : level === 3 ? 7 : 10;
        curMelDeg = Math.max(0, Math.min(maxDeg, curMelDeg + (step === 0 ? 1 : step)));
      }

      const mainPitch = scaleMidi(rhRoot, curMelDeg);
      const pitches =
        level >= 5 && c === 0 && b < bars - 1
          ? [scaleMidi(rhRoot, Math.max(0, curMelDeg - 2)), mainPitch]
          : [mainPitch];

      rhBar.push({ pitches, divisions: d });
      const onset = barStartSec + divPos * eighthSec;
      const offset = onset + d * eighthSec * 0.92;
      pitches.forEach((p) => {
        notes.push({
          id: `sr_r_${noteCounter++}`,
          pitch: p,
          onset,
          offset,
          velocity: c === 0 ? 86 : 76,
          hand: "R",
        });
      });
      divPos += d;
    }
    rhMeasures.push(rhBar);

    // Left Hand accompaniment scaled by grade level
    const lhBar: MeasureNoteSpec[] = [];
    const bassP = scaleMidi(lhRoot, deg);
    const thirdP = scaleMidi(lhRoot, deg + 2);
    const fifthP = scaleMidi(lhRoot, deg + 4);

    if (b === bars - 1 || level === 1) {
      // Sustained bass root (or 5th shell)
      const pList = level >= 2 ? [bassP, fifthP] : [bassP];
      lhBar.push({ pitches: pList, divisions: measureDivs });
      pList.forEach((p) =>
        notes.push({
          id: `sr_l_${noteCounter++}`,
          pitch: p,
          onset: barStartSec,
          offset: barStartSec + measureDivs * eighthSec * 0.94,
          velocity: 70,
          hand: "L",
        })
      );
    } else if (level === 2) {
      // Blocked half-note / dotted-half diatonic shells
      const half = Math.floor(measureDivs / 2);
      const rem = measureDivs - half;
      const chunks = beats === 3 ? [measureDivs] : [half, rem];
      let lp = 0;
      chunks.forEach((cd, idx) => {
        const pList = idx === 0 ? [bassP, fifthP] : [thirdP, fifthP];
        lhBar.push({ pitches: pList, divisions: cd });
        pList.forEach((p) =>
          notes.push({
            id: `sr_l_${noteCounter++}`,
            pitch: p,
            onset: barStartSec + lp * eighthSec,
            offset: barStartSec + (lp + cd) * eighthSec * 0.92,
            velocity: 68,
            hand: "L",
          })
        );
        lp += cd;
      });
    } else if (level === 3) {
      // Broken chord quarter notes (1 - 5 - 3 - 5)
      const seq = beats === 3 ? [bassP, fifthP, thirdP] : beats === 2 ? [bassP, fifthP] : [bassP, fifthP, thirdP, fifthP];
      seq.forEach((p, idx) => {
        lhBar.push({ pitches: [p], divisions: 2 });
        notes.push({
          id: `sr_l_${noteCounter++}`,
          pitch: p,
          onset: barStartSec + idx * 2 * eighthSec,
          offset: barStartSec + (idx + 1) * 2 * eighthSec * 0.92,
          velocity: idx === 0 ? 74 : 66,
          hand: "L",
        });
      });
    } else {
      // Alberti bass eighth-note accompaniment (Grade 4–5)
      const pattern = [bassP, fifthP, thirdP, fifthP];
      for (let e = 0; e < measureDivs; e++) {
        const p = pattern[e % 4];
        lhBar.push({ pitches: [p], divisions: 1 });
        notes.push({
          id: `sr_l_${noteCounter++}`,
          pitch: p,
          onset: barStartSec + e * eighthSec,
          offset: barStartSec + (e + 1) * eighthSec * 0.9,
          velocity: e % 4 === 0 ? 74 : 62,
          hand: "L",
        });
      }
    }
    lhMeasures.push(lhBar);
  }

  const title = `Sight-Reading · Grade ${level} (${keyInfo.majorLabel} Major · ${timeSig})`;
  const musicxml = buildGrandStaffMusicXml({
    title,
    fifths: keyInfo.fifths,
    beats,
    beatType: 4,
    bpm,
    rhMeasures,
    lhMeasures,
  });

  return {
    title,
    bpm,
    musicxml,
    notes: notes.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch),
    durationSec: bars * measureDivs * eighthSec + 0.6,
  };
}

// --- 5B. SASR-STYLE COMPUTER-ADAPTIVE SIGHT-READING BENCHMARK (TIERS 1..15 -> SCORE 100..1900) ---
export interface SasrTierSpec {
  tier: number;
  label: string;
  level: 1 | 2 | 3 | 4 | 5;
  keyPool: number[];
  timeSigs: Array<"4/4" | "3/4" | "2/4">;
  bars: 4 | 8;
  bpm: number;
  baseScore: number;
}

export const SASR_TIERS: ReadonlyArray<SasrTierSpec> = [
  { tier: 1, label: "Tier 1 · Prep", level: 1, keyPool: [0], timeSigs: ["4/4"], bars: 4, bpm: 64, baseScore: 220 },
  { tier: 2, label: "Tier 2 · Elementary", level: 1, keyPool: [0, 7, 5], timeSigs: ["4/4", "3/4"], bars: 4, bpm: 70, baseScore: 340 },
  { tier: 3, label: "Tier 3 · Late Elem", level: 2, keyPool: [0, 7, 5], timeSigs: ["4/4", "3/4"], bars: 4, bpm: 74, baseScore: 460 },
  { tier: 4, label: "Tier 4 · Early Int I", level: 2, keyPool: [0, 7, 5, 2, 10], timeSigs: ["4/4", "3/4", "2/4"], bars: 4, bpm: 78, baseScore: 580 },
  { tier: 5, label: "Tier 5 · Early Int II", level: 2, keyPool: [2, 10, 9, 3], timeSigs: ["4/4", "3/4"], bars: 8, bpm: 80, baseScore: 700 },
  { tier: 6, label: "Tier 6 · Interm I", level: 3, keyPool: [0, 7, 5, 2], timeSigs: ["4/4", "3/4"], bars: 4, bpm: 82, baseScore: 820 },
  { tier: 7, label: "Tier 7 · Interm II", level: 3, keyPool: [2, 9, 10, 3], timeSigs: ["4/4", "3/4", "2/4"], bars: 4, bpm: 86, baseScore: 940 },
  { tier: 8, label: "Tier 8 · Interm III", level: 3, keyPool: [4, 8, 9, 3], timeSigs: ["4/4", "3/4"], bars: 8, bpm: 88, baseScore: 1060 },
  { tier: 9, label: "Tier 9 · Late Int I", level: 4, keyPool: [0, 7, 5, 2], timeSigs: ["4/4", "3/4"], bars: 4, bpm: 90, baseScore: 1180 },
  { tier: 10, label: "Tier 10 · Late Int II", level: 4, keyPool: [9, 4, 10, 3], timeSigs: ["4/4", "3/4", "2/4"], bars: 4, bpm: 94, baseScore: 1300 },
  { tier: 11, label: "Tier 11 · Early Adv I", level: 4, keyPool: [4, 11, 8, 1], timeSigs: ["4/4", "3/4"], bars: 8, bpm: 98, baseScore: 1420 },
  { tier: 12, label: "Tier 12 · Early Adv II", level: 5, keyPool: [0, 7, 2, 5, 10], timeSigs: ["4/4", "3/4"], bars: 4, bpm: 100, baseScore: 1540 },
  { tier: 13, label: "Tier 13 · Advanced I", level: 5, keyPool: [9, 4, 3, 8], timeSigs: ["4/4", "3/4", "2/4"], bars: 4, bpm: 104, baseScore: 1660 },
  { tier: 14, label: "Tier 14 · Advanced II", level: 5, keyPool: [11, 6, 1, 8], timeSigs: ["4/4", "3/4"], bars: 8, bpm: 108, baseScore: 1780 },
  { tier: 15, label: "Tier 15 · Conservatory", level: 5, keyPool: [6, 11, 1, 4, 8], timeSigs: ["4/4", "3/4", "2/4"], bars: 8, bpm: 114, baseScore: 1880 },
];

export function generateSasrExcerpt(tier: number): { spec: SasrTierSpec; exercise: GeneratedExercise } {
  const idx = Math.max(0, Math.min(SASR_TIERS.length - 1, Math.round(tier) - 1));
  const spec = SASR_TIERS[idx];
  const keyPc = spec.keyPool[Math.floor(Math.random() * spec.keyPool.length)];
  const timeSig = spec.timeSigs[Math.floor(Math.random() * spec.timeSigs.length)];
  const exercise = generateSightReadingExercise({
    level: spec.level,
    keyPc,
    timeSig,
    bars: spec.bars,
    bpm: spec.bpm,
  });
  return {
    spec,
    exercise: {
      ...exercise,
      title: `SASR ${spec.label} · ${exercise.title.replace(/^Sight-Reading · /, "")}`,
    },
  };
}

export function computeSasrRating(maxTierPassed: number, avgAccPct: number, excerptsPassed: number): number {
  const tierSpec = SASR_TIERS[Math.max(0, Math.min(SASR_TIERS.length - 1, maxTierPassed - 1))];
  const base = excerptsPassed === 0 ? 150 : tierSpec.baseScore;
  const accBonus = Math.round((avgAccPct - 80) * 2.5);
  return Math.max(100, Math.min(1900, base + accBonus));
}

// --- 6. INTERACTIVE EAR TRAINER ENGINE ---
export type EarDrillMode = "intervals" | "chords" | "progressions";

export interface EarQuestion {
  mode: EarDrillMode;
  promptLabel: string;
  answerId: string;
  answerLabel: string;
  choices: Array<{ id: string; label: string }>;
  // Each step is an array of simultaneous MIDI pitches played sequentially
  playbackSteps: number[][];
  expectedPitchClassSet?: number[];
}

const INTERVAL_CHOICES = [
  { id: "m2", label: "Minor 2nd", semitones: 1 },
  { id: "M2", label: "Major 2nd", semitones: 2 },
  { id: "m3", label: "Minor 3rd", semitones: 3 },
  { id: "M3", label: "Major 3rd", semitones: 4 },
  { id: "P4", label: "Perfect 4th", semitones: 5 },
  { id: "TT", label: "Tritone", semitones: 6 },
  { id: "P5", label: "Perfect 5th", semitones: 7 },
  { id: "m6", label: "Minor 6th", semitones: 8 },
  { id: "M6", label: "Major 6th", semitones: 9 },
  { id: "m7", label: "Minor 7th", semitones: 10 },
  { id: "M7", label: "Major 7th", semitones: 11 },
  { id: "P8", label: "Octave", semitones: 12 },
];

const CHORD_EAR_CHOICES = [
  { id: "maj", label: "Major Triad", ivs: [0, 4, 7] },
  { id: "min", label: "Minor Triad", ivs: [0, 3, 7] },
  { id: "dim", label: "Diminished", ivs: [0, 3, 6] },
  { id: "aug", label: "Augmented", ivs: [0, 4, 8] },
  { id: "maj7", label: "Major 7th", ivs: [0, 4, 7, 11] },
  { id: "dom7", label: "Dominant 7th", ivs: [0, 4, 7, 10] },
  { id: "min7", label: "Minor 7th", ivs: [0, 3, 7, 10] },
  { id: "sus4", label: "Sus4", ivs: [0, 5, 7] },
];

const PROGRESSION_EAR_CHOICES = [
  { id: "I-IV-V-I", label: "I – IV – V – I", degs: [0, 3, 4, 0] },
  { id: "ii-V-I", label: "ii – V – I (Jazz)", degs: [1, 4, 0] },
  { id: "I-vi-IV-V", label: "I – vi – IV – V", degs: [0, 5, 3, 4] },
  { id: "I-V-vi-IV", label: "I – V – vi – IV", degs: [0, 4, 5, 3] },
  { id: "I-IV-I-V", label: "I – IV – I – V (Half)", degs: [0, 3, 0, 4] },
  { id: "vi-IV-I-V", label: "vi – IV – I – V", degs: [5, 3, 0, 4] },
];

export function generateEarQuestion(mode: EarDrillMode): EarQuestion {
  const root = 55 + Math.floor(Math.random() * 14); // G3 .. G#4

  if (mode === "intervals") {
    const pick = INTERVAL_CHOICES[Math.floor(Math.random() * INTERVAL_CHOICES.length)];
    return {
      mode,
      promptLabel: `Identify the interval starting on ${NOTE_NAMES[root % 12]}`,
      answerId: pick.id,
      answerLabel: pick.label,
      choices: INTERVAL_CHOICES.map((c) => ({ id: c.id, label: c.label })),
      playbackSteps: [[root], [root + pick.semitones], [root, root + pick.semitones]],
      expectedPitchClassSet: [(root + pick.semitones) % 12],
    };
  }

  if (mode === "chords") {
    const pick = CHORD_EAR_CHOICES[Math.floor(Math.random() * CHORD_EAR_CHOICES.length)];
    const pitches = pick.ivs.map((iv) => root + iv);
    return {
      mode,
      promptLabel: `Identify the chord quality (Root: ${NOTE_NAMES[root % 12]})`,
      answerId: pick.id,
      answerLabel: pick.label,
      choices: CHORD_EAR_CHOICES.map((c) => ({ id: c.id, label: c.label })),
      playbackSteps: [pitches],
      expectedPitchClassSet: pitches.map((p) => p % 12),
    };
  }

  const keyPc = [0, 2, 5, 7, 9, 10][Math.floor(Math.random() * 6)];
  const diatonic = getDiatonicChordsForKey(keyPc);
  const pick = PROGRESSION_EAR_CHOICES[Math.floor(Math.random() * PROGRESSION_EAR_CHOICES.length)];
  return {
    mode,
    promptLabel: `Identify the harmonic progression in ${NOTE_NAMES[keyPc]} Major`,
    answerId: pick.id,
    answerLabel: pick.label,
    choices: PROGRESSION_EAR_CHOICES.map((c) => ({ id: c.id, label: c.label })),
    playbackSteps: pick.degs.map((d) => diatonic[d].pitches),
  };
}
