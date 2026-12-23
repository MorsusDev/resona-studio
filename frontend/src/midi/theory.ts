/** Pure TypeScript piano theory utilities: multi-system note names, live chord recognition, and scale overlays. */

export type NoteNamingSystem = "english" | "german" | "solfege";

export const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;
const NOTE_NAMES_GERMAN = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "B", "H"] as const;
const NOTE_NAMES_SOLFEGE = ["Do", "Do#", "Re", "Mib", "Mi", "Fa", "Fa#", "Sol", "Lab", "La", "Sib", "Si"] as const;

export const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

let activeNoteNaming: NoteNamingSystem = "english";

export function setActiveNoteNaming(system: NoteNamingSystem): void {
  activeNoteNaming = system;
}

export function getActiveNoteNaming(): NoteNamingSystem {
  return activeNoteNaming;
}

export function formatPitchClass(pc: number, system: NoteNamingSystem = activeNoteNaming): string {
  const idx = ((pc % 12) + 12) % 12;
  if (system === "german") return NOTE_NAMES_GERMAN[idx];
  if (system === "solfege") return NOTE_NAMES_SOLFEGE[idx];
  return NOTE_NAMES[idx];
}

export function midiToName(pitch: number, system: NoteNamingSystem = activeNoteNaming): string {
  const pc = ((pitch % 12) + 12) % 12;
  const oct = Math.floor(pitch / 12) - 1;
  return `${formatPitchClass(pc, system)}${oct}`;
}

export function isBlackKey(pitch: number): boolean {
  return BLACK_PCS.has(((pitch % 12) + 12) % 12);
}

const CHORD_PATTERNS: Array<{ name: string; intervals: number[] }> = [
  { name: "", intervals: [0, 4, 7] },
  { name: "m", intervals: [0, 3, 7] },
  { name: "dim", intervals: [0, 3, 6] },
  { name: "aug", intervals: [0, 4, 8] },
  { name: "sus2", intervals: [0, 2, 7] },
  { name: "sus4", intervals: [0, 5, 7] },
  { name: "maj7", intervals: [0, 4, 7, 11] },
  { name: "7", intervals: [0, 4, 7, 10] },
  { name: "m7", intervals: [0, 3, 7, 10] },
  { name: "m7b5", intervals: [0, 3, 6, 10] },
  { name: "dim7", intervals: [0, 3, 6, 9] },
  { name: "mMaj7", intervals: [0, 3, 7, 11] },
  { name: "6", intervals: [0, 4, 7, 9] },
  { name: "m6", intervals: [0, 3, 7, 9] },
  { name: "add9", intervals: [0, 2, 4, 7] },
  { name: "maj9", intervals: [0, 2, 4, 7, 11] },
  { name: "9", intervals: [0, 2, 4, 7, 10] },
  { name: "m9", intervals: [0, 2, 3, 7, 10] },
];

export function detectChordName(
  pitches: number[],
  system: NoteNamingSystem = activeNoteNaming
): string | null {
  if (pitches.length === 0) return null;
  const sorted = [...pitches].sort((a, b) => a - b);
  const bassPc = ((sorted[0] % 12) + 12) % 12;
  const uniquePcs = Array.from(new Set(sorted.map((p) => ((p % 12) + 12) % 12)));
  if (uniquePcs.length === 1) return formatPitchClass(uniquePcs[0], system);
  if (uniquePcs.length === 2) {
    const diff = (uniquePcs[1] - uniquePcs[0] + 12) % 12;
    if (diff === 7) return `${formatPitchClass(uniquePcs[0], system)}5`;
    return `${formatPitchClass(bassPc, system)} + ${formatPitchClass(
      uniquePcs[1] === bassPc ? uniquePcs[0] : uniquePcs[1],
      system
    )}`;
  }

  let bestLabel: string | null = null;
  let bestScore = -999;

  for (const root of uniquePcs) {
    const rel = new Set(uniquePcs.map((pc) => (pc - root + 12) % 12));
    for (const pat of CHORD_PATTERNS) {
      const matched = pat.intervals.every((iv) => rel.has(iv));
      if (!matched) continue;
      const extras = rel.size - pat.intervals.length;
      const rootBonus = root === bassPc ? 6 : 0;
      const score = pat.intervals.length * 10 - extras * 5 + rootBonus;
      if (score > bestScore) {
        bestScore = score;
        // Keep chord quality symbols Western (standard convention) while formatting root/bass per system
        const slash = root !== bassPc ? `/${formatPitchClass(bassPc, system)}` : "";
        bestLabel = `${formatPitchClass(root, system)}${pat.name}${slash}`;
      }
    }
  }
  return bestLabel;
}

export const SCALES: Record<string, number[]> = {
  None: [],
  Major: [0, 2, 4, 5, 7, 9, 11],
  "Natural Minor": [0, 2, 3, 5, 7, 8, 10],
  "Harmonic Minor": [0, 2, 3, 5, 7, 8, 11],
  "Melodic Minor": [0, 2, 3, 5, 7, 9, 11],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  "Major Pentatonic": [0, 2, 4, 7, 9],
  "Minor Pentatonic": [0, 3, 5, 7, 10],
  Blues: [0, 3, 5, 6, 7, 10],
  "Whole Tone": [0, 2, 4, 6, 8, 10],
};

export function getScalePitchClasses(rootPc: number, scaleName: string): Set<number> {
  const ivs = SCALES[scaleName] ?? [];
  return new Set(ivs.map((iv) => (rootPc + iv) % 12));
}

export function formatTimecode(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const s = Math.floor(rem);
  const tenths = Math.floor((rem - s) * 10);
  return `${String(mins).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}
