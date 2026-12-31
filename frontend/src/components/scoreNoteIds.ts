/**
 * Links engraved SVG noteheads to song notes.
 * Resona-engraved scores carry note ids in the MusicXML (see `score_note_xml_id` in notation.py);
 * imported and scanned scores have none, so those are matched by pitch and time.
 */

import type { NoteEvent } from "../api/client";

/** `n_4` -> [n_4], merged `n_4..n_5` -> [n_4, n_5], tied continuation `n_4.s8` -> [n_4]. */
export function decodeScoreNoteId(elementId: string): string[] {
  return elementId.replace(/\.s\d+$/, "").split("..");
}

const MATCH_TOLERANCE_SEC = 0.12;

/** Song note sounding `pitch` that starts at `sec`, or is still held then (tied continuations). */
export function matchNoteByTime(notes: ReadonlyArray<NoteEvent>, pitch: number, sec: number): NoteEvent | null {
  let best: NoteEvent | null = null;
  let bestDist = Infinity;
  for (const n of notes) {
    if (n.pitch !== pitch) continue;
    const startDist = Math.abs(n.onset - sec);
    const held = n.onset < sec && sec < n.offset - 0.02;
    const dist = startDist <= MATCH_TOLERANCE_SEC ? startDist : held ? MATCH_TOLERANCE_SEC + 0.01 : Infinity;
    if (dist < bestDist) {
      best = n;
      bestDist = dist;
    }
  }
  return best;
}

/** Map every notehead element id to the song note ids it represents. */
export function linkScoreNotes(
  elementIds: Iterable<string>,
  notes: ReadonlyArray<NoteEvent>,
  timeOf: (elementId: string) => number | undefined,
  pitchOf: (elementId: string) => number | undefined
): Map<string, string[]> {
  const known = new Set(notes.map((n) => n.id));
  const byPitch = new Map<number, NoteEvent[]>();
  for (const n of notes) {
    const arr = byPitch.get(n.pitch);
    if (arr) arr.push(n);
    else byPitch.set(n.pitch, [n]);
  }
  const links = new Map<string, string[]>();
  for (const elId of elementIds) {
    const direct = decodeScoreNoteId(elId).filter((id) => known.has(id));
    if (direct.length > 0) {
      links.set(elId, direct);
      continue;
    }
    const sec = timeOf(elId);
    if (sec === undefined) continue;
    const pitch = pitchOf(elId);
    const hit = pitch === undefined ? null : matchNoteByTime(byPitch.get(pitch) ?? [], pitch, sec);
    if (hit) links.set(elId, [hit.id]);
  }
  return links;
}
