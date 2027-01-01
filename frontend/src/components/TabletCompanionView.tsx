/**
 * Wireless iPad / Tablet "Music Stand" Companion View (`/?mode=companion` or `/companion`):
 * - Connects over local Wi-Fi to the locked-down desktop Music Stand server using a 4-digit PIN
 * - Full-screen Verovio Grand Staff sheet music synced in real time to the desktop playhead
 * - Optional current-note highlight toggle (`vrv-active-r` / `vrv-active-l`) synced via Verovio timemap
 * - Mobile-safe `100dvh` + `env(safe-area-inset-bottom)` touch dock (never hidden behind Chrome/Firefox toolbars)
 */

import React, { useEffect, useRef, useState } from "react";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { ChevronDown, ChevronUp, Highlighter, Lock, Moon, Pause, Play, RotateCcw, Sun, Wifi } from "lucide-react";
import { api, type CompanionSongData } from "../api/client";
import { applyHandPaletteCss, setCustomHandColors, type HandPaletteId } from "../midi/midiSettings";
import { buildTimemapIntervals, type TimemapEntry, type TimemapNoteInterval } from "./verovioTimemap";

let compVrvPromise: Promise<VerovioToolkit> | null = null;
function getCompVerovio(): Promise<VerovioToolkit> {
  if (!compVrvPromise) {
    compVrvPromise = createVerovioModule().then((mod) => new VerovioToolkit(mod));
  }
  return compVrvPromise;
}

const HIGHLIGHT_PREF_KEY = "resona_tablet_highlight_notes";

function loadHighlightPref(): boolean {
  try {
    const raw = window.localStorage.getItem(HIGHLIGHT_PREF_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

interface CompanionSyncPayload {
  palette?: HandPaletteId;
  palette_rh?: string;
  palette_lh?: string;
  song_id: string | null;
  title: string;
  time_sec: number;
  is_playing: boolean;
  measure: number;
  speed: number;
}

export const TabletCompanionView: React.FC = () => {
  const [pinInput, setPinInput] = useState("");
  const [connected, setConnected] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [darkPaper, setDarkPaper] = useState(false);
  const [highlightNotes, setHighlightNotes] = useState<boolean>(loadHighlightPref);
  const [syncState, setSyncState] = useState<CompanionSyncPayload>({
    song_id: null,
    title: "Waiting for Desktop Studio...",
    time_sec: 0,
    is_playing: false,
    measure: 1,
    speed: 1,
  });
  const [song, setSong] = useState<CompanionSongData | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activePinRef = useRef<string>("");
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadedSongIdRef = useRef<string | null>(null);
  const noteElByIdRef = useRef<Map<string, Element>>(new Map());
  const timemapEntriesRef = useRef<TimemapNoteInterval[]>([]);
  const activeNoteElsRef = useRef<Set<Element>>(new Set());
  const nextActivePoolRef = useRef<Set<Element>>(new Set());
  const syncClockRef = useRef<{ timeSec: number; recvMs: number; isPlaying: boolean; speed: number }>({
    timeSec: 0,
    recvMs: performance.now(),
    isPlaying: false,
    speed: 1,
  });
  const scrollRafRef = useRef<number>(0);

  const toggleHighlightNotes = () => {
    setHighlightNotes((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(HIGHLIGHT_PREF_KEY, next ? "1" : "0");
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const connectWithPin = (pin: string) => {
    const cleanPin = pin.trim();
    activePinRef.current = cleanPin;
    setAuthError(null);
    try {
      wsRef.current?.close();
    } catch {
      // ignore
    }
    const ws = new WebSocket(api.companionWsUrl("tablet", cleanPin));
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      setAuthError(null);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          type?: string;
          message?: string;
          data?: Partial<CompanionSyncPayload>;
        };
        if (msg.type === "auth_error") {
          setConnected(false);
          setAuthError(msg.message || "Invalid PIN.");
          return;
        }
        if (msg.type === "state" && msg.data) {
          const incoming = msg.data;
          if (incoming.palette) {
            if (incoming.palette_rh && incoming.palette_lh) setCustomHandColors(incoming.palette_rh, incoming.palette_lh);
            applyHandPaletteCss(incoming.palette);
          }
          syncClockRef.current = {
            timeSec: incoming.time_sec ?? syncClockRef.current.timeSec,
            recvMs: performance.now(),
            isPlaying: incoming.is_playing ?? syncClockRef.current.isPlaying,
            speed: incoming.speed ?? syncClockRef.current.speed,
          };
          setSyncState((prev) => ({ ...prev, ...incoming }));
          const sid = incoming.song_id;
          if (sid && sid !== loadedSongIdRef.current) {
            loadedSongIdRef.current = sid;
            void api
              .getCompanionSong(sid, activePinRef.current)
              .then((s) => setSong(s))
              .catch(() => {
                loadedSongIdRef.current = null;
              });
          } else if (!sid && loadedSongIdRef.current !== null) {
            loadedSongIdRef.current = null;
            setSong(null);
          }
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      setConnected(false);
    };
  };

  useEffect(() => {
    const urlPin = new URLSearchParams(window.location.search).get("pin");
    if (urlPin && urlPin.length === 4) {
      setPinInput(urlPin);
      connectWithPin(urlPin);
    }
    return () => {
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  // Render full-width Grand Staff via Verovio and build timemap when song changes
  useEffect(() => {
    const stage = stageRef.current;
    if (!song?.musicxml || !stage) {
      timemapEntriesRef.current = [];
      noteElByIdRef.current.clear();
      activeNoteElsRef.current.clear();
      return;
    }
    let cancelled = false;
    const render = async () => {
      const vrv = await getCompVerovio();
      if (cancelled || !stageRef.current) return;
      const w = Math.max(680, Math.min(1200, (scrollRef.current?.clientWidth ?? 900) - 32));
      const scale = 46;
      vrv.setOptions({
        font: "Leland",
        scale,
        pageWidth: Math.round((w * 100) / scale),
        pageHeight: 1900,
        pageMarginTop: 24,
        pageMarginBottom: 24,
        pageMarginLeft: 24,
        pageMarginRight: 24,
        header: "none",
        footer: "none",
        breaks: "auto",
        adjustPageHeight: true,
        svgViewBox: true,
        svgAdditionalAttribute: ["measure@n", "staff@n"],
      });
      if (vrv.loadData(song.musicxml)) {
        vrv.redoLayout({});
        const pages: string[] = [];
        for (let p = 1; p <= vrv.getPageCount(); p++) {
          pages.push(`<div class="vrv-page mb-4">${vrv.renderToSVG(p)}</div>`);
        }
        if (cancelled || !stageRef.current) return;
        stageRef.current.innerHTML = pages.join("");

        const staffMap = new Map<string, boolean>();
        const elById = new Map<string, Element>();
        stageRef.current.querySelectorAll("g.staff").forEach((staffEl) => {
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
        const { intervals } = buildTimemapIntervals(
          rawTimemap,
          staffMap,
          song.measures ?? [],
          song.beat_grid,
          song.time_signature,
          song.duration_sec || 60
        );
        timemapEntriesRef.current = intervals;
        activeNoteElsRef.current.clear();
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [song?.id, song?.musicxml, song?.measures, song?.beat_grid]);

  // Live current-note SVG highlighting synced to desktop playhead (toggleable)
  useEffect(() => {
    const clearHighlights = () => {
      activeNoteElsRef.current.forEach((el) => {
        el.classList.remove("vrv-active-r", "vrv-active-l");
      });
      activeNoteElsRef.current.clear();
    };

    if (!highlightNotes || !song) {
      clearHighlights();
      return;
    }

    const applyAtTime = (now: number) => {
      const entries = timemapEntriesRef.current;
      const elMap = noteElByIdRef.current;
      if (entries.length === 0 || elMap.size === 0) return;

      const nextActive = nextActivePoolRef.current;
      nextActive.clear();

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
        if (it.startSec > now + 0.03) break;
        if (it.endSec < now - 0.03) continue;
        const el = elMap.get(it.id);
        if (!el) continue;
        nextActive.add(el);
        const cls = it.isLH ? "vrv-active-l" : "vrv-active-r";
        if (!el.classList.contains(cls)) {
          el.classList.remove("vrv-active-r", "vrv-active-l");
          el.classList.add(cls);
        }
      }

      const prevActive = activeNoteElsRef.current;
      prevActive.forEach((el) => {
        if (!nextActive.has(el)) {
          el.classList.remove("vrv-active-r", "vrv-active-l");
        }
      });
      activeNoteElsRef.current = nextActive;
      nextActivePoolRef.current = prevActive;
    };

    if (!syncState.is_playing) {
      applyAtTime(syncState.time_sec);
      return;
    }

    let rafId = 0;
    const step = () => {
      const sc = syncClockRef.current;
      const elapsedSec = Math.min(0.6, Math.max(0, (performance.now() - sc.recvMs) / 1000));
      const estNow = sc.timeSec + (sc.isPlaying ? elapsedSec * sc.speed : 0);
      applyAtTime(estNow);
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [highlightNotes, song, syncState.is_playing, syncState.time_sec]);

  // Smooth auto-scroll to active measure from desktop playhead (with off-screen page wake-up)
  useEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollRef.current;
    if (!stage || !scroller || !syncState.measure) return;
    const mEl = stage.querySelector<SVGGElement>(
      `g.measure[data-n="${syncState.measure}"], g.measure[n="${syncState.measure}"]`
    );
    if (!mEl) return;

    const scrollToMeasure = (behavior: ScrollBehavior): boolean => {
      const mRect = mEl.getBoundingClientRect();
      const sRect = scroller.getBoundingClientRect();
      if (mRect.height < 1) return false;
      const relTop = mRect.top - sRect.top + scroller.scrollTop;
      const desired = Math.max(0, relTop - scroller.clientHeight * 0.25);
      if (Math.abs(scroller.scrollTop - desired) > 64) {
        scroller.scrollTo({ top: desired, behavior });
      }
      return true;
    };

    if (!scrollToMeasure("smooth")) {
      const pageEl = mEl.closest(".vrv-page") as HTMLElement | null;
      if (pageEl) {
        const pRect = pageEl.getBoundingClientRect();
        const sRect = scroller.getBoundingClientRect();
        const pTop = pRect.top - sRect.top + scroller.scrollTop;
        scroller.scrollTo({ top: Math.max(0, pTop - 24), behavior: "auto" });
        if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = window.requestAnimationFrame(() => {
          scrollRafRef.current = 0;
          scrollToMeasure("smooth");
        });
      }
    }
  }, [syncState.measure]);

  const sendCommand = (action: string, payload?: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "command", action, ...(payload ?? {}) }));
    }
  };

  const turnHalfPage = (dir: 1 | -1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ top: dir * Math.round(el.clientHeight * 0.5), behavior: "smooth" });
  };

  if (!connected) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#111114] text-[#eceae4] flex items-center justify-center p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            connectWithPin(pinInput);
          }}
          className="w-full max-w-[360px] rounded-2xl bg-[#18181c] border border-white/12 p-6 space-y-5 shadow-2xl"
        >
          <div className="flex flex-col items-center text-center gap-2">
            <div className="w-11 h-11 rounded-full bg-white/8 flex items-center justify-center">
              <Wifi className="w-5 h-5 text-[#6fa3d6]" />
            </div>
            <h1 className="text-[18px] font-semibold">Resona Music Stand</h1>
            <p className="text-[13px] text-[#9b9a94]">
              Enter the 4-digit PIN shown in Resona Studio on your desktop.
            </p>
          </div>

          <div className="relative">
            <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#7a7872]" />
            <input
              type="text"
              inputMode="numeric"
              maxLength={4}
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="4-digit PIN"
              className="w-full h-[46px] pl-10 pr-4 rounded-lg bg-[#111114] border border-white/15 focus:border-white/40 mono-num text-[22px] tracking-[0.35em] text-center outline-none"
            />
          </div>

          {authError && (
            <p className="text-[12.5px] text-[#f28585] text-center">{authError}</p>
          )}

          <button
            type="submit"
            disabled={pinInput.length < 4}
            className="w-full h-[44px] rounded-lg bg-[#eceae4] hover:bg-white text-[#141416] text-[15px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            Connect to Studio
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 flex flex-col w-full h-[100dvh] overflow-hidden select-none ${
        darkPaper ? "bg-[#151518] text-[#eceae4]" : "bg-[#f6f3ec] text-[#1c1b18]"
      }`}
    >
      {/* Slim Top Stand Header */}
      <header
        className="flex items-center justify-between px-4 min-h-[52px] bg-[#16161a] text-[#eceae4] border-b border-white/10 shrink-0"
        style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full bg-[#48b884] shrink-0" />
          <span className="font-medium text-[15px] truncate">{song?.title || syncState.title}</span>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 mono-num text-[13px] shrink-0">
          <span>Bar {syncState.measure}</span>
          <span className="text-[#9b9a94]">{Math.round(syncState.speed * 100)}%</span>
          <button
            type="button"
            onClick={toggleHighlightNotes}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12px] font-sans font-medium cursor-pointer transition-colors ${
              highlightNotes
                ? "bg-[#6fa3d6]/25 text-[#9bc4ea] border border-[#6fa3d6]/45"
                : "bg-white/8 hover:bg-white/15 text-[#a19e98] border border-transparent"
            }`}
            title={highlightNotes ? "Hide current note highlights" : "Highlight current notes during playback"}
            aria-pressed={highlightNotes}
          >
            <Highlighter className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Highlight</span>
          </button>
          <button
            type="button"
            onClick={() => setDarkPaper((v) => !v)}
            className="p-2 rounded-md bg-white/8 hover:bg-white/15 cursor-pointer"
            title="Toggle Night Paper"
          >
            {darkPaper ? <Sun className="w-4 h-4 text-[#d8964e]" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Engraved Sheet Viewport */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
        <div className="max-w-[1160px] mx-auto">
          {!song ? (
            <div className="py-24 text-center text-[15px] opacity-60">
              Open any piece on your desktop Resona Studio to view its live Grand Staff here.
            </div>
          ) : (
            <div ref={stageRef} className={`verovio-stage ${darkPaper ? "vrv-dark-paper" : ""}`} />
          )}
        </div>
      </div>

      {/* Large Touch-Friendly Music-Stand Control Dock (respects mobile toolbars & safe-area insets) */}
      <footer
        className="grid grid-cols-4 gap-2 px-2.5 pt-2.5 bg-[#16161a] border-t border-white/10 shrink-0"
        style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom, 0px))" }}
      >
        <button
          type="button"
          onClick={() => turnHalfPage(-1)}
          className="flex items-center justify-center gap-1.5 h-[48px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[13.5px] font-medium cursor-pointer"
        >
          <ChevronUp className="w-5 h-5 shrink-0" />
          <span className="truncate">Half Up</span>
        </button>
        <button
          type="button"
          onClick={() => sendCommand("play_pause")}
          className="flex items-center justify-center gap-1.5 h-[48px] rounded-xl bg-[#eceae4] active:bg-white text-[#141416] text-[14.5px] font-semibold cursor-pointer"
        >
          {syncState.is_playing ? (
            <Pause className="w-5 h-5 fill-current shrink-0" />
          ) : (
            <Play className="w-5 h-5 fill-current shrink-0" />
          )}
          <span className="truncate">{syncState.is_playing ? "Pause" : "Play"}</span>
        </button>
        <button
          type="button"
          onClick={() => sendCommand("loop_restart")}
          className="flex items-center justify-center gap-1.5 h-[48px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[13.5px] font-medium cursor-pointer"
        >
          <RotateCcw className="w-4 h-4 shrink-0" />
          <span className="truncate">Restart</span>
        </button>
        <button
          type="button"
          onClick={() => turnHalfPage(1)}
          className="flex items-center justify-center gap-1.5 h-[48px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[13.5px] font-medium cursor-pointer"
        >
          <ChevronDown className="w-5 h-5 shrink-0" />
          <span className="truncate">Half Down</span>
        </button>
      </footer>
    </div>
  );
};
