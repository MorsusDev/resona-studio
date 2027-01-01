/**
 * Transparent OBS Studio Browser Source Overlay (`/?mode=overlay` or `/overlay`):
 * - Alpha-transparent background by default (`?bg=green` for chroma key, `?bg=dark` for studio dark)
 * - Streams live falling notes, glowing 88-key keyboard, and detected chord symbol in real time
 *   from desktop Resona Studio over `WS /ws/companion?role=overlay` + `BroadcastChannel`.
 */

import React, { useEffect, useRef, useState } from "react";
import { api, type NoteEvent } from "../api/client";
import { KEY_BY_PITCH, PIANO_GEOMETRY } from "./pianoGeometry";
import { getHandPalette, setCustomHandColors, type HandPaletteId } from "../midi/midiSettings";

interface OverlaySyncState {
  song_id: string | null;
  title: string;
  time_sec: number;
  is_playing: boolean;
  speed: number;
  live_pitches: number[];
  chord: string;
  palette: HandPaletteId;
}

export const ObsOverlayView: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<OverlaySyncState>({
    song_id: null,
    title: "",
    time_sec: 0,
    is_playing: false,
    speed: 1,
    live_pitches: [],
    chord: "",
    palette: "classic",
  });
  const lastSyncMsRef = useRef<number>(performance.now());
  const notesRef = useRef<NoteEvent[]>([]);
  const loadedSongIdRef = useRef<string | null>(null);
  const [chordBanner, setChordBanner] = useState("");
  const [titleText, setTitleText] = useState("");

  const params = new URLSearchParams(window.location.search);
  const bgMode = params.get("bg") || "transparent";

  useEffect(() => {
    const prevHtmlBg = document.documentElement.style.background;
    const prevBodyBg = document.body.style.background;
    const bgVal =
      bgMode === "green" ? "#00b140" : bgMode === "dark" ? "#0d0e12" : "transparent";
    document.documentElement.style.background = bgVal;
    document.body.style.background = bgVal;
    return () => {
      document.documentElement.style.background = prevHtmlBg;
      document.body.style.background = prevBodyBg;
    };
  }, [bgMode]);

  useEffect(() => {
    const applyState = (data: Partial<OverlaySyncState> & { palette_rh?: string; palette_lh?: string }) => {
      if (data.palette_rh && data.palette_lh) setCustomHandColors(data.palette_rh, data.palette_lh);
      const cur = stateRef.current;
      stateRef.current = {
        song_id: data.song_id ?? cur.song_id,
        title: data.title ?? cur.title,
        time_sec: typeof data.time_sec === "number" ? data.time_sec : cur.time_sec,
        is_playing: typeof data.is_playing === "boolean" ? data.is_playing : cur.is_playing,
        speed: typeof data.speed === "number" ? data.speed : cur.speed,
        live_pitches: Array.isArray(data.live_pitches) ? data.live_pitches : cur.live_pitches,
        chord: typeof data.chord === "string" ? data.chord : cur.chord,
        palette: (data.palette as HandPaletteId) || cur.palette,
      };
      lastSyncMsRef.current = performance.now();
      setChordBanner(stateRef.current.chord);
      setTitleText(stateRef.current.title);

      const sid = stateRef.current.song_id;
      if (sid && sid !== loadedSongIdRef.current) {
        loadedSongIdRef.current = sid;
        void api
          .getSong(sid)
          .then((song) => {
            notesRef.current = song.notes ?? [];
          })
          .catch(() => {});
      }
    };

    // 1. WebSocket connection to local FastAPI companion hub (works directly in OBS Browser Source)
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const connectWs = () => {
      if (closed) return;
      try {
        ws = new WebSocket(api.companionWsUrl("overlay"));
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data as string) as { type?: string; data?: Partial<OverlaySyncState> };
            if (msg.type === "state" && msg.data) applyState(msg.data);
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!closed) reconnectTimer = window.setTimeout(connectWs, 1500);
        };
      } catch {
        if (!closed) reconnectTimer = window.setTimeout(connectWs, 2000);
      }
    };
    connectWs();

    // 2. BroadcastChannel fallback for zero-latency local browser tabs
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel("resona_studio_sync");
      bc.onmessage = (ev) => {
        if (ev.data?.type === "state" && ev.data.data) applyState(ev.data.data);
      };
    }

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
      bc?.close();
    };
  }, []);

  // 60fps alpha-transparent falling-notes + glowing keybed canvas renderer
  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = Math.max(1, window.innerWidth);
        const H = Math.max(1, window.innerHeight);
        if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
          canvas.width = Math.floor(W * dpr);
          canvas.height = Math.floor(H * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, W, H);
          if (bgMode === "green") {
            ctx.fillStyle = "#00b140";
            ctx.fillRect(0, 0, W, H);
          } else if (bgMode === "dark") {
            ctx.fillStyle = "#0d0e12";
            ctx.fillRect(0, 0, W, H);
          }

          const st = stateRef.current;
          const elapsed = st.is_playing ? ((performance.now() - lastSyncMsRef.current) / 1000) * st.speed : 0;
          const now = st.time_sec + elapsed;
          const pal = getHandPalette(st.palette);

          const kbH = Math.round(Math.min(130, H * 0.17));
          const rollH = H - kbH;
          const strikeY = rollH - 4;
          const lookahead = 3.0;
          const pxPerSec = (rollH - 8) / lookahead;

          const activeHands = new Map<number, "L" | "R" | "live">();
          st.live_pitches.forEach((p) => activeHands.set(p, "live"));

          const notes = notesRef.current;
          for (let i = 0; i < notes.length; i++) {
            const n = notes[i];
            if (n.onset > now + lookahead) break;
            if (n.offset < now - 0.12) continue;
            const geom = KEY_BY_PITCH[n.pitch];
            if (!geom) continue;
            const pad = geom.isBlack ? 1 : 1.6;
            const x = geom.x * W + pad;
            const w = Math.max(4, geom.w * W - pad * 2);
            const yBot = strikeY - (n.onset - now) * pxPerSec;
            const yTop = strikeY - (n.offset - now) * pxPerSec;
            const drawTop = Math.max(0, yTop);
            const drawBot = Math.min(strikeY, yBot);
            const h = Math.max(5, drawBot - drawTop);
            if (drawBot < 0 || drawTop > strikeY) continue;

            const isActive = n.onset <= now && n.offset >= now;
            if (isActive && !activeHands.has(n.pitch)) activeHands.set(n.pitch, n.hand);

            const color = n.hand === "L" ? (isActive ? pal.lhBrightCss : pal.lhCss) : isActive ? pal.rhBrightCss : pal.rhCss;
            ctx.save();
            ctx.globalAlpha = isActive ? 0.98 : 0.84;
            ctx.fillStyle = color;
            ctx.shadowColor = color;
            ctx.shadowBlur = isActive ? 16 : 4;
            ctx.beginPath();
            ctx.roundRect(x, drawTop, w, h, 4);
            ctx.fill();
            ctx.restore();
          }

          // Translucent strike horizon glow
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.fillRect(0, strikeY, W, 2);

          // 88-Key Sculpted Keyboard
          const kbTop = rollH;
          for (const k of PIANO_GEOMETRY) {
            if (k.isBlack) continue;
            const x = k.x * W;
            const w = k.w * W;
            const tag = activeHands.get(k.pitch);
            ctx.fillStyle =
              tag === "live"
                ? "#5ce8a4"
                : tag === "R"
                ? pal.rhBrightCss
                : tag === "L"
                ? pal.lhBrightCss
                : "rgba(246, 243, 236, 0.94)";
            ctx.fillRect(x, kbTop, w - 1, kbH);
            ctx.strokeStyle = "rgba(0,0,0,0.35)";
            ctx.lineWidth = 1;
            ctx.strokeRect(x, kbTop, w, kbH);
          }

          const blackH = Math.round(kbH * 0.58);
          for (const k of PIANO_GEOMETRY) {
            if (!k.isBlack) continue;
            const x = k.x * W;
            const w = k.w * W;
            const tag = activeHands.get(k.pitch);
            ctx.fillStyle =
              tag === "live"
                ? "#48b884"
                : tag === "R"
                ? pal.rhCss
                : tag === "L"
                ? pal.lhCss
                : "#16161b";
            ctx.fillRect(x, kbTop, w, blackH);
            ctx.strokeStyle = "rgba(0,0,0,0.85)";
            ctx.strokeRect(x, kbTop, w, blackH);
          }
        }
      }
      rafId = window.requestAnimationFrame(render);
    };
    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [bgMode]);

  return (
    <div className="relative w-screen h-screen overflow-hidden select-none" style={{ background: "transparent" }}>
      <canvas ref={canvasRef} className="block w-full h-full" />
      {(chordBanner || titleText) && (
        <div className="pointer-events-none absolute top-4 left-4 flex items-center gap-3">
          {titleText && (
            <div className="px-3.5 py-1.5 rounded-lg bg-black/55 backdrop-blur-md border border-white/15 text-[14px] font-medium text-[#eceae4]">
              {titleText}
            </div>
          )}
          {chordBanner && (
            <div className="px-4 py-1.5 rounded-lg bg-[#141419]/80 backdrop-blur-md border border-white/20 mono-num text-[18px] font-bold text-[#68c99a] shadow-xl">
              {chordBanner}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
