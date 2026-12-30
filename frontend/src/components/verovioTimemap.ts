/**
 * Shared Verovio Timemap -> Song-Seconds Resolver:
 * Used by both Desktop SheetMusicPane and Wireless Tablet Music Stand so note
 * highlighting and click-to-seek stay 100% locked across constant-tempo scores,
 * rubato beat_grids, OMR scans, and MusicXML scores with expanded repeats.
 */

export interface TimemapEntry {
  measureOn?: string;
  qstamp?: number;
  tstamp?: number;
  on?: string[];
  off?: string[];
}

export interface TimemapNoteInterval {
  startSec: number;
  endSec: number;
  id: string;
  isLH: boolean;
}

export function createTimemapSecResolver(
  rawTimemap: TimemapEntry[],
  measures: ReadonlyArray<{ number: number; start_sec: number; end_sec: number }>,
  beatGrid: { beats?: number[]; bar_beats?: number } | null | undefined,
  timeSignature: string | undefined
): (qstamp: number | undefined, fallbackSec: number) => number {
  let beatsNum = 4;
  let beatType = 4;
  if (timeSignature && timeSignature.includes("/")) {
    const [nStr, dStr] = timeSignature.split("/");
    const n = parseInt(nStr, 10);
    const d = parseInt(dStr, 10);
    if (n > 0 && d > 0) {
      beatsNum = n;
      beatType = d;
    }
  }
  const quartersPerBar = beatsNum * (4 / beatType);

  // 1. Prefer inner-beat rubato beat_grid ONLY when it is present and matches `measures`
  const beats = beatGrid?.beats;
  const beatGridValid =
    Boolean(beats && beats.length >= 2) &&
    (measures.length === 0 ||
      (Math.abs((beats![0] ?? 0) - measures[0].start_sec) <= 0.35 &&
        Math.abs((beats![beats!.length - 1] ?? 0) - measures[measures.length - 1].end_sec) <= 2.0));

  if (beatGridValid && beats) {
    const barBeats = Math.max(1, beatGrid?.bar_beats || beatsNum);
    const quartersPerBeat = quartersPerBar / barBeats;
    const lastIdx = beats.length - 1;
    const tailDur = Math.max(0.05, beats[lastIdx] - beats[lastIdx - 1]);
    return (qstamp, fallbackSec) => {
      if (qstamp === undefined) return fallbackSec;
      const beatPos = qstamp / Math.max(1e-6, quartersPerBeat);
      if (beatPos <= 0) return beats[0];
      if (beatPos >= lastIdx) return beats[lastIdx] + (beatPos - lastIdx) * tailDur;
      const idx = Math.floor(beatPos);
      const frac = beatPos - idx;
      return beats[idx] + frac * (beats[idx + 1] - beats[idx]);
    };
  }

  // 2. Otherwise lock Verovio's measureOn qstamp boundaries directly onto `measures`
  //    (eliminates Verovio's 120 BPM default drift on OMR scans, MusicXML imports without tempo
  //    tags, text-only tempos like Andante, expanded repeats, and constant-tempo re-engraved scores).
  const vrvMeasureQ: number[] = [];
  let maxQ = 0;
  for (const ev of rawTimemap) {
    if (ev.qstamp !== undefined) {
      if (ev.qstamp > maxQ) maxQ = ev.qstamp;
      if (ev.measureOn) vrvMeasureQ.push(ev.qstamp);
    }
  }

  if (measures.length > 0 && vrvMeasureQ.length > 0) {
    const nMapped = Math.min(measures.length, vrvMeasureQ.length);
    const segStarts = vrvMeasureQ.slice(0, nMapped);
    const segEnds: number[] = [];
    for (let i = 0; i < nMapped; i++) {
      if (i + 1 < vrvMeasureQ.length) {
        segEnds.push(Math.max(segStarts[i] + 1e-4, vrvMeasureQ[i + 1]));
      } else {
        const lastSpan = Math.max(quartersPerBar, maxQ - segStarts[i]);
        segEnds.push(segStarts[i] + Math.max(1e-4, lastSpan));
      }
    }
    const lastM = measures[nMapped - 1];
    const lastQSpan = Math.max(0.25, segEnds[nMapped - 1] - segStarts[nMapped - 1]);
    const tailSecPerQ = Math.max(0.05, (lastM.end_sec - lastM.start_sec) / lastQSpan);

    return (qstamp, fallbackSec) => {
      if (qstamp === undefined) return fallbackSec;
      if (qstamp <= segStarts[0]) return measures[0].start_sec;
      let lo = 0;
      let hi = nMapped - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segStarts[mid] <= qstamp + 1e-6) lo = mid;
        else hi = mid - 1;
      }
      const q0 = segStarts[lo];
      const q1 = segEnds[lo];
      const m = measures[lo];
      if (lo === nMapped - 1 && qstamp > q1) {
        return m.end_sec + (qstamp - q1) * tailSecPerQ;
      }
      const frac = Math.max(0, Math.min(1, (qstamp - q0) / Math.max(1e-6, q1 - q0)));
      return m.start_sec + frac * (m.end_sec - m.start_sec);
    };
  }

  return (_qstamp, fallbackSec) => fallbackSec;
}

export function buildTimemapIntervals(
  rawTimemap: TimemapEntry[],
  staffMap: ReadonlyMap<string, boolean>,
  measures: ReadonlyArray<{ number: number; start_sec: number; end_sec: number }>,
  beatGrid: { beats?: number[]; bar_beats?: number } | null | undefined,
  timeSignature: string | undefined,
  songDurationSec: number
): { intervals: TimemapNoteInterval[]; idToFirstTime: Map<string, number> } {
  const resolveSec = createTimemapSecResolver(rawTimemap, measures, beatGrid, timeSignature);
  const activeStart = new Map<string, number>();
  const intervals: TimemapNoteInterval[] = [];
  const idToFirstTime = new Map<string, number>();

  for (const ev of rawTimemap) {
    const fallbackSec = (ev.tstamp ?? 0) / 1000;
    const sec = resolveSec(ev.qstamp, fallbackSec);
    if (ev.off) {
      for (const id of ev.off) {
        const s = activeStart.get(id);
        if (s !== undefined) {
          intervals.push({
            id,
            startSec: s,
            endSec: Math.max(s + 0.08, sec),
            isLH: staffMap.get(id) ?? false,
          });
          activeStart.delete(id);
        }
      }
    }
    if (ev.on) {
      for (const id of ev.on) {
        activeStart.set(id, sec);
        // Preserve the FIRST pass timestamp for click-to-seek on repeated measures
        if (!idToFirstTime.has(id)) {
          idToFirstTime.set(id, sec);
        }
      }
    }
  }

  const songDur = songDurationSec || 60;
  activeStart.forEach((s, id) => {
    intervals.push({
      id,
      startSec: s,
      endSec: Math.min(songDur, s + 0.5),
      isLH: staffMap.get(id) ?? false,
    });
  });
  intervals.sort((a, b) => a.startSec - b.startSec);
  return { intervals, idToFirstTime };
}
