/** Exact shared 88-key (A0..C8, MIDI 21..108) geometry so Falling Notes align 0.0px with Piano Keys. */

import { isBlackKey } from "../midi/theory";

export const MIDI_MIN = 21; // A0
export const MIDI_MAX = 108; // C8
export const WHITE_KEY_COUNT = 52;

export interface KeyGeom {
  pitch: number;
  isBlack: boolean;
  /** Normalized `[0..1]` left X coordinate across the 52 white keys */
  x: number;
  /** Normalized `[0..1]` width across the 52 white keys */
  w: number;
}

// Authentic concert-grand black-key centers relative to the left edge of the preceding white key
// (the crack between the two adjacent white keys sits at 1.00 * whiteW).
const BLACK_CENTER_OFFSETS: Record<number, number> = {
  1: 0.90,  // C# (slightly left of C/D crack -> balanced C/D/E top widths)
  3: 1.10,  // Eb (slightly right of D/E crack -> symmetric with C#)
  6: 0.88,  // F# (slightly left of F/G crack)
  8: 1.00,  // Ab (centered on G/A crack)
  10: 1.12, // Bb (slightly right of A/B crack -> symmetric with F#)
};

export const PIANO_GEOMETRY: KeyGeom[] = (() => {
  const keys: KeyGeom[] = [];
  const whiteW = 1 / WHITE_KEY_COUNT;
  const blackW = whiteW * 0.60;
  let whiteIdx = 0;

  for (let p = MIDI_MIN; p <= MIDI_MAX; p++) {
    if (!isBlackKey(p)) {
      keys.push({
        pitch: p,
        isBlack: false,
        x: whiteIdx * whiteW,
        w: whiteW,
      });
      whiteIdx += 1;
    } else {
      const pc = p % 12;
      const centerFrac = BLACK_CENTER_OFFSETS[pc] ?? 1.0;
      const leftWhiteX = (whiteIdx - 1) * whiteW;
      keys.push({
        pitch: p,
        isBlack: true,
        x: leftWhiteX + whiteW * centerFrac - blackW * 0.5,
        w: blackW,
      });
    }
  }
  return keys;
})();

export const KEY_BY_PITCH: Record<number, KeyGeom> = Object.fromEntries(
  PIANO_GEOMETRY.map((k) => [k.pitch, k])
);
