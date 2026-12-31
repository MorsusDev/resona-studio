/**
 * Verovio 6.5 (C++ WASM) Grand-Staff Sheet Music Pane:
 * - Uncluttered archival ivory paper (#F6F3EC) with a single floating top-right control cluster
 * - MuseScore 4 `Leland` SMuFL engraving (+ Bravura / Petaluma via Score inspector)
 * - Auto Dynamics (pp..ff), Sustain Pedal (Ped./*), Chord Symbols, & Ergonomic Fingerings (1-5)
 * - Exact per-note live SVG highlighting + click-any-note seeking + smooth active-bar scroll
 * - Click a bar to select it (Shift+click for a range); right-click notes or bars to edit them
 * - Memory Fade (blinds chosen % of measures for active memorization drills; hover to peek)
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { ChevronDown, ChevronUp, Moon, Pencil, Printer, SplitSquareVertical, Sun, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import type { BarRange } from "../store/scoreRules";
import { useStudioStore } from "../store/studioStore";
import { BarContextMenu } from "./BarContextMenu";
import { NoteContextMenu } from "./NoteContextMenu";
import { decodeScoreNoteId, linkScoreNotes } from "./scoreNoteIds";
import { StudioSelect } from "./ui/StudioControls";
import { buildTimemapIntervals, type TimemapEntry, type TimemapNoteInterval } from "./verovioTimemap";

const ANNOT_COLORS: ReadonlyArray<{ id: string | null; label: string; bg: string; border: string; swatch: string }> = [
  { id: null, label: "None", bg: "transparent", border: "rgba(120,120,120,0.35)", swatch: "bg-transparent border border-white/35" },
  { id: "amber", label: "Amber", bg: "rgba(216, 150, 78, 0.16)", border: "rgba(216, 150, 78, 0.65)", swatch: "bg-[#d8964e]" },
  { id: "blue", label: "Blue", bg: "rgba(111, 163, 214, 0.16)", border: "rgba(111, 163, 214, 0.65)", swatch: "bg-[#6fa3d6]" },
  { id: "emerald", label: "Emerald", bg: "rgba(72, 184, 132, 0.16)", border: "rgba(72, 184, 132, 0.65)", swatch: "bg-[#48b884]" },
  { id: "rose", label: "Rose", bg: "rgba(217, 100, 107, 0.16)", border: "rgba(217, 100, 107, 0.65)", swatch: "bg-[#d9646b]" },
];

const NOTE_HIT_RADIUS_PX = 7;
const BAR_HIT_MARGIN_PX = 48;

function distanceToRect(x: number, y: number, r: DOMRect): number {
  return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
}

type StaffMenu = { x: number; y: number } & ({ kind: "note"; noteId: string; bar: number | null } | { kind: "bar" });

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
 * Render MusicXML into true portrait print pages (`2100 × 2520` tenths of mm — fits both
 * A4 and US Letter cleanly alongside title banner & page numbers without `100vh` flex hacks).
 */
function renderPortraitPrintHtml(vrv: VerovioToolkit, musicxml: string, font: string, title = ""): string {
  vrv.setOptions({
    font,
    scale: 40,
    pageWidth: 2100,
    pageHeight: 2520,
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
    const hasTitle = p === 1 && Boolean(safeTitle);
    const titleBanner = hasTitle ? `<div class="print-title-banner">${safeTitle}</div>` : "";
    const pageNum = `<div class="print-page-num">${p} / ${nPages}</div>`;
    pages.push(`<div class="vrv-page${hasTitle ? " has-title" : ""}">${titleBanner}${vrv.renderToSVG(p)}${pageNum}</div>`);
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
  const timemapEntriesRef = useRef<TimemapNoteInterval[]>([]);
  const measureElByNumRef = useRef<Map<number, SVGGElement>>(new Map());
  /** SVG note element id -> song note ids it stands for */
  const noteLinksRef = useRef<Map<string, string[]>>(new Map());
  const [staffMenu, setStaffMenu] = useState<StaffMenu | null>(null);
  const closeStaffMenu = useCallback(() => setStaffMenu(null), []);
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
  const selectedNoteIds = useStudioStore((s) => s.selectedNoteIds);
  const selectedBars = useStudioStore((s) => s.selectedBars);
  const selectNote = useStudioStore((s) => s.selectNote);
  const selectNotes = useStudioStore((s) => s.selectNotes);
  const selectBars = useStudioStore((s) => s.selectBars);

  // Render engraved Grand-Staff SVG pages via Verovio WASM
  useEffect(() => {
    if (printStageRef.current) {
      printStageRef.current.innerHTML = "";
    }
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
        const { intervals, idToFirstTime } = buildTimemapIntervals(
          rawTimemap,
          staffMap,
          currentSong.measures ?? [],
          currentSong.beat_grid,
          currentSong.time_signature,
          currentSong.duration_sec || 60
        );

        timemapEntriesRef.current = intervals;
        noteTimeMapRef.current = idToFirstTime;
        noteLinksRef.current = linkScoreNotes(
          elById.keys(),
          (currentSong.notes ?? []).filter((n) => !n.deactivated),
          (id) => idToFirstTime.get(id),
          (id) => (vrv.getMIDIValuesForElement(id) as { pitch?: number } | undefined)?.pitch
        );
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
        // Wait for layout & paint to settle (macOS WKWebView snapshots asynchronously)
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => window.setTimeout(resolve, 60))
          )
        );
      } catch {
        // Fallback to screen layout if WASM throws
      }
    }
    try {
      // On macOS Tauri v2, window.print() returns a Promise invoking `plugin:webview|print`.
      await Promise.resolve(window.print());
    } catch (err) {
      console.error("[Resona] Print / PDF dialog failed:", err);
      setRenderError(
        err instanceof Error ? `Print / PDF failed: ${err.message}` : "Could not open system Print / PDF dialog."
      );
    }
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

  /** Notehead at (or within a few pixels of) the pointer. */
  const noteElAt = (measureEl: SVGGElement | null, target: Element, x: number, y: number): Element | null => {
    const direct = target.closest("g.note");
    if (direct) return direct;
    let best: Element | null = null;
    let bestDist = NOTE_HIT_RADIUS_PX;
    measureEl?.querySelectorAll("g.note").forEach((el) => {
      const head = el.querySelector("g.notehead") ?? el;
      const dist = distanceToRect(x, y, head.getBoundingClientRect());
      if (dist < bestDist) {
        best = el;
        bestDist = dist;
      }
    });
    return best;
  };

  /**
   * Bar at the pointer. Blank paper between staff lines hits no SVG shape, so fall back to the
   * nearest staff lines (a bar's own outline is unreliable: ties and pedal lines spill past it).
   */
  const measureElAt = (target: Element, x: number, y: number): SVGGElement | null => {
    const direct = target.closest("g.measure") as SVGGElement | null;
    if (direct) return direct;
    let best: SVGGElement | null = null;
    let bestDist = BAR_HIT_MARGIN_PX;
    target.closest(".vrv-page")?.querySelectorAll<SVGGElement>("g.measure").forEach((el) => {
      const lines = el.querySelectorAll<SVGPathElement>(":scope > g.staff > path");
      if (lines.length === 0) return;
      const top = lines[0].getBoundingClientRect();
      const bottom = lines[lines.length - 1].getBoundingClientRect();
      if (x < top.left || x > top.right) return;
      const dist = Math.max(top.top - y, 0, y - bottom.bottom);
      if (dist < bestDist) {
        best = el;
        bestDist = dist;
      }
    });
    return best;
  };

  const barNumberOf = (measureEl: SVGGElement | null): number | null => {
    const num = parseInt(measureEl?.dataset.measureNum ?? "", 10);
    return Number.isNaN(num) ? null : num;
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!currentSong) return;
    const target = e.target as Element | null;
    if (!target) return;
    const measureEl = measureElAt(target, e.clientX, e.clientY);
    const bar = barNumberOf(measureEl);

    if (annotateMode) {
      if (bar !== null) openMeasureEditor(bar);
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      const el = noteElAt(measureEl, target, e.clientX, e.clientY);
      (el ? noteLinksRef.current.get(el.id) ?? [] : []).forEach((id) => selectNote(id, true));
      return;
    }

    if (e.shiftKey && bar !== null) {
      const from = selectedBars ?? { start: bar, end: bar };
      selectBars({ start: Math.min(from.start, bar), end: Math.max(from.end, bar) });
      return;
    }

    // A plain click never leaves notes selected, so Delete can't remove one by accident
    selectNote(null);
    if (bar !== null) selectBars({ start: bar, end: bar });

    const noteG = target.closest("g.note");
    if (noteG?.id) {
      const sec = noteTimeMapRef.current.get(noteG.id);
      if (sec !== undefined) {
        seek(sec);
        return;
      }
    }
    const meta = bar !== null ? currentSong.measures.find((m) => m.number === bar) : undefined;
    if (meta) seek(meta.start_sec);
  };

  const openBarMenu = (x: number, y: number, bar: number) => {
    const inSelection = selectedBars && selectedBars.start <= bar && bar <= selectedBars.end;
    if (!inSelection) selectBars({ start: bar, end: bar });
    setStaffMenu({ kind: "bar", x, y });
  };

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = e.target as Element | null;
    // Generated sight-reading exercises aren't saved songs, so there is nothing to edit
    if (!currentSong || !target || currentSong.id.startsWith("exercise_")) return;
    const { clientX: x, clientY: y } = e;
    const measureEl = measureElAt(target, x, y);
    const bar = barNumberOf(measureEl);
    const noteEl = noteElAt(measureEl, target, x, y);
    const noteIds = noteEl ? noteLinksRef.current.get(noteEl.id) ?? [] : [];

    if (noteIds.length > 0) {
      if (!noteIds.every((id) => selectedNoteIds.includes(id))) selectNotes(noteIds);
      setStaffMenu({ kind: "note", x, y, noteId: noteIds[0], bar });
    } else if (bar !== null) {
      openBarMenu(x, y, bar);
    } else {
      setStaffMenu(null);
    }
  };

  // Outline selected noteheads
  useEffect(() => {
    const selected = new Set(selectedNoteIds);
    noteElByIdRef.current.forEach((el, elId) => {
      const ids = noteLinksRef.current.get(elId) ?? decodeScoreNoteId(elId);
      el.classList.toggle("vrv-selected", selected.size > 0 && ids.some((id) => selected.has(id)));
    });
  }, [selectedNoteIds, svgVersion]);

  // Shade selected bars inside the SVG itself, so the shading scales and scrolls with the score
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.querySelectorAll("rect.vrv-bar-selected").forEach((el) => el.remove());
    if (!selectedBars) return;
    measureElByNumRef.current.forEach((measureEl, num) => {
      if (num < selectedBars.start || num > selectedBars.end) return;
      const page = measureEl.closest<HTMLElement>(".vrv-page");
      // Off-screen pages skip layout (`content-visibility: auto`) and would measure as empty
      if (page) page.style.contentVisibility = "visible";
      let box: { x1: number; y1: number; x2: number; y2: number } | null = null;
      measureEl.querySelectorAll<SVGGElement>(":scope > g.staff").forEach((staffEl) => {
        // Direct child paths of a staff are its lines, which span exactly one bar
        staffEl.querySelectorAll<SVGPathElement>(":scope > path").forEach((line) => {
          const b = line.getBBox();
          box = box
            ? {
                x1: Math.min(box.x1, b.x),
                y1: Math.min(box.y1, b.y),
                x2: Math.max(box.x2, b.x + b.width),
                y2: Math.max(box.y2, b.y + b.height),
              }
            : { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height };
        });
      });
      if (page) page.style.contentVisibility = "";
      if (!box) return;
      const { x1, y1, x2, y2 } = box as { x1: number; y1: number; x2: number; y2: number };
      const pad = (y2 - y1) * 0.06;
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("class", "vrv-bar-selected");
      rect.setAttribute("x", String(x1));
      rect.setAttribute("y", String(y1 - pad));
      rect.setAttribute("width", String(x2 - x1));
      rect.setAttribute("height", String(y2 - y1 + pad * 2));
      measureEl.prepend(rect);
    });
  }, [selectedBars, svgVersion]);

  useEffect(() => setStaffMenu(null), [currentSong?.id]);

  const selectedBarsLabel = (r: BarRange) => (r.start === r.end ? `Bar ${r.start}` : `Bars ${r.start}-${r.end}`);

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
            {selectedBars && (
              <div
                className={`inline-flex items-center gap-1.5 h-[30px] pl-2.5 pr-1.5 rounded-md text-[12.5px] font-medium whitespace-nowrap ${pillCls}`}
                title="Shift+click another bar to select a range. Right-click for editing options."
              >
                <span className="mono-num">{selectedBarsLabel(selectedBars)}</span>
                <button
                  onClick={() => selectBars(null)}
                  className="p-0.5 rounded opacity-60 hover:opacity-100 cursor-pointer"
                  title="Clear bar selection"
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
                onContextMenu={handleStageContextMenu}
                onMouseDown={(e) => {
                  // Shift+click extends the bar range, not a text selection
                  if (e.shiftKey) e.preventDefault();
                }}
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

      {staffMenu?.kind === "note" && (
        <NoteContextMenu
          x={staffMenu.x}
          y={staffMenu.y}
          noteId={staffMenu.noteId}
          onClose={closeStaffMenu}
          barMenu={
            staffMenu.bar !== null
              ? {
                  label: `Bar ${staffMenu.bar} Options`,
                  onOpen: () => openBarMenu(staffMenu.x, staffMenu.y, staffMenu.bar as number),
                }
              : undefined
          }
        />
      )}
      {staffMenu?.kind === "bar" && selectedBars && (
        <BarContextMenu
          x={staffMenu.x}
          y={staffMenu.y}
          range={selectedBars}
          onClose={closeStaffMenu}
          onAnnotate={(bar) => {
            setAnnotateMode(true);
            openMeasureEditor(bar);
          }}
        />
      )}
    </div>
  );
};
