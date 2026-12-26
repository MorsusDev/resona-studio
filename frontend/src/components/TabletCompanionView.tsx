/**
 * Wireless iPad / Tablet "Music Stand" Companion View (`/?mode=companion` or `/companion`):
 * - Connects over local Wi-Fi to desktop Resona Studio using a 4-digit PIN
 * - Full-screen Verovio Grand Staff sheet music synced in real time to the desktop playhead
 * - Large touch-friendly Half-Page Turns, Play/Pause, and Loop Restart controls
 */

import React, { useEffect, useRef, useState } from "react";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { ChevronDown, ChevronUp, Lock, Moon, Pause, Play, RotateCcw, Sun, Wifi } from "lucide-react";
import { api, type SongDetail } from "../api/client";

let compVrvPromise: Promise<VerovioToolkit> | null = null;
function getCompVerovio(): Promise<VerovioToolkit> {
  if (!compVrvPromise) {
    compVrvPromise = createVerovioModule().then((mod) => new VerovioToolkit(mod));
  }
  return compVrvPromise;
}

interface CompanionSyncPayload {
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
  const [syncState, setSyncState] = useState<CompanionSyncPayload>({
    song_id: null,
    title: "Waiting for Desktop Studio...",
    time_sec: 0,
    is_playing: false,
    measure: 1,
    speed: 1,
  });
  const [song, setSong] = useState<SongDetail | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadedSongIdRef = useRef<string | null>(null);

  const connectWithPin = (pin: string) => {
    setAuthError(null);
    try {
      wsRef.current?.close();
    } catch {
      // ignore
    }
    const ws = new WebSocket(api.companionWsUrl("tablet", pin.trim()));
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
          setSyncState((prev) => ({ ...prev, ...msg.data }));
          const sid = msg.data.song_id;
          if (sid && sid !== loadedSongIdRef.current) {
            loadedSongIdRef.current = sid;
            void api
              .getSong(sid)
              .then((s) => setSong(s))
              .catch(() => {});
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

  // Render full-width Grand Staff via Verovio when song changes
  useEffect(() => {
    if (!song?.musicxml || !stageRef.current) return;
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
        if (!cancelled && stageRef.current) stageRef.current.innerHTML = pages.join("");
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [song?.id, song?.musicxml]);

  // Smooth auto-scroll to active measure from desktop playhead
  useEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollRef.current;
    if (!stage || !scroller || !syncState.measure) return;
    const mEl = stage.querySelector<SVGGElement>(
      `g.measure[data-n="${syncState.measure}"], g.measure[n="${syncState.measure}"]`
    );
    if (!mEl) return;
    const mRect = mEl.getBoundingClientRect();
    const sRect = scroller.getBoundingClientRect();
    const relTop = mRect.top - sRect.top + scroller.scrollTop;
    const desired = Math.max(0, relTop - scroller.clientHeight * 0.25);
    if (Math.abs(scroller.scrollTop - desired) > 64) {
      scroller.scrollTo({ top: desired, behavior: "smooth" });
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
      <div className="min-h-screen w-screen bg-[#111114] text-[#eceae4] flex items-center justify-center p-6">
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
      className={`flex flex-col w-screen h-screen overflow-hidden select-none ${
        darkPaper ? "bg-[#151518] text-[#eceae4]" : "bg-[#f6f3ec] text-[#1c1b18]"
      }`}
    >
      {/* Slim Top Stand Header */}
      <header className="flex items-center justify-between px-4 h-[52px] bg-[#16161a] text-[#eceae4] border-b border-white/10 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full bg-[#48b884] shrink-0" />
          <span className="font-medium text-[15px] truncate">{song?.title || syncState.title}</span>
        </div>
        <div className="flex items-center gap-3 mono-num text-[13px] shrink-0">
          <span>Bar {syncState.measure}</span>
          <span className="text-[#9b9a94]">{Math.round(syncState.speed * 100)}%</span>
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
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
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

      {/* Large Touch-Friendly Music-Stand Control Dock */}
      <footer className="grid grid-cols-4 gap-2 p-2.5 bg-[#16161a] border-t border-white/10 shrink-0">
        <button
          type="button"
          onClick={() => turnHalfPage(-1)}
          className="flex items-center justify-center gap-1.5 h-[50px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[14px] font-medium cursor-pointer"
        >
          <ChevronUp className="w-5 h-5" />
          Half Up
        </button>
        <button
          type="button"
          onClick={() => sendCommand("play_pause")}
          className="flex items-center justify-center gap-1.5 h-[50px] rounded-xl bg-[#eceae4] active:bg-white text-[#141416] text-[15px] font-semibold cursor-pointer"
        >
          {syncState.is_playing ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current" />}
          {syncState.is_playing ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          onClick={() => sendCommand("loop_restart")}
          className="flex items-center justify-center gap-1.5 h-[50px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[14px] font-medium cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" />
          Restart
        </button>
        <button
          type="button"
          onClick={() => turnHalfPage(1)}
          className="flex items-center justify-center gap-1.5 h-[50px] rounded-xl bg-white/8 active:bg-white/18 text-[#eceae4] text-[14px] font-medium cursor-pointer"
        >
          <ChevronDown className="w-5 h-5" />
          Half Down
        </button>
      </footer>
    </div>
  );
};
