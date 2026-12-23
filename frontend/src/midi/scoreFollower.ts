/**
 * Zero-Latency Built-In USB MIDI Score Follower (<5 ms, zero backend/plugin deps).
 *
 * Groups score notes into time-ordered chord/onset events and tracks live MIDI performances
 * via a banded Forward-HMM / Online Time Warping cursor that handles rubato, arpeggiation,
 * wrong notes, ornaments, and skipped notes gracefully.
 */

import type { MeasureMeta, NoteEvent } from "../api/client";

interface ScoreEvent {
  index: number;
  time: number;
  measure: number;
  pitches: Set<number>;
  pitchClasses: Set<number>;
}

export interface FollowUpdate {
  time_sec: number;
  measure: number;
  confidence: number;
}

class MidiScoreFollower {
  private events: ScoreEvent[] = [];
  private measures: MeasureMeta[] = [];
  private cursorIdx = 0;
  private matchedInCurrent = new Set<number>();
  private consecutiveMisses = 0;

  load(notes: NoteEvent[], measures: MeasureMeta[], startSec = 0): void {
    this.measures = measures.length > 0 ? measures : [{ number: 1, start_sec: 0, end_sec: 9999 }];
    this.events = [];
    this.matchedInCurrent.clear();
    this.consecutiveMisses = 0;

    if (!notes.length) {
      this.cursorIdx = 0;
      return;
    }

    const sorted = [...notes].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
    const chordWindowSec = 0.045;
    let groupStart = sorted[0].onset;
    let curPitches = new Set<number>([sorted[0].pitch]);
    let curPcs = new Set<number>([sorted[0].pitch % 12]);

    const pushGroup = (t: number, pSet: Set<number>, pcSet: Set<number>) => {
      this.events.push({
        index: this.events.length,
        time: t,
        measure: this.measureForTime(t),
        pitches: pSet,
        pitchClasses: pcSet,
      });
    };

    for (let i = 1; i < sorted.length; i++) {
      const n = sorted[i];
      if (n.onset - groupStart <= chordWindowSec) {
        curPitches.add(n.pitch);
        curPcs.add(n.pitch % 12);
      } else {
        pushGroup(groupStart, curPitches, curPcs);
        groupStart = n.onset;
        curPitches = new Set<number>([n.pitch]);
        curPcs = new Set<number>([n.pitch % 12]);
      }
    }
    pushGroup(groupStart, curPitches, curPcs);
    this.seek(startSec);
  }

  seek(sec: number): void {
    this.matchedInCurrent.clear();
    this.consecutiveMisses = 0;
    if (this.events.length === 0) {
      this.cursorIdx = 0;
      return;
    }
    let best = 0;
    for (let i = 0; i < this.events.length; i++) {
      if (this.events[i].time <= sec + 0.03) best = i;
      else break;
    }
    this.cursorIdx = best;
  }

  private measureForTime(t: number): number {
    for (let i = 0; i < this.measures.length; i++) {
      const m = this.measures[i];
      if (t >= m.start_sec && t < m.end_sec) return m.number;
    }
    const last = this.measures[this.measures.length - 1];
    return t >= last.start_sec ? last.number : this.measures[0].number;
  }

  onNoteOn(playedPitch: number, transpose = 0): FollowUpdate | null {
    if (this.events.length === 0) return null;
    const scorePitch = playedPitch - transpose;
    const scorePc = ((scorePitch % 12) + 12) % 12;

    // 1. Check if this note completes another voice in the current chord
    const curEv = this.events[this.cursorIdx];
    if (curEv && curEv.pitches.has(scorePitch) && !this.matchedInCurrent.has(scorePitch)) {
      this.matchedInCurrent.add(scorePitch);
      this.consecutiveMisses = 0;
      return {
        time_sec: curEv.time,
        measure: curEv.measure,
        confidence: 0.96,
      };
    }

    // 2. Banded forward-biased HMM search (wider recovery window if user jumped or missed a phrase)
    const backSpan = this.consecutiveMisses >= 2 ? 6 : 2;
    const fwdSpan = this.consecutiveMisses >= 2 ? 24 : 10;
    const lo = Math.max(0, this.cursorIdx - backSpan);
    const hi = Math.min(this.events.length - 1, this.cursorIdx + fwdSpan);

    let bestIdx = -1;
    let bestScore = -1e9;
    let bestExact = false;

    for (let i = lo; i <= hi; i++) {
      const ev = this.events[i];
      const exact = ev.pitches.has(scorePitch);
      const pcMatch = !exact && ev.pitchClasses.has(scorePc);
      if (!exact && !pcMatch) continue;

      const delta = i - this.cursorIdx;
      const obsScore = exact ? 1.0 : 0.42;

      // Transition prior: strongly prefer next event (+1), then current chord (0), mild skip penalty
      let transPrior = 0;
      if (delta === 1) transPrior = 0.55;
      else if (delta === 0) transPrior = 0.35;
      else if (delta === 2) transPrior = 0.22;
      else if (delta > 2) transPrior = -0.14 * (delta - 1);
      else transPrior = -0.45 * Math.abs(delta); // resist backward jitter on ornaments/trills

      const total = obsScore + transPrior;
      if (total > bestScore) {
        bestScore = total;
        bestIdx = i;
        bestExact = exact;
      }
    }

    if (bestIdx === -1 || bestScore < 0.2) {
      this.consecutiveMisses += 1;
      return null;
    }

    if (bestIdx !== this.cursorIdx) {
      this.cursorIdx = bestIdx;
      this.matchedInCurrent.clear();
    }
    this.matchedInCurrent.add(scorePitch);
    this.consecutiveMisses = 0;

    const hitEv = this.events[this.cursorIdx];
    return {
      time_sec: hitEv.time,
      measure: hitEv.measure,
      confidence: bestExact ? 0.95 : 0.72,
    };
  }
}

export const midiScoreFollower = new MidiScoreFollower();
