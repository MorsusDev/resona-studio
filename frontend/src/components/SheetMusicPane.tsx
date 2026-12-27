/**
 * Verovio 6.5 (C++ WASM) Grand-Staff Sheet Music Pane:
 * - Uncluttered archival ivory paper (#F6F3EC) with a single floating top-right control cluster
 * - MuseScore 4 `Leland` SMuFL engraving (+ Bravura / Petaluma via Score inspector)
 * - Auto Dynamics (pp..ff), Sustain Pedal (Ped./*), Chord Symbols, & Ergonomic Fingerings (1-5)
 * - Exact per-note live SVG highlighting + click-any-note seeking + smooth active-bar scroll
 * - Memory Fade (blinds chosen % of measures for active memorization drills; hover to peek)
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { ChevronDown, ChevronUp, Moon, Pencil, Printer, SplitSquareVertical, Sun, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import { useStudioStore } from "../store/studioStore";
import { StudioSelect } from "./ui/StudioControls";

const ANNOT_COLORS: ReadonlyArray<{ id: string | null; label: string; bg: string; border: string; swatch: string }> = [
  { id: null, label: "None", bg: "transparent", border: "rgba(120,120,120,0.35)", swatch: "bg-transparent border border-white/35" },
  { id: "amber", label: "Amber", bg: "rgba(216, 150, 78, 0.16)", border: "rgba(216, 150, 78, 0.65)", swatch: "bg-[#d8964e]" },
  { id: "blue", label: "Blue", bg: "rgba(111, 163, 214, 0.16)", border: "rgba(111, 163, 214, 0.65)", swatch: "bg-[#6fa3d6]" },
  { id: "emerald", label: "Emerald", bg: "rgba(72, 184, 132, 0.16)", border: "rgba(72, 184, 132, 0.65)", swatch: "bg-[#48b884]" },
  { id: "rose", label: "Rose", bg: "rgba(217, 100, 107, 0.16)", border: "rgba(217, 100, 107, 0.65)", swatch: "bg-[#d9646b]" },
];

interface TimemapEntry {
  measureOn?: string;
  qstamp?: number;
  tstamp?: number;
  on?: string[];
  off?: string[];
}

function createTimemapSecResolver(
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

  // 2. Otherwise lock Verovio's measureOn qstamp boundaries directly onto `currentSong.measures`
  //    (eliminates Verovio's 120 BPM default drift on OMR scans, MusicXML imports without tempo
  //    tags, text-only tempos like Andante, and constant-tempo re-engraved scores).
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
      // Binary search for measure segment containing `qstamp`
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

let vrvPromise: Promise<VerovioToolkit> | null = null;
let vrvCachedInstance: VerovioToolkit | null = null;
function getVerovioToolkit(): Promise<VerovioToolkit> {
  if (!vrvPromise) {
    vrvPromise = createVerovioModule().then((mod) => {
      const tk = new VerovioToolkit(mod);
      vrvCachedInstance = tk;
      return tk;
    });
  }
  return vrvPromise;
}

function escapePrintHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Render MusicXML into true portrait print pages (`2100 × 2720` tenths of mm — fits both
 * A4 and US Letter cleanly with generous top margin for chord symbols & zero blank gaps).
 */
function renderPortraitPrintHtml(vrv: VerovioToolkit, musicxml: string, font: string, title = ""): string {
  vrv.setOptions({
    font,
    scale: 40,
    pageWidth: 2100,
    pageHeight: 2720,
    pageMarginTop: 140,
    pageMarginBottom: 120,
    pageMarginLeft: 100,
    pageMarginRight: 100,
    header: "none",
    footer: "none",
    breaks: "auto",
    adjustPageHeight: false,
    spacingSystem: 12,
    spacingStaff: 9,
    fingeringScale: 0.72,
    svgViewBox: true,
    svgAdditionalAttribute: ["measure@n", "staff@n"],
  });
  const ok = vrv.loadData(musicxml);
  if (!ok) return "";
  vrv.redoLayout({});
  const nPages = vrv.getPageCount();
  const pages: string[] = [];
  const safeTitle = title ? escapePrintHtml(title) : "";
  for (let p = 1; p <= nPages; p++) {
    const titleBanner =
      p === 1 && safeTitle
        ? `<div class="print-title-banner">${safeTitle}</div>`
        : "";
    const pageNum = `<div class="print-page-num">${p} / ${nPages}</div>`;
    pages.push(`<div class="vrv-page">${titleBanner}${vrv.renderToSVG(p)}${pageNum}</div>`);
  }
  return pages.join("");
}

export const SheetMusicPane: React.FC = () => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const printStageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.88);
  const [activeMeasure, setActiveMeasure] = useState<number>(1);
  const [loadingWasm, setLoadingWasm] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [svgVersion, setSvgVersion] = useState(0);
  const [measureBoxes, setMeasureBoxes] = useState<Record<number, { left: number; top: number; width: number; height: number }>>({});
  const [editingMeasure, setEditingMeasure] = useState<number | null>(null);
  const [draftText, setDraftText] = useState("");
  const [draftColor, setDraftColor] = useState<string | null>("amber");
  const [halfPageMode, setHalfPageMode] = useState(false);
  const [halfTurnPhase, setHalfTurnPhase] = useState<0 | 1>(0);
  const halfPageModeRef = useRef(false);
  halfPageModeRef.current = halfPageMode;

  const noteTimeMapRef = useRef<Map<string, number>>(new Map());
  const noteElByIdRef = useRef<Map<string, Element>>(new Map());
  const timemapEntriesRef = useRef<Array<{ startSec: number; endSec: number; id: string; isLH: boolean }>>([]);
  const measureElByNumRef = useRef<Map<number, SVGGElement>>(new Map());
  const activeNoteElsRef = useRef<Set<Element>>(new Set());
  const nextActivePoolRef = useRef<Set<Element>>(new Set());
  const lastScrolledMeasureRef = useRef<number>(-1);
  const lastTickTimeRef = useRef<number>(-1);
  const scrollRafRef = useRef<number>(0);

  const currentSong = useStudioStore((s) => s.currentSong);
  const scoreFont = useStudioStore((s) => s.scoreFont);
  const darkSheetPaper = useStudioStore((s) => s.darkSheetPaper);
  const memoryFadePct = useStudioStore((s) => s.memoryFadePct);
  const countInText = useStudioStore((s) => s.countInText);
  const followMode = useStudioStore((s) => s.followMode);
  const followConfidence = useStudioStore((s) => s.followConfidence);
  const annotateMode = useStudioStore((s) => s.annotateMode);
  const setFollowMode = useStudioStore((s) => s.setFollowMode);
  const setAnnotateMode = useStudioStore((s) => s.setAnnotateMode);
  const upsertAnnotation = useStudioStore((s) => s.upsertAnnotation);
  const toggleDarkSheetPaper = useStudioStore((s) => s.toggleDarkSheetPaper);
  const seek = useStudioStore((s) => s.seek);

  // Render engraved Grand-Staff SVG pages via Verovio WASM
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !currentSong?.musicxml) {
      if (stage) stage.innerHTML = "";
      timemapEntriesRef.current = [];
      noteTimeMapRef.current.clear();
      measureElByNumRef.current.clear();
      setLoadingWasm(false);
      return;
    }

    let cancelled = false;
    setRenderError(null);

    const run = async () => {
      try {
        const vrv = await getVerovioToolkit();
        if (cancelled) return;
        setLoadingWasm(false);

        const containerW = scrollRef.current?.clientWidth ?? 1160;
        const targetPx = Math.max(760, Math.min(1340, containerW - 64));
        const scale = Math.round(Math.max(34, Math.min(68, 46 * zoom)));
        const vrvPageWidth = Math.round((targetPx * 100) / scale);

        vrv.setOptions({
          font: scoreFont,
          scale,
          pageWidth: vrvPageWidth,
          pageHeight: 1800,
          pageMarginTop: 68,
          pageMarginBottom: 32,
          pageMarginLeft: 32,
          pageMarginRight: 32,
          header: "none",
          footer: "none",
          breaks: "auto",
          adjustPageHeight: true,
          spacingSystem: 11,
          spacingStaff: 9,
          fingeringScale: 0.72,
          svgViewBox: true,
          svgAdditionalAttribute: ["measure@n", "staff@n"],
        });

        const ok = vrv.loadData(currentSong.musicxml);
        if (!ok) throw new Error("Verovio could not parse the MusicXML.");
        vrv.redoLayout({});
        const nPages = vrv.getPageCount();

        const pagesHtml: string[] = [];
        for (let p = 1; p <= nPages; p++) {
          pagesHtml.push(`<div class="vrv-page mb-4 last:mb-0">${vrv.renderToSVG(p)}</div>`);
        }
        if (cancelled) return;
        stage.innerHTML = pagesHtml.join("");

        const mMap = new Map<number, SVGGElement>();
        stage.querySelectorAll<SVGGElement>("g.measure").forEach((el, idx) => {
          const nAttr = el.getAttribute("data-n") || el.getAttribute("n");
          const num = nAttr ? parseInt(nAttr, 10) : idx + 1;
          if (!Number.isNaN(num)) {
            mMap.set(num, el);
            el.dataset.measureNum = String(num);
          }
        });
        measureElByNumRef.current = mMap;

        const staffMap = new Map<string, boolean>();
        const elById = new Map<string, Element>();
        stage.querySelectorAll("g.staff").forEach((staffEl) => {
          const staffN = staffEl.getAttribute("data-n") || staffEl.getAttribute("n") || "";
          const isLH = staffN === "2";
          staffEl.querySelectorAll("g.note").forEach((nEl) => {
            if (nEl.id) {
              staffMap.set(nEl.id, isLH);
              elById.set(nEl.id, nEl);
            }
          });
        });
        noteElByIdRef.current = elById;

        const rawTimemap = (vrv.renderToTimemap({ includeMeasures: true }) as TimemapEntry[]) || [];
        const resolveSec = createTimemapSecResolver(
          rawTimemap,
          currentSong.measures ?? [],
          currentSong.beat_grid,
          currentSong.time_signature
        );
        const activeStart = new Map<string, number>();
        const intervals: Array<{ startSec: number; endSec: number; id: string; isLH: boolean }> = [];
        const idToTime = new Map<string, number>();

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
              idToTime.set(id, sec);
            }
          }
        }
        const songDur = currentSong.duration_sec || 60;
        activeStart.forEach((s, id) => {
          intervals.push({ id, startSec: s, endSec: Math.min(songDur, s + 0.5), isLH: staffMap.get(id) ?? false });
        });
        intervals.sort((a, b) => a.startSec - b.startSec);

        timemapEntriesRef.current = intervals;
        noteTimeMapRef.current = idToTime;
        activeNoteElsRef.current.clear();
        lastScrolledMeasureRef.current = -1;
        setSvgVersion((v) => v + 1);
      } catch (err) {
        if (!cancelled) {
          setLoadingWasm(false);
          setRenderError(err instanceof Error ? err.message : "Failed to render Grand Staff");
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [currentSong?.id, currentSong?.musicxml, currentSong?.measures, currentSong?.beat_grid, zoom, scoreFont]);

  const triggerPortraitPrint = useCallback(async () => {
    const xml = useStudioStore.getState().currentSong?.musicxml;
    const pStage = printStageRef.current;
    if (xml && pStage) {
      try {
        const vrv = await getVerovioToolkit();
        const st = useStudioStore.getState();
        pStage.innerHTML = renderPortraitPrintHtml(vrv, xml, st.scoreFont, st.currentSong?.title || "");
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
        );
      } catch {
        // Fallback to screen layout if WASM throws
      }
    }
    window.print();
  }, []);

  // Wire Ctrl+P (`beforeprint`/`afterprint`) and Export-menu print event to portrait A4/Letter Verovio layout
  useEffect(() => {
    const onBeforePrint = () => {
      const pStage = printStageRef.current;
      const st = useStudioStore.getState();
      if (!pStage || !st.currentSong?.musicxml || !vrvCachedInstance) return;
      if (pStage.childElementCount === 0) {
        pStage.innerHTML = renderPortraitPrintHtml(
          vrvCachedInstance,
          st.currentSong.musicxml,
          st.scoreFont,
          st.currentSong.title || ""
        );
      }
    };
    const onAfterPrint = () => {
      if (printStageRef.current) {
        printStageRef.current.innerHTML = "";
      }
    };
    const onRequestPrint = () => {
      void triggerPortraitPrint();
    };
    window.addEventListener("beforeprint", onBeforePrint);
    window.addEventListener("afterprint", onAfterPrint);
    window.addEventListener("resona:print-sheet", onRequestPrint);
    return () => {
      window.removeEventListener("beforeprint", onBeforePrint);
      window.removeEventListener("afterprint", onAfterPrint);
      window.removeEventListener("resona:print-sheet", onRequestPrint);
    };
  }, [triggerPortraitPrint]);

  // Apply Memory Fade blinding deterministically across measures (hover reveals cleanly)
  useEffect(() => {
    measureElByNumRef.current.forEach((el, mNum) => {
      if (memoryFadePct <= 0) {
        el.classList.remove("vrv-mem-hidden");
        return;
      }
      if (memoryFadePct >= 100) {
        el.classList.add("vrv-mem-hidden");
        return;
      }
      // Deterministic pseudo-random hash per measure so sliding smoothly adds/removes hidden bars
      const hash = ((mNum * 2654435761) >>> 0) % 100;
      if (hash < memoryFadePct) el.classList.add("vrv-mem-hidden");
      else el.classList.remove("vrv-mem-hidden");
    });
  }, [memoryFadePct, currentSong?.id, currentSong?.musicxml, zoom, scoreFont]);

  // 20 Hz per-note live SVG highlighting + smooth active-system scroll (zero layout thrash)
  useEffect(() => {
    if (!currentSong || currentSong.measures.length === 0) return;
    lastTickTimeRef.current = -1;

    const tick = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const now = masterClock.getTime();
      const isPlaying = masterClock.getIsPlaying();
      if (!isPlaying && Math.abs(now - lastTickTimeRef.current) < 0.002) {
        return;
      }
      lastTickTimeRef.current = now;
      const measures = currentSong.measures;

      let foundM = measures[0].number;
      const lastMeasure = measures[measures.length - 1];
      if (now >= lastMeasure.end_sec) {
        foundM = lastMeasure.number;
      } else {
        for (let i = 0; i < measures.length; i++) {
          if (now >= measures[i].start_sec && now < measures[i].end_sec) {
            foundM = measures[i].number;
            break;
          }
        }
      }
      setActiveMeasure((prev) => (prev === foundM ? prev : foundM));

      if (lastScrolledMeasureRef.current !== foundM) {
        lastScrolledMeasureRef.current = foundM;
        const scroller = scrollRef.current;
        const mEl = measureElByNumRef.current.get(foundM);
        if (scroller && mEl) {
          const scrollToElement = (el: SVGGElement, behavior: ScrollBehavior) => {
            const mRect = el.getBoundingClientRect();
            const sRect = scroller.getBoundingClientRect();
            if (mRect.height < 1) return false;
            const relTop = mRect.top - sRect.top + scroller.scrollTop;
            const desired = Math.max(0, relTop - scroller.clientHeight * 0.25);
            if (Math.abs(scroller.scrollTop - desired) > 48) {
              scroller.scrollTo({ top: desired, behavior });
            }
            return true;
          };

          if (!scrollToElement(mEl, "smooth")) {
            // Target measure lives on an off-screen `.vrv-page` skipped by `content-visibility: auto`.
            // Wake its page into view first, then refine to the exact measure Y on the next frame.
            const pageEl = mEl.closest(".vrv-page") as HTMLElement | null;
            if (pageEl) {
              const pRect = pageEl.getBoundingClientRect();
              const sRect = scroller.getBoundingClientRect();
              const pTop = pRect.top - sRect.top + scroller.scrollTop;
              scroller.scrollTo({ top: Math.max(0, pTop - 24), behavior: "auto" });
              if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
              scrollRafRef.current = window.requestAnimationFrame(() => {
                scrollRafRef.current = 0;
                scrollToElement(mEl, "smooth");
              });
            }
          }
        }
      }

      const nextActive = nextActivePoolRef.current;
      nextActive.clear();
      const entries = timemapEntriesRef.current;
      const elMap = noteElByIdRef.current;
      const hasMidiHit = useStudioStore.getState().livePressedPitches.length > 0;

      // Binary search to first entry whose startSec >= now - 10s
      let lo = 0;
      let hi = entries.length;
      const floor = now - 10;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (entries[mid].startSec < floor) lo = mid + 1;
        else hi = mid;
      }

      for (let i = lo; i < entries.length; i++) {
        const it = entries[i];
        if (it.startSec > now + 0.02) break;
        if (it.endSec < now - 0.02) continue;
        const el = elMap.get(it.id);
        if (!el) continue;
        nextActive.add(el);
        const cls =
          hasMidiHit && pianoEngine.getExpectedWaitPitches().size === 0
            ? "vrv-hit"
            : it.isLH
            ? "vrv-active-l"
            : "vrv-active-r";
        if (!el.classList.contains(cls)) {
          el.classList.remove("vrv-active-r", "vrv-active-l", "vrv-hit");
          el.classList.add(cls);
        }
      }

      const prevActive = activeNoteElsRef.current;
      prevActive.forEach((el) => {
        if (!nextActive.has(el)) {
          el.classList.remove("vrv-active-r", "vrv-active-l", "vrv-hit");
        }
      });
      // Swap pooled Sets (zero GC allocation at 20 Hz)
      activeNoteElsRef.current = nextActive;
      nextActivePoolRef.current = prevActive;
    };

    const id = window.setInterval(tick, 50);
    return () => {
      window.clearInterval(id);
      if (scrollRafRef.current) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, [currentSong]);

  const performHalfPageTurn = (direction: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    if (halfPageModeRef.current) {
      // forScore / MobileSheets-style two-phase half-page step (advances cleanly by 50% viewport)
      const stepPx = Math.max(160, Math.round(el.clientHeight * 0.5));
      el.scrollBy({ top: direction * stepPx, behavior: "smooth" });
      setHalfTurnPhase((p) => (p === 0 ? 1 : 0));
    } else {
      const stepPx = Math.max(180, Math.round(el.clientHeight * 0.62));
      el.scrollBy({ top: direction * stepPx, behavior: "smooth" });
    }
  };

  // Smooth half-page turns triggered by Bluetooth foot pedals (AirTurn / PageFlip / PageDown / PageUp)
  useEffect(() => {
    const onPedalTurn = (ev: Event) => {
      const dir = (ev as CustomEvent<{ direction: number }>).detail?.direction ?? 1;
      performHalfPageTurn(dir >= 0 ? 1 : -1);
    };
    window.addEventListener("resona:pedal-turn", onPedalTurn);
    return () => window.removeEventListener("resona:pedal-turn", onPedalTurn);
  }, []);

  // Measure bounding boxes anchored to Verovio SVG `<g class="measure">` for forScore-style annotations
  useEffect(() => {
    const stage = stageRef.current;
    const hasAnnots = (currentSong?.annotations?.length ?? 0) > 0;
    // Skip expensive 180+ DOM layout reads completely during pane resizing when no annotations are active
    if (!stage || (!annotateMode && !hasAnnots)) {
      setMeasureBoxes((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      return;
    }
    let rafId = 0;
    const recompute = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const sRect = stage.getBoundingClientRect();
        const next: Record<number, { left: number; top: number; width: number; height: number }> = {};
        measureElByNumRef.current.forEach((el, mNum) => {
          const r = el.getBoundingClientRect();
          if (r.width > 2 && r.height > 2) {
            next[mNum] = {
              left: r.left - sRect.left,
              top: r.top - sRect.top,
              width: r.width,
              height: r.height,
            };
          }
        });
        setMeasureBoxes(next);
      });
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(stage);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [svgVersion, currentSong?.annotations, annotateMode]);

  const openMeasureEditor = (mNum: number) => {
    const existing = (currentSong?.annotations ?? []).find((a) => a.measure === mNum);
    setEditingMeasure(mNum);
    setDraftText(existing?.text ?? "");
    setDraftColor(existing?.color ?? (existing ? null : "amber"));
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!currentSong) return;
    const target = e.target as Element | null;
    if (!target) return;

    if (annotateMode) {
      const measureG = target.closest("g.measure") as SVGGElement | null;
      const mNumStr = measureG?.dataset.measureNum;
      if (mNumStr) {
        openMeasureEditor(parseInt(mNumStr, 10));
      }
      return;
    }

    const noteG = target.closest("g.note");
    if (noteG?.id) {
      const sec = noteTimeMapRef.current.get(noteG.id);
      if (sec !== undefined) {
        seek(sec);
        return;
      }
    }

    const measureG = target.closest("g.measure") as SVGGElement | null;
    const mNumStr = measureG?.dataset.measureNum;
    if (mNumStr) {
      const mNum = parseInt(mNumStr, 10);
      const meta = currentSong.measures.find((m) => m.number === mNum);
      if (meta) seek(meta.start_sec);
    }
  };

  const measureOptions = useMemo(
    () => currentSong?.measures.map((m) => ({ value: String(m.number), label: `Bar ${m.number}` })) ?? [],
    [currentSong?.measures]
  );

  const pillCls = darkSheetPaper
    ? "bg-[#222226]/96 hover:bg-[#2c2c32] border border-white/10 text-[#eceae4]"
    : "bg-[#ece8df]/96 hover:bg-[#e3ded3] border border-black/12 text-[#232220]";

  return (
    <div
      className={`print-sheet-only relative flex flex-col w-full h-full min-h-0 transition-colors ${
        darkSheetPaper ? "bg-[#151518]" : "bg-[var(--color-paper-ivory)]"
      }`}
    >
      {/* Slim Non-Overlapping Score Header Strip (keeps toolbar clear of chords when scrolled) */}
      {currentSong && (
        <div
          className={`no-print shrink-0 flex items-center justify-between gap-2 h-[42px] px-4 border-b transition-colors ${
            darkSheetPaper ? "border-white/8 bg-[#151518]" : "border-black/8 bg-[var(--color-paper-ivory)]"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {followMode !== "off" && (
              <div
                className={`inline-flex items-center gap-2 h-[30px] pl-2.5 pr-1.5 rounded-md text-[12.5px] font-medium ${pillCls}`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    followConfidence > 0.25 ? "bg-[var(--color-midi-hit)]" : "bg-[var(--color-midi-hit)]/70 animate-pulse"
                  }`}
                />
                <span>{followMode === "midi" ? "MIDI Follow" : "Mic Follow"}</span>
                <span className="mono-num opacity-75">· Bar {activeMeasure}</span>
                <button
                  onClick={() => void setFollowMode("off")}
                  className="ml-0.5 p-0.5 rounded opacity-60 hover:opacity-100 cursor-pointer"
                  title="Stop Follow Mode"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {measureOptions.length > 1 && (
              <StudioSelect
                value={String(activeMeasure)}
                options={measureOptions}
                mono
                variant={darkSheetPaper ? "dark" : "paper"}
                className="h-[30px] text-[13px] w-[92px]"
                onChange={(v) => {
                  const m = currentSong.measures.find((x) => x.number === Number(v));
                  if (m) seek(m.start_sec);
                }}
              />
            )}

            <div className={`inline-flex items-center h-[30px] rounded-md px-1.5 gap-1 ${pillCls}`}>
              <button
                onClick={() => setZoom((z) => Math.max(0.65, Math.round((z - 0.1) * 100) / 100))}
                className="p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
                title="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="mono-num text-[12.5px] w-9 text-center">{Math.round(zoom * 100)}%</span>
              <button
                onClick={() => setZoom((z) => Math.min(1.35, Math.round((z + 0.1) * 100) / 100))}
                className="p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
                title="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              onClick={() => setHalfPageMode((v) => !v)}
              className={`inline-flex items-center justify-center w-[30px] h-[30px] rounded-md cursor-pointer transition-colors ${
                halfPageMode
                  ? "bg-[var(--color-rh)] text-[#141416] border border-[var(--color-rh)]"
                  : pillCls
              }`}
              title={
                halfPageMode
                  ? "Exit Half-Page Turn Mode"
                  : "Half-Page Turn Mode (forScore-style split horizon for foot pedals & reading ahead)"
              }
            >
              <SplitSquareVertical className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={toggleDarkSheetPaper}
              className={`inline-flex items-center justify-center w-[30px] h-[30px] rounded-md cursor-pointer transition-colors ${pillCls}`}
              title={darkSheetPaper ? "Archival Ivory paper" : "Night Dark paper"}
            >
              {darkSheetPaper ? <Sun className="w-3.5 h-3.5 text-[#d8964e]" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <button
              onClick={() => {
                const next = !annotateMode;
                setAnnotateMode(next);
                if (!next) setEditingMeasure(null);
              }}
              className={`inline-flex items-center justify-center w-[30px] h-[30px] rounded-md cursor-pointer transition-colors ${
                annotateMode
                  ? "bg-[var(--color-lh)] text-[#141416] border border-[var(--color-lh)]"
                  : pillCls
              }`}
              title={annotateMode ? "Exit Score Annotate Mode" : "Annotate measures (click any bar to add cues or highlight)"}
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => void triggerPortraitPrint()}
              className={`inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-md text-[13px] font-medium cursor-pointer transition-colors ${pillCls}`}
              title="Print or Save Sheet PDF (Portrait A4/Letter)"
            >
              <Printer className="w-3.5 h-3.5" />
              PDF
            </button>
          </div>
        </div>
      )}

      {/* Subtle Count-In Overlay */}
      {countInText && (
        <div className="no-print pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
          <div className="px-6 py-3 rounded-xl bg-[#18181b]/90 border border-white/12 text-[#eceae4] mono-num text-[32px] font-semibold shadow-2xl">
            {countInText}
          </div>
        </div>
      )}

      {/* Half-Page Turn Horizon Divider & Quick Controls */}
      {currentSong && halfPageMode && (
        <div className="no-print pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 z-20 flex items-center justify-between px-4">
          <div className="flex-1 border-t border-dashed border-[var(--color-rh)]/65" />
          <div
            className={`pointer-events-auto mx-2 inline-flex items-center gap-1 h-[24px] px-2 rounded-full text-[11px] font-medium shadow ${pillCls}`}
          >
            <span>{halfTurnPhase === 0 ? "Half-Page · Top" : "Half-Page · Bottom"}</span>
            <button
              type="button"
              onClick={() => performHalfPageTurn(-1)}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              title="Previous Half-Page [PageUp]"
            >
              <ChevronUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => performHalfPageTurn(1)}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              title="Next Half-Page [PageDown]"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>
          <div className="flex-1 border-t border-dashed border-[var(--color-rh)]/65" />
        </div>
      )}

      {/* Engraved Grand Staff Viewport */}
      <div ref={scrollRef} className="print-sheet-scroll flex-1 overflow-auto px-8 py-3.5">
        {!currentSong ? (
          <div className="flex flex-col items-center justify-center h-full text-center gap-2 text-[#7a7872]">
            <p className="text-[15px] font-medium">No score loaded</p>
            <p className="text-[14px] opacity-80">
              Drop a piano recording or MIDI file anywhere to engrave Grand Staff sheet music.
            </p>
          </div>
        ) : renderError ? (
          <div className="p-3 rounded border border-rose-500/30 bg-rose-500/10 text-rose-500 text-sm">
            Score engraving error: {renderError}
          </div>
        ) : (
          <div className="print-sheet-inner relative max-w-[1340px] mx-auto pt-1">
            {loadingWasm && (
              <div className="text-[13.5px] text-[#7a7872] py-8 text-center mono-num">
                Preparing Grand Staff...
              </div>
            )}
            <div className="relative w-full">
              <div
                ref={stageRef}
                onClick={handleStageClick}
                className={`verovio-stage ${annotateMode ? "cursor-crosshair" : ""} ${
                  darkSheetPaper ? "vrv-dark-paper" : ""
                }`}
              />
              <div ref={printStageRef} className="print-only-sheet" />

              {/* forScore-Style Measure Annotations & Highlights Overlay */}
              {(currentSong?.annotations ?? []).map((ann) => {
                const box = measureBoxes[ann.measure];
                if (!box) return null;
                const palette = ANNOT_COLORS.find((c) => c.id === ann.color) ?? ANNOT_COLORS[0];
                return (
                  <div
                    key={ann.id}
                    style={{
                      left: `${box.left}px`,
                      top: `${box.top}px`,
                      width: `${box.width}px`,
                      height: `${box.height}px`,
                      backgroundColor: palette.bg,
                      borderColor: ann.color ? palette.border : "transparent",
                    }}
                    onClick={(e) => {
                      if (!annotateMode) return;
                      e.stopPropagation();
                      openMeasureEditor(ann.measure);
                    }}
                    className={`absolute rounded-[4px] border transition-colors ${
                      annotateMode ? "pointer-events-auto cursor-pointer" : "pointer-events-none"
                    }`}
                  >
                    {ann.text && (
                      <span
                        className={`absolute -top-5 left-1 px-1.5 py-0.5 rounded text-[11px] font-medium italic whitespace-nowrap shadow-xs ${
                          darkSheetPaper
                            ? "bg-[#222228]/95 text-[#f0d3a8] border border-white/12"
                            : "bg-[#f4ebd9]/95 text-[#5b3b14] border border-[#c9a878]/60"
                        }`}
                      >
                        {ann.text}
                      </span>
                    )}
                  </div>
                );
              })}

              {/* Inline Measure Annotation Editor Popover */}
              {annotateMode && editingMeasure !== null && measureBoxes[editingMeasure] && (
                <div
                  style={{
                    left: `${Math.max(8, Math.min(measureBoxes[editingMeasure].left, 680))}px`,
                    top: `${Math.max(8, measureBoxes[editingMeasure].top - 86)}px`,
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="no-print absolute z-30 w-[264px] rounded-lg bg-[#1c1c20] border border-white/15 shadow-2xl p-2.5 space-y-2 text-[#eceae4]"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium mono-num">Bar {editingMeasure} Cue</span>
                    <button
                      onClick={() => setEditingMeasure(null)}
                      className="text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    autoFocus
                    type="text"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void upsertAnnotation(editingMeasure, draftText, draftColor);
                        setEditingMeasure(null);
                      } else if (e.key === "Escape") {
                        setEditingMeasure(null);
                      }
                    }}
                    placeholder="e.g., rit., bring out melody, jump..."
                    className="w-full h-[30px] px-2 rounded bg-[#131316] border border-white/12 focus:border-white/30 text-[12.5px] text-white outline-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {ANNOT_COLORS.map((c) => (
                        <button
                          key={c.label}
                          type="button"
                          onClick={() => setDraftColor(c.id)}
                          className={`w-4 h-4 rounded-full cursor-pointer ${c.swatch} ${
                            draftColor === c.id ? "ring-2 ring-white ring-offset-1 ring-offset-[#1c1c20]" : "opacity-75"
                          }`}
                          title={`Highlight: ${c.label}`}
                        />
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          void upsertAnnotation(editingMeasure, "", null);
                          setEditingMeasure(null);
                        }}
                        className="p-1 rounded text-[var(--color-text-muted)] hover:text-[#df5757] cursor-pointer"
                        title="Clear bar annotation"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void upsertAnnotation(editingMeasure, draftText, draftColor);
                          setEditingMeasure(null);
                        }}
                        className="px-2.5 h-[26px] rounded bg-[#eceae4] text-[#141416] text-[12px] font-semibold hover:bg-white cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
