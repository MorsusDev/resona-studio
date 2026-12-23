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

const BLACK_OFFSETS: Record<number, number> = {
  1: 0.62, // C#
  3: 0.68, // Eb
  6: 0.60, // F#
  8: 0.65, // Ab
  10: 0.70, // Bb
};

export const PIANO_GEOMETRY: KeyGeom[] = (() => {
  const keys: KeyGeom[] = [];
  const whiteW = 1 / WHITE_KEY_COUNT;
  const blackW = whiteW * 0.62;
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
      const offsetFrac = BLACK_OFFSETS[pc] ?? 0.65;
      const leftWhiteX = (whiteIdx - 1) * whiteW;
      keys.push({
        pitch: p,
        isBlack: true,
        x: leftWhiteX + whiteW * offsetFrac - blackW * 0.45,
        w: blackW,
      });
    }
  }
  return keys;
})();

export const KEY_BY_PITCH: Record<number, KeyGeom> = Object.fromEntries(
  PIANO_GEOMETRY.map((k) => [k.pitch, k])
);
