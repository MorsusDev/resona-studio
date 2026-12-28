/**
 * PixiJS 8 (WebGPU / WebGL2) 120fps Batched Vertical Piano Roll:
 * - Warm matte obsidian stage (#111114) + satin slate-cerulean RH (#6FA3D6) & brushed honey-amber LH (#D8964E)
 * - Soft contact glow & subtle sparks at the strike line; zero debug overlays
 * - Full direct editing when paused:
 *   • Double-click empty lane -> add a new note at that pitch & time
 *   • Click / Shift+Click -> single or multi-note selection
 *   • Drag body -> adjust timing; Drag top edge -> resize duration
 *   • Right-click -> clean desktop context menu (Flip Hand, Finger 1-5, Loop Bar, Delete)
 */

import React, { useEffect, useRef, useState } from "react";
import { Application, Container, Graphics, NineSliceSprite, Sprite, Texture } from "pixi.js";
import { ArrowLeftRight, Eye, EyeOff, Merge, Repeat, Trash2, X } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import { getHandPalette } from "../midi/midiSettings";
import { midiToName } from "../midi/theory";
import { useStudioStore } from "../store/studioStore";
import { KEY_BY_PITCH, PIANO_GEOMETRY } from "./pianoGeometry";

interface VisibleRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  onset: number;
  offset: number;
  pitch: number;
  hand: "L" | "R";
}

interface Spark {
  sprite: Sprite;
  vx: number;
  vy: number;
  baseScale: number;
  swayPhase: number;
  swayAmp: number;
  life: number;
  maxLife: number;
  maxAlpha: number;
}

interface ImpactRing {
  sprite: Sprite;
  baseSize: number;
  life: number;
  maxLife: number;
  maxAlpha: number;
}

function makeRoundedNoteTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 48;
  c.height = 64;
  const g = c.getContext("2d")!;
  const r = 8;

  const drawPill = (x: number, y: number, w: number, h: number, rad: number) => {
    g.beginPath();
    g.moveTo(x + rad, y);
    g.lineTo(x + w - rad, y);
    g.quadraticCurveTo(x + w, y, x + w, y + rad);
    g.lineTo(x + w, y + h - rad);
    g.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    g.lineTo(x + rad, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - rad);
    g.lineTo(x, y + rad);
    g.quadraticCurveTo(x, y, x + rad, y);
    g.closePath();
  };

  // Sculpted cylindrical satin-glass shading across width (dark edge -> bright gloss -> satin center)
  const hGrad = g.createLinearGradient(0, 0, c.width, 0);
  hGrad.addColorStop(0.0, "rgba(185, 185, 185, 1)");
  hGrad.addColorStop(0.18, "rgba(255, 255, 255, 1)");
  hGrad.addColorStop(0.45, "rgba(242, 242, 242, 1)");
  hGrad.addColorStop(0.84, "rgba(222, 222, 222, 1)");
  hGrad.addColorStop(1.0, "rgba(170, 170, 170, 1)");
  drawPill(0.5, 0.5, c.width - 1, c.height - 1, r);
  g.fillStyle = hGrad;
  g.fill();

  // Subtle top-to-bottom specular highlight
  const vGrad = g.createLinearGradient(0, 0, 0, c.height);
  vGrad.addColorStop(0.0, "rgba(255, 255, 255, 0.34)");
  vGrad.addColorStop(0.16, "rgba(255, 255, 255, 0.06)");
  vGrad.addColorStop(0.84, "rgba(255, 255, 255, 0.0)");
  vGrad.addColorStop(1.0, "rgba(255, 255, 255, 0.22)");
  drawPill(1, 1, c.width - 2, c.height - 2, r - 0.5);
  g.fillStyle = vGrad;
  g.fill();

  // Crisp 1px frosted glass inner rim
  drawPill(1, 1, c.width - 2, c.height - 2, r - 0.5);
  g.strokeStyle = "rgba(255, 255, 255, 0.36)";
  g.lineWidth = 1.25;
  g.stroke();

  return Texture.from(c);
}

function makeRadialGlowTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  grad.addColorStop(0.22, "rgba(255, 255, 255, 0.62)");
  grad.addColorStop(0.55, "rgba(255, 255, 255, 0.16)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return Texture.from(c);
}

function makeLightPlumeTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 192;
  const g = c.getContext("2d")!;
  const img = g.createImageData(c.width, c.height);
  for (let y = 0; y < c.height; y++) {
    // 1 at bottom (strike line), smoothly decaying to 0 at top
    const v = y / (c.height - 1);
    const vFade = Math.pow(v, 2.6);
    for (let x = 0; x < c.width; x++) {
      const u = (x / (c.width - 1)) * 2 - 1;
      const hFade = Math.exp(-3.6 * u * u);
      const a = Math.round(Math.min(1, vFade * hFade) * 255);
      const idx = (y * c.width + x) * 4;
      img.data[idx] = 255;
      img.data[idx + 1] = 255;
      img.data[idx + 2] = 255;
      img.data[idx + 3] = a;
    }
  }
  g.putImageData(img, 0, 0);
  return Texture.from(c);
}

function makeBokehOrbTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 32;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  grad.addColorStop(0.28, "rgba(255, 255, 255, 0.85)");
  grad.addColorStop(0.62, "rgba(255, 255, 255, 0.22)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return Texture.from(c);
}

function makeImpactRingTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 96;
  c.height = 96;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(48, 48, 22, 48, 48, 46);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 0.0)");
  grad.addColorStop(0.55, "rgba(255, 255, 255, 0.08)");
  grad.addColorStop(0.82, "rgba(255, 255, 255, 0.72)");
  grad.addColorStop(0.94, "rgba(255, 255, 255, 0.18)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 96, 96);
  return Texture.from(c);
}

function makeLabelTexture(text: string): Texture {
  const c = document.createElement("canvas");
  const dpr = 2;
  const font = '600 10px "JetBrains Mono", monospace';
  const g = c.getContext("2d")!;
  g.font = font;
  const metrics = g.measureText(text);
  const w = Math.max(12, Math.ceil(metrics.width + 6));
  const h = 15;
  c.width = w * dpr;
  c.height = h * dpr;
  g.scale(dpr, dpr);
  g.font = font;
  g.fillStyle = "#0f1115";
  g.textAlign = "center";
  g.textBaseline = "bottom";
  g.fillText(text, w / 2, h - 1);
  return Texture.from(c);
}

interface ContextMenuState {
  x: number;
  y: number;
  noteId: string;
  pitch: number;
  hand: "L" | "R";
  onset: number;
}

export const PianoRollCanvas: React.FC = () => {
  const hostRef = useRef<HTMLDivElement>(null);
  const visibleRectsRef = useRef<VisibleRect[]>([]);
  const dragRef = useRef<{
    noteId: string;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    origOnset: number;
    origOffset: number;
    origPitch: number;
    previewOnset: number;
    previewOffset: number;
    previewPitch: number;
    moved: boolean;
  } | null>(null);

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  const currentSong = useStudioStore((s) => s.currentSong);
  const selectedNoteId = useStudioStore((s) => s.selectedNoteId);
  const selectedNoteIds = useStudioStore((s) => s.selectedNoteIds);
  const rollLookaheadSec = useStudioStore((s) => s.rollLookaheadSec);
  const selectNote = useStudioStore((s) => s.selectNote);
  const addNoteAt = useStudioStore((s) => s.addNoteAt);
  const flipSelectedNoteHand = useStudioStore((s) => s.flipSelectedNoteHand);
  const nudgeSelectedNotesPitch = useStudioStore((s) => s.nudgeSelectedNotesPitch);
  const toggleSelectedNotesDeactivated = useStudioStore((s) => s.toggleSelectedNotesDeactivated);
  const joinSelectedNotes = useStudioStore((s) => s.joinSelectedNotes);
  const setSelectedNoteFinger = useStudioStore((s) => s.setSelectedNoteFinger);
  const deleteSelectedNote = useStudioStore((s) => s.deleteSelectedNote);
  const updateNoteTiming = useStudioStore((s) => s.updateNoteTiming);
  const setRollLookaheadSec = useStudioStore((s) => s.setRollLookaheadSec);
  const setLoop = useStudioStore((s) => s.setLoop);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let destroyed = false;
    let app: Application | null = null;
    let ro: ResizeObserver | null = null;
    let resizeRafId = 0;
    const customTextures: Texture[] = [];

    const initPixi = async () => {
      const instance = new Application();
      await instance.init({
        resizeTo: host,
        backgroundColor: 0x0d0e12,
        antialias: false,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 1.5),
      });
      instance.ticker.maxFPS = 60;

      if (destroyed) {
        instance.destroy(true);
        return;
      }

      app = instance;
      host.innerHTML = "";
      instance.canvas.style.display = "block";
      instance.canvas.style.width = "100%";
      instance.canvas.style.height = "100%";
      host.appendChild(instance.canvas);

      const noteTex = makeRoundedNoteTexture();
      const radialGlowTex = makeRadialGlowTexture();
      const plumeTex = makeLightPlumeTexture();
      const orbTex = makeBokehOrbTexture();
      const ringTex = makeImpactRingTexture();
      customTextures.push(noteTex, radialGlowTex, plumeTex, orbTex, ringTex);

      const bgLayer = new Graphics();
      const gridLayer = new Container();
      const plumeLayer = new Container();
      const glowLayer = new Container();
      const noteLayer = new Container();
      const flareLayer = new Container();
      const sparkLayer = new Container();
      const labelLayer = new Container();
      const hudLayer = new Graphics();

      instance.stage.addChild(bgLayer, gridLayer, plumeLayer, glowLayer, noteLayer, flareLayer, sparkLayer, labelLayer, hudLayer);

      const bodyPool: NineSliceSprite[] = [];
      const gridPool: Sprite[] = [];
      const plumePool: Sprite[] = [];
      const glowPool: Sprite[] = [];
      const flarePool: Sprite[] = [];
      const labelPool: Sprite[] = [];
      const labelTexCache = new Map<string, Texture>();
      const freeSparkSprites: Sprite[] = [];
      const freeRingSprites: Sprite[] = [];
      const sparks: Spark[] = [];
      const rings: ImpactRing[] = [];
      let activePrevFrame = new Set<string>();
      let activeNow = new Set<string>();
      let livePrevFrame = new Set<number>();
      const liveNow = new Set<number>();
      const selectedSet = new Set<string>();
      let sustainEmitAccum = 0;
      let cachedBgRef: unknown = null;
      let cachedDownbeatSet = new Set<number>();
      let cachedReviewRef: unknown = null;
      let cachedReviewById: Map<string, string> | null = null;
      let hudDirty = true;
      let lastIdleFrameSig = "";
      const rectsPool: VisibleRect[] = [];

      const loopBandSprite = new Sprite(Texture.WHITE);
      loopBandSprite.tint = 0xe3963e;
      loopBandSprite.alpha = 0.05;
      loopBandSprite.visible = false;
      gridLayer.addChild(loopBandSprite);

      const sustainBarSprite = new Sprite(Texture.WHITE);
      sustainBarSprite.tint = 0xf4ead8;
      sustainBarSprite.visible = false;
      flareLayer.addChild(sustainBarSprite);

      const sustainGlowSprite = new Sprite(Texture.WHITE);
      sustainGlowSprite.tint = 0xffe4b8;
      sustainGlowSprite.visible = false;
      flareLayer.addChild(sustainGlowSprite);

      const strikeLineSprite = new Sprite(Texture.WHITE);
      strikeLineSprite.tint = 0xffffff;
      flareLayer.addChild(strikeLineSprite);

      const getGridLine = (idx: number): Sprite => {
        if (idx < gridPool.length) return gridPool[idx];
        const s = new Sprite(Texture.WHITE);
        gridLayer.addChild(s);
        gridPool.push(s);
        return s;
      };

      const getLabelTex = (text: string): Texture => {
        let tex = labelTexCache.get(text);
        if (!tex) {
          tex = makeLabelTexture(text);
          labelTexCache.set(text, tex);
          customTextures.push(tex);
        }
        return tex;
      };

      const getBodySprite = (idx: number): NineSliceSprite => {
        if (idx < bodyPool.length) return bodyPool[idx];
        const s = new NineSliceSprite({
          texture: noteTex,
          leftWidth: 9,
          topHeight: 9,
          rightWidth: 9,
          bottomHeight: 9,
        });
        noteLayer.addChild(s);
        bodyPool.push(s);
        return s;
      };

      const getPlumeSprite = (idx: number): Sprite => {
        if (idx < plumePool.length) return plumePool[idx];
        const s = new Sprite(plumeTex);
        s.blendMode = "add";
        s.anchor.set(0.5, 1);
        plumeLayer.addChild(s);
        plumePool.push(s);
        return s;
      };

      const getGlowSprite = (idx: number): Sprite => {
        if (idx < glowPool.length) return glowPool[idx];
        const s = new Sprite(radialGlowTex);
        s.blendMode = "add";
        s.anchor.set(0.5, 0.5);
        glowLayer.addChild(s);
        glowPool.push(s);
        return s;
      };

      const getFlareSprite = (idx: number): Sprite => {
        if (idx < flarePool.length) return flarePool[idx];
        const s = new Sprite(radialGlowTex);
        s.blendMode = "add";
        s.anchor.set(0.5, 0.5);
        flareLayer.addChild(s);
        flarePool.push(s);
        return s;
      };

      const getLabelSprite = (idx: number): Sprite => {
        if (idx < labelPool.length) return labelPool[idx];
        const s = new Sprite(Texture.EMPTY);
        s.anchor.set(0.5, 1);
        s.scale.set(0.5); // rendered at 2x DPR for crisp text with 0 per-frame redraws
        labelLayer.addChild(s);
        labelPool.push(s);
        return s;
      };

      const spawnImpactRing = (cx: number, y: number, color: number, vel01: number, fxScale: number) => {
        if (rings.length >= 36 || fxScale <= 0) return;
        const s = freeRingSprites.pop() ?? (() => {
          const sp = new Sprite(ringTex);
          sp.anchor.set(0.5, 0.5);
          sp.blendMode = "add";
          flareLayer.addChild(sp);
          return sp;
        })();
        s.visible = true;
        s.tint = color;
        s.x = cx;
        s.y = y - 1;
        s.width = 12;
        s.height = 8;
        rings.push({
          sprite: s,
          baseSize: (34 + vel01 * 38) * fxScale,
          life: 0,
          maxLife: 0.28 + vel01 * 0.14,
          maxAlpha: Math.min(0.85, (0.38 + vel01 * 0.36) * fxScale),
        });
      };

      const spawnSparks = (
        cx: number,
        y: number,
        color: number,
        count: number,
        vel01: number,
        fxScale: number,
        spreadX = 12
      ) => {
        const cap = fxScale >= 0.9 ? 280 : 120;
        for (let k = 0; k < count && sparks.length < cap; k++) {
          const s = freeSparkSprites.pop() ?? (() => {
            const sp = new Sprite(orbTex);
            sp.anchor.set(0.5, 0.5);
            sp.blendMode = "add";
            sparkLayer.addChild(sp);
            return sp;
          })();
          const isHotCore = Math.random() < 0.32;
          const size = (2.8 + Math.random() * 5.8) * (0.7 + vel01 * 0.5) * Math.max(0.65, fxScale);
          s.visible = true;
          s.width = size;
          s.height = size;
          s.tint = isHotCore ? 0xfff6e8 : color;
          s.x = cx + (Math.random() - 0.5) * spreadX;
          s.y = y - Math.random() * 6;
          sparks.push({
            sprite: s,
            vx: (Math.random() - 0.5) * (46 + vel01 * 48),
            vy: -(44 + Math.random() * (98 + vel01 * 76)),
            baseScale: size / 32,
            swayPhase: Math.random() * Math.PI * 2,
            swayAmp: 10 + Math.random() * 24,
            life: 0,
            maxLife: 0.42 + Math.random() * 0.55,
            maxAlpha: (isHotCore ? 0.92 : 0.78) * Math.min(1, fxScale + 0.12),
          });
        }
      };

      let lastW = 0;
      let lastH = 0;
      const drawStaticBackdrop = (w: number, h: number) => {
        const strikeY = h - 6;
        bgLayer.clear();
        for (const k of PIANO_GEOMETRY) {
          const kx = k.x * w;
          const kw = k.w * w;
          if (k.isBlack) {
            bgLayer.rect(kx, 0, kw, strikeY).fill({ color: 0x000000, alpha: 0.3 });
          } else if (k.pitch % 12 === 0) {
            bgLayer.rect(kx, 0, 1, strikeY).fill({ color: 0xffffff, alpha: 0.048 });
          }
        }
        // Subtle atmospheric keybed floor shadow
        bgLayer.rect(0, strikeY - 26, w, 26).fill({ color: 0x050608, alpha: 0.28 });
        lastW = w;
        lastH = h;
      };

      ro = new ResizeObserver(() => {
        if (!app || destroyed || resizeRafId) return;
        resizeRafId = window.requestAnimationFrame(() => {
          resizeRafId = 0;
          if (!app || destroyed) return;
          const w = Math.max(1, Math.floor(host.clientWidth));
          const h = Math.max(1, Math.floor(host.clientHeight));
          if (w === lastW && h === lastH) return;
          app.renderer.resize(w, h);
          app.canvas.style.width = "100%";
          app.canvas.style.height = "100%";
          drawStaticBackdrop(w, h);
        });
      });
      ro.observe(host);
      drawStaticBackdrop(instance.screen.width, instance.screen.height);

      instance.ticker.add((ticker) => {
        if (destroyed) return;
        const width = instance.screen.width;
        const height = instance.screen.height;
        const resized = width !== lastW || height !== lastH;
        if (resized) {
          drawStaticBackdrop(width, height);
          lastIdleFrameSig = "";
        }

        const st = useStudioStore.getState();
        const song = st.currentSong;
        const now = masterClock.getTime();
        const lookahead = st.rollLookaheadSec;
        const drag = dragRef.current;

        // Idle skip: when paused with zero active particles and unchanged visual state, skip full WebGL redraw
        if (!st.isPlaying && sparks.length === 0 && rings.length === 0 && !drag) {
          const selNoteObj = st.selectedNoteId ? song?.notes.find((x) => x.id === st.selectedNoteId) : null;
          const idleSig = `${width}x${height}|${song?.id ?? ""}|${song?.notes.length ?? 0}|${song?.note_count ?? 0}|${selNoteObj?.pitch ?? ""}|${selNoteObj?.onset ?? ""}|${selNoteObj?.hand ?? ""}|${now.toFixed(3)}|${lookahead}|${st.transpose}|${st.rhEnabled ? 1 : 0}${st.lhEnabled ? 1 : 0}|${st.rollFxPreset}|${st.showPitchLabels ? 1 : 0}|${st.hardware.handPaletteId}|${st.hardware.showHandBadges ? 1 : 0}|${st.selectedNoteId ?? ""}|${st.selectedNoteIds.length}|${st.livePressedPitches.join(",")}|${st.loopEnabled ? `${st.loopStart}-${st.loopEnd}` : ""}|${st.reviewPlaybackMode}|${st.arrangementMode}|${st.rhythmicVariation}|${st.reviewOverlay ? 1 : 0}`;
          if (idleSig === lastIdleFrameSig) return;
          lastIdleFrameSig = idleSig;
        } else {
          lastIdleFrameSig = "";
        }

        const strikeY = height - 6;
        const pxPerSec = (height - 10) / lookahead;
        const dtSec = Math.min(0.05, ticker.deltaMS / 1000);
        const fxPreset = st.rollFxPreset;
        const fxScale = fxPreset === "cinema" ? 1.0 : fxPreset === "studio" ? 0.55 : 0.0;
        sustainEmitAccum += dtSec;
        const emitSustainPulse = sustainEmitAccum >= 0.09;
        if (emitSustainPulse) sustainEmitAccum = 0;

        if (hudDirty) {
          hudLayer.clear();
          hudDirty = false;
        }

        let gridIdx = 0;
        let bodyIdx = 0;
        let plumeIdx = 0;
        let glowIdx = 0;
        let flareIdx = 0;
        let labelIdx = 0;
        let rectCount = 0;
        activeNow.clear();
        liveNow.clear();
        for (let k = 0; k < st.livePressedPitches.length; k++) liveNow.add(st.livePressedPitches[k]);
        selectedSet.clear();
        for (let k = 0; k < st.selectedNoteIds.length; k++) selectedSet.add(st.selectedNoteIds[k]);
        loopBandSprite.visible = false;
        sustainBarSprite.visible = false;
        sustainGlowSprite.visible = false;

        if (song) {
          // Rubato-aware beat & barline grid (pooled sprites -> zero Graphics geometry churn)
          const bg = song.beat_grid;
          if (bg && bg.beats && bg.beats.length > 0) {
            if (cachedBgRef !== bg) {
              cachedBgRef = bg;
              cachedDownbeatSet = new Set(bg.downbeats.map((d) => Math.round(d * 100)));
            }
            const beatsArr = bg.beats;
            let loB = 0;
            let hiB = beatsArr.length;
            while (loB < hiB) {
              const mid = (loB + hiB) >> 1;
              if (beatsArr[mid] < now) loB = mid + 1;
              else hiB = mid;
            }
            for (let b = loB; b < beatsArr.length; b++) {
              const bt = beatsArr[b];
              if (bt > now + lookahead) break;
              const y = strikeY - (bt - now) * pxPerSec;
              if (y < 0 || y > strikeY) continue;
              const isBar = cachedDownbeatSet.has(Math.round(bt * 100));
              const gl = getGridLine(gridIdx++);
              gl.visible = true;
              gl.x = 0;
              gl.y = y;
              gl.width = width;
              gl.height = 1;
              gl.alpha = isBar ? 0.085 : 0.024;
            }
          } else {
            const bpm = song.bpm || 120;
            const beatSec = 60 / bpm;
            const beatsPerBar = parseInt(song.time_signature.split("/")[0] || "4", 10) || 4;
            const firstBeat = Math.max(0, Math.floor(now / beatSec));
            const lastBeat = Math.ceil((now + lookahead) / beatSec);
            for (let b = firstBeat; b <= lastBeat; b++) {
              const bt = b * beatSec;
              const y = strikeY - (bt - now) * pxPerSec;
              if (y < 0 || y > strikeY) continue;
              const isBar = b % beatsPerBar === 0;
              const gl = getGridLine(gridIdx++);
              gl.visible = true;
              gl.x = 0;
              gl.y = y;
              gl.width = width;
              gl.height = 1;
              gl.alpha = isBar ? 0.08 : 0.022;
            }
          }

          if (st.loopEnabled) {
            const yStart = strikeY - (st.loopStart - now) * pxPerSec;
            const yEnd = strikeY - (st.loopEnd - now) * pxPerSec;
            const top = Math.max(0, Math.min(yStart, yEnd));
            const bot = Math.min(strikeY, Math.max(yStart, yEnd));
            if (bot > top) {
              loopBandSprite.visible = true;
              loopBandSprite.x = 0;
              loopBandSprite.y = top;
              loopBandSprite.width = width;
              loopBandSprite.height = bot - top;
            }
          }

          const notes =
            st.rhythmicVariation === "straight" && st.arrangementMode === "original"
              ? song.notes
              : pianoEngine.getEffectiveNotes();
          const transpose = st.transpose;
          const expectedWait = pianoEngine.getExpectedWaitPitches();
          const pal = getHandPalette(st.hardware.handPaletteId);
          const showBadges = st.hardware.showHandBadges;
          const reviewOv = st.reviewOverlay;
          const reviewMode = st.reviewPlaybackMode;
          if (cachedReviewRef !== reviewOv) {
            cachedReviewRef = reviewOv;
            if (reviewOv && reviewOv.result.note_reviews) {
              cachedReviewById = new Map();
              for (const nr of reviewOv.result.note_reviews) {
                cachedReviewById.set(nr.ref_id, nr.status);
              }
            } else {
              cachedReviewById = null;
            }
          }
          const reviewById = cachedReviewById;

          // Binary search to skip notes long finished (O(log N) instead of scanning 3,500+ notes every frame)
          let startIdx = 0;
          if (!drag && notes.length > 64) {
            const minOnset = now - 12.0;
            let lo = 0;
            let hi = notes.length;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (notes[mid].onset < minOnset) lo = mid + 1;
              else hi = mid;
            }
            startIdx = lo;
          }

          for (let i = startIdx; i < notes.length; i++) {
            const n = notes[i];
            const isDragged = drag && drag.noteId === n.id;
            const onset = isDragged ? drag.previewOnset : n.onset;
            const offset = isDragged ? drag.previewOffset : n.offset;
            const basePitch = isDragged ? drag.previewPitch : n.pitch;

            if (!isDragged && onset > now + lookahead) break;
            if (offset < now - 0.15) continue;

            const effPitch = Math.max(21, Math.min(108, basePitch + transpose));
            const geom = KEY_BY_PITCH[effPitch];
            if (!geom) continue;

            const isLH = n.hand === "L";
            const handEnabled = isLH ? st.lhEnabled : st.rhEnabled;
            const pad = geom.isBlack ? 0.65 : 1.25;
            const x = geom.x * width + pad;
            const w = Math.max(4, geom.w * width - pad * 2);
            const yBot = strikeY - (onset - now) * pxPerSec;
            const yTop = strikeY - (offset - now) * pxPerSec;
            const drawTop = Math.max(-6, yTop);
            const drawBot = Math.min(strikeY, yBot);
            const h = Math.max(6, drawBot - drawTop);
            if (drawBot < 0 || drawTop > strikeY) continue;

            const isDeactivated = Boolean(n.deactivated);
            const isActive = !isDeactivated && onset <= now && offset >= now;
            const isSelected = selectedSet.has(n.id) || n.id === st.selectedNoteId;
            const isWaitTarget = !isDeactivated && expectedWait.has(effPitch) && Math.abs(onset - now) < 0.08;
            const isHit = !isDeactivated && pianoEngine.isPitchRecentlyHit(effPitch) && isActive;
            const vel01 = Math.max(0.15, Math.min(1.0, n.velocity / 127));
            const velAlpha = 0.76 + 0.24 * vel01;

            // Dynamic hand palette (supports colorblind-safe presets + Post-Run DTW Review status colors)
            const reviewStatus = isDeactivated ? undefined : reviewById?.get(n.id);
            let tint: number;
            let glowTint: number;
            let alpha = velAlpha;
            if (isDeactivated) {
              tint = 0x5c5a55;
              glowTint = 0x5c5a55;
              alpha = isSelected ? 0.45 : 0.18;
            } else if (reviewStatus) {
              if (reviewStatus === "on_time") {
                tint = 0x48b884;
                glowTint = 0x5ce8a4;
                alpha = reviewMode === "take" ? 0.85 : 0.96;
              } else if (reviewStatus === "early") {
                tint = 0x58b9e6;
                glowTint = 0x7cd3fa;
                alpha = 0.94;
              } else if (reviewStatus === "late") {
                tint = 0xe6a94e;
                glowTint = 0xf7c26f;
                alpha = 0.94;
              } else {
                // missed
                tint = 0xdf646b;
                glowTint = 0xf2858b;
                alpha = reviewMode === "take" ? 0.25 : 0.62;
              }
            } else if (!handEnabled) {
              tint = 0x5c5a55;
              glowTint = 0x5c5a55;
              alpha = 0.2;
            } else if (isHit || isWaitTarget) {
              tint = isActive ? 0x7ef2b8 : 0x4ad493;
              glowTint = 0x5ce8a4;
              alpha = 1;
            } else if (isLH) {
              tint = isActive ? pal.lhBrightHex : pal.lhHex;
              glowTint = pal.lhBrightHex;
              if (isActive) alpha = 1;
            } else {
              tint = isActive ? pal.rhBrightHex : pal.rhHex;
              glowTint = pal.rhBrightHex;
              if (isActive) alpha = 1;
            }
            if (reviewOv && !reviewStatus && reviewMode === "take") {
              alpha *= 0.24;
            }

            // Soft ambient halo behind falling notes in Cinema mode
            if (!isDeactivated && handEnabled && fxScale >= 0.9 && (isActive || yBot > strikeY - 120)) {
              const proximity = isActive ? 1.0 : Math.max(0, 1 - (strikeY - yBot) / 120);
              const halo = getGlowSprite(glowIdx++);
              halo.visible = true;
              halo.x = x + w / 2;
              halo.y = drawTop + h / 2;
              halo.width = w * 2.5 + 16;
              halo.height = h + 28;
              halo.tint = glowTint;
              halo.alpha = (isActive ? 0.34 : 0.14 * proximity) * (0.65 + 0.35 * vel01);
            }

            const body = getBodySprite(bodyIdx++);
            body.visible = true;
            body.x = x;
            body.y = drawTop;
            body.width = w;
            body.height = h;
            body.tint = tint;
            body.alpha = alpha;

            if (isActive && handEnabled) {
              activeNow.add(n.id);
              const cx = x + w / 2;

              if (fxScale > 0) {
                // 1. Tall upward light plume rising off the struck key
                const plume = getPlumeSprite(plumeIdx++);
                plume.visible = true;
                plume.x = cx;
                plume.y = strikeY + 2;
                plume.width = Math.max(w * 2.8, 34);
                plume.height = (90 + vel01 * 95) * (0.65 + 0.35 * fxScale);
                plume.tint = glowTint;
                plume.alpha = (0.28 + vel01 * 0.24) * fxScale;

                // 2. Wide colored bloom right at the keybed strike line
                const contactHalo = getFlareSprite(flareIdx++);
                contactHalo.visible = true;
                contactHalo.x = cx;
                contactHalo.y = strikeY - 1;
                contactHalo.width = (w * 3.8 + 26) * (0.75 + 0.25 * vel01);
                contactHalo.height = (36 + vel01 * 28) * (0.75 + 0.25 * fxScale);
                contactHalo.tint = glowTint;
                contactHalo.alpha = (0.48 + vel01 * 0.34) * fxScale;

                // 3. Incandescent white-hot contact core right on the key edge
                const hotCore = getFlareSprite(flareIdx++);
                hotCore.visible = true;
                hotCore.x = cx;
                hotCore.y = strikeY - 1;
                hotCore.width = w * 1.65 + 10;
                hotCore.height = 14 + vel01 * 10;
                hotCore.tint = 0xfffaf0;
                hotCore.alpha = (0.55 + vel01 * 0.35) * fxScale;

                // 4. Onset impact shockwave + luminous ember burst
                if (st.isPlaying && !activePrevFrame.has(n.id)) {
                  const burstCount = Math.round((5 + vel01 * 10) * fxScale);
                  spawnSparks(cx, strikeY - 1, glowTint, burstCount, vel01, fxScale, Math.max(10, w * 0.9));
                  if (fxScale >= 0.9) {
                    spawnImpactRing(cx, strikeY - 1, glowTint, vel01, fxScale);
                  }
                } else if (st.isPlaying && emitSustainPulse && fxScale >= 0.9 && Math.random() < 0.65) {
                  // Living gentle rising embers while long chords are held
                  spawnSparks(cx, strikeY - 2, glowTint, 1, vel01 * 0.7, fxScale * 0.85, Math.max(8, w * 0.7));
                }
              }
            }

            if (reviewStatus === "missed") {
              hudLayer
                .roundRect(x, drawTop, w, h, 4)
                .stroke({ color: 0xf2858b, width: 1.25, alpha: 0.9 });
              hudDirty = true;
            }

            if (isSelected) {
              hudLayer
                .roundRect(x - 1.5, drawTop - 1.5, w + 3, h + 3, 5)
                .stroke({ color: 0xeceae4, width: 1.5, alpha: 0.95 });
              hudDirty = true;
            }

            if ((st.showPitchLabels || showBadges) && h >= 19 && w >= 13) {
              const lbl = getLabelSprite(labelIdx++);
              lbl.visible = true;
              const handTag = showBadges ? (isLH ? "L " : "R ") : "";
              let labelStr: string;
              if (st.showPitchLabels) {
                const name = midiToName(effPitch);
                labelStr = n.finger && w >= 30 ? `${handTag}${name}·${n.finger}` : `${handTag}${name}`;
              } else {
                labelStr = isLH ? "L" : "R";
              }
              const tex = getLabelTex(labelStr);
              if (lbl.texture !== tex) lbl.texture = tex;
              lbl.x = x + w / 2;
              lbl.y = drawBot - 2;
              lbl.alpha = handEnabled ? 0.9 : 0.32;
            }

            let slot = rectsPool[rectCount];
            if (!slot) {
              slot = { id: n.id, x, y: drawTop, w, h, onset, offset, pitch: n.pitch, hand: n.hand };
              rectsPool.push(slot);
            } else {
              slot.id = n.id;
              slot.x = x;
              slot.y = drawTop;
              slot.w = w;
              slot.h = h;
              slot.onset = onset;
              slot.offset = offset;
              slot.pitch = n.pitch;
              slot.hand = n.hand;
            }
            rectCount++;
          }

          // Post-Run DTW Review Overlay: draw Extra (unmatched played) notes in violet
          if (reviewOv && reviewMode !== "score" && reviewOv.result.extra_notes?.length) {
            for (const ex of reviewOv.result.extra_notes) {
              if (ex.aligned_onset > now + lookahead || ex.aligned_offset < now - 0.15) continue;
              const geom = KEY_BY_PITCH[Math.max(21, Math.min(108, ex.pitch))];
              if (!geom) continue;
              const pad = geom.isBlack ? 0.65 : 1.25;
              const x = geom.x * width + pad;
              const w = Math.max(4, geom.w * width - pad * 2);
              const yBot = strikeY - (ex.aligned_onset - now) * pxPerSec;
              const yTop = strikeY - (ex.aligned_offset - now) * pxPerSec;
              const drawTop = Math.max(-6, yTop);
              const drawBot = Math.min(strikeY, yBot);
              const h = Math.max(6, drawBot - drawTop);
              if (drawBot < 0 || drawTop > strikeY) continue;
              const body = getBodySprite(bodyIdx++);
              body.visible = true;
              body.x = x;
              body.y = drawTop;
              body.width = w;
              body.height = h;
              body.tint = 0xb87cf2;
              body.alpha = 0.85;
              hudLayer
                .roundRect(x, drawTop, w, h, 4)
                .stroke({ color: 0xd8b4fe, width: 1.2, alpha: 0.9 });
              hudDirty = true;
            }
          }

          // Illuminated CC64 sustain horizon ribbon along bottom 5px (pooled sprites)
          let curCc64 = 0;
          const peds = song.pedals;
          if (peds.length > 0) {
            let lo = 0;
            let hi = peds.length - 1;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              if (peds[mid].time <= now) {
                curCc64 = peds[mid].cc64;
                lo = mid + 1;
              } else {
                hi = mid - 1;
              }
            }
          }
          if (curCc64 > 0.12) {
            sustainBarSprite.visible = true;
            sustainBarSprite.x = 0;
            sustainBarSprite.y = strikeY + 1;
            sustainBarSprite.width = width * curCc64;
            sustainBarSprite.height = 4;
            sustainBarSprite.alpha = 0.2 + 0.45 * curCc64;
            if (fxScale > 0) {
              sustainGlowSprite.visible = true;
              sustainGlowSprite.x = 0;
              sustainGlowSprite.y = strikeY - 2;
              sustainGlowSprite.width = width;
              sustainGlowSprite.height = 3;
              sustainGlowSprite.alpha = 0.08 * curCc64 * fxScale;
            }
          }
        }

        // Live USB MIDI / on-screen key plumes & sparks (works even when paused or free-playing!)
        if (fxScale > 0 && liveNow.size > 0) {
          liveNow.forEach((pitch) => {
            const geom = KEY_BY_PITCH[pitch];
            if (!geom) return;
            const cx = (geom.x + geom.w / 2) * width;
            const kw = Math.max(8, geom.w * width);
            const liveColor = 0x5ce8a4;

            const plume = getPlumeSprite(plumeIdx++);
            plume.visible = true;
            plume.x = cx;
            plume.y = strikeY + 2;
            plume.width = Math.max(kw * 2.8, 36);
            plume.height = 135 * (0.65 + 0.35 * fxScale);
            plume.tint = liveColor;
            plume.alpha = 0.42 * fxScale;

            const flare = getFlareSprite(flareIdx++);
            flare.visible = true;
            flare.x = cx;
            flare.y = strikeY - 1;
            flare.width = kw * 3.8 + 24;
            flare.height = 46 * fxScale;
            flare.tint = liveColor;
            flare.alpha = 0.65 * fxScale;

            if (!livePrevFrame.has(pitch)) {
              spawnSparks(cx, strikeY - 1, liveColor, Math.round(10 * fxScale), 0.85, fxScale, kw);
              if (fxScale >= 0.9) spawnImpactRing(cx, strikeY - 1, liveColor, 0.85, fxScale);
            }
          });
        }

        // Animate rising embers / bokeh motes (smooth aerodynamic drag + gentle air sway, pooled sprites)
        for (let i = sparks.length - 1; i >= 0; i--) {
          const sp = sparks[i];
          sp.life += dtSec;
          if (sp.life >= sp.maxLife) {
            sp.sprite.visible = false;
            freeSparkSprites.push(sp.sprite);
            sparks.splice(i, 1);
            continue;
          }
          const p = sp.life / sp.maxLife;
          sp.vx *= Math.pow(0.28, dtSec);
          sp.vy *= Math.pow(0.42, dtSec);
          sp.vy -= 14 * dtSec; // gentle warm thermal lift
          const sway = Math.sin(sp.swayPhase + sp.life * 6.5) * sp.swayAmp;
          sp.sprite.x += (sp.vx + sway) * dtSec;
          sp.sprite.y += sp.vy * dtSec;
          const easeOut = Math.pow(1 - p, 1.45);
          sp.sprite.alpha = easeOut * sp.maxAlpha;
          const sc = sp.baseScale * (0.45 + 0.75 * (1 - p * 0.55));
          sp.sprite.scale.set(sc, sc * (1 + Math.min(0.65, Math.abs(sp.vy) / 220)));
        }

        // Animate expanding impact shockwave rings (pooled sprites)
        for (let i = rings.length - 1; i >= 0; i--) {
          const rg = rings[i];
          rg.life += dtSec;
          if (rg.life >= rg.maxLife) {
            rg.sprite.visible = false;
            freeRingSprites.push(rg.sprite);
            rings.splice(i, 1);
            continue;
          }
          const p = rg.life / rg.maxLife;
          const eased = 1 - Math.pow(1 - p, 2.4);
          const sz = 10 + rg.baseSize * eased;
          rg.sprite.width = sz;
          rg.sprite.height = sz * 0.58;
          rg.sprite.alpha = Math.pow(1 - p, 1.8) * rg.maxAlpha;
        }

        for (let i = gridIdx; i < gridPool.length; i++) gridPool[i].visible = false;
        for (let i = bodyIdx; i < bodyPool.length; i++) bodyPool[i].visible = false;
        for (let i = plumeIdx; i < plumePool.length; i++) plumePool[i].visible = false;
        for (let i = glowIdx; i < glowPool.length; i++) glowPool[i].visible = false;
        for (let i = flareIdx; i < flarePool.length; i++) flarePool[i].visible = false;
        for (let i = labelIdx; i < labelPool.length; i++) labelPool[i].visible = false;

        // Zero-allocation Set swap for prev-frame tracking
        const tmpAct = activePrevFrame;
        activePrevFrame = activeNow;
        activeNow = tmpAct;
        livePrevFrame.clear();
        liveNow.forEach((p) => livePrevFrame.add(p));
        rectsPool.length = rectCount;
        visibleRectsRef.current = rectsPool;

        // Luminous glass keybed horizon line (pooled sprite)
        strikeLineSprite.x = 0;
        strikeLineSprite.y = strikeY;
        strikeLineSprite.width = width;
        strikeLineSprite.height = 1.25;
        strikeLineSprite.alpha = fxScale > 0 ? 0.18 : 0.1;
      });
    };

    void initPixi();
    return () => {
      destroyed = true;
      if (resizeRafId) window.cancelAnimationFrame(resizeRafId);
      ro?.disconnect();
      customTextures.forEach((t) => t.destroy(true));
      if (app) {
        app.destroy(true);
        app = null;
      }
    };
  }, []);

  const hitTest = (clientX: number, clientY: number): VisibleRect | null => {
    const el = hostRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const items = visibleRectsRef.current;
    for (let i = items.length - 1; i >= 0; i--) {
      const r = items[i];
      if (x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2) {
        return r;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setCtxMenu(null);
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) {
      selectNote(null);
      return;
    }
    selectNote(hit.id, e.shiftKey);

    if (!e.shiftKey && !useStudioStore.getState().isPlaying && hostRef.current) {
      const rect = hostRef.current.getBoundingClientRect();
      const localY = e.clientY - rect.top;
      const nearTopEdge = Math.abs(localY - hit.y) <= 7;
      dragRef.current = {
        noteId: hit.id,
        mode: nearTopEdge ? "resize" : "move",
        startX: e.clientX,
        startY: e.clientY,
        origOnset: hit.onset,
        origOffset: hit.offset,
        origPitch: hit.pitch,
        previewOnset: hit.onset,
        previewOffset: hit.offset,
        previewPitch: hit.pitch,
        moved: false,
      };
      (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (useStudioStore.getState().isPlaying || !currentSong || !hostRef.current) return;
    if (hitTest(e.clientX, e.clientY)) return; // only add on empty space
    const rect = hostRef.current.getBoundingClientRect();
    const xNorm = (e.clientX - rect.left) / Math.max(1, rect.width);
    const localY = e.clientY - rect.top;
    const strikeY = rect.height - 6;
    const pxPerSec = (rect.height - 10) / useStudioStore.getState().rollLookaheadSec;
    const onset = masterClock.getTime() + (strikeY - localY) / pxPerSec;

    // Prefer black key hit first if inside its horizontal lane, else white key
    const matchBlack = PIANO_GEOMETRY.find((k) => k.isBlack && xNorm >= k.x && xNorm <= k.x + k.w);
    const matchWhite = PIANO_GEOMETRY.find((k) => !k.isBlack && xNorm >= k.x && xNorm <= k.x + k.w);
    const key = matchBlack ?? matchWhite;
    if (!key) return;
    const rawPitch = key.pitch - useStudioStore.getState().transpose;
    void addNoteAt(rawPitch, Math.max(0, onset));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = hostRef.current;
    if (!d || !el) return;
    const rect = el.getBoundingClientRect();
    const h = Math.max(80, rect.height);
    const pxPerSec = (h - 10) / useStudioStore.getState().rollLookaheadSec;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dy) > 3 || (d.mode === "move" && Math.abs(dx) > 6)) d.moved = true;
    const dSec = -dy / pxPerSec;

    if (d.mode === "move") {
      const dur = d.origOffset - d.origOnset;
      const newOnset = Math.max(0, d.origOnset + dSec);
      d.previewOnset = newOnset;
      d.previewOffset = newOnset + dur;

      if (Math.abs(dx) > 6 && rect.width > 0) {
        const xNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const matchBlack = PIANO_GEOMETRY.find((k) => k.isBlack && xNorm >= k.x && xNorm <= k.x + k.w);
        const matchWhite = PIANO_GEOMETRY.find((k) => !k.isBlack && xNorm >= k.x && xNorm <= k.x + k.w);
        const key = matchBlack ?? matchWhite;
        if (key) {
          const nextRawPitch = Math.max(21, Math.min(108, key.pitch - useStudioStore.getState().transpose));
          if (nextRawPitch !== d.previewPitch) {
            d.previewPitch = nextRawPitch;
            void pianoEngine.ensurePianoLoaded();
            pianoEngine.playLiveNote(key.pitch, 84, 0.18);
          }
        }
      }
    } else {
      d.previewOffset = Math.max(d.origOnset + 0.05, d.origOffset + dSec);
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d && d.moved) {
      const pitchArg = d.previewPitch !== d.origPitch ? d.previewPitch : undefined;
      void updateNoteTiming(d.noteId, d.previewOnset, d.previewOffset, pitchArg);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) {
      setCtxMenu(null);
      return;
    }
    if (!selectedNoteIds.includes(hit.id)) selectNote(hit.id);
    setCtxMenu({
      x: Math.min(window.innerWidth - 210, e.clientX),
      y: Math.min(window.innerHeight - 190, e.clientY),
      noteId: hit.id,
      pitch: hit.pitch,
      hand: hit.hand,
      onset: hit.onset,
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) > 0) {
      const delta = e.deltaY > 0 ? 0.3 : -0.3;
      setRollLookaheadSec(rollLookaheadSec + delta);
    }
  };

  const selectedNote = currentSong?.notes.find((n) => n.id === selectedNoteId) ?? null;
  const multiCount = selectedNoteIds.length;

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onWheel={handleWheel}
      className="no-print relative w-full h-full min-h-0 overflow-hidden select-none bg-[#111114]"
    >
      <div ref={hostRef} className="w-full h-full cursor-crosshair" />

      {!currentSong && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[14px] text-[var(--color-text-muted)]">
          Drop a piano MP3, WAV, FLAC, or MIDI file anywhere to begin
        </div>
      )}

      {/* Selected Note(s) Floating Bar (single or Shift+click multi-selection) */}
      {(selectedNote || multiCount > 1) && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="surface-popover absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2.5 px-3 py-1.5 rounded-md text-[13.5px] z-20"
        >
          {multiCount > 1 ? (
            <div className="flex items-center gap-1.5">
              <span className="mono-num font-medium text-[var(--color-text-primary)]">{multiCount} notes</span>
              <div className="surface-recessed flex items-center h-[24px] px-1 rounded gap-0.5" title="Nudge selected notes pitch [Up / Down, Shift for octave]">
                <button
                  type="button"
                  onClick={() => void nudgeSelectedNotesPitch(-1)}
                  className="px-1 text-[13px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                  title="Down 1 semitone [Down]"
                >
                  −
                </button>
                <span className="text-[11px] text-[var(--color-text-muted)] px-0.5">Pitch</span>
                <button
                  type="button"
                  onClick={() => void nudgeSelectedNotesPitch(1)}
                  className="px-1 text-[13px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                  title="Up 1 semitone [Up]"
                >
                  +
                </button>
              </div>
            </div>
          ) : (
            selectedNote && (
              <>
                <div className="surface-recessed flex items-center h-[24px] px-1 rounded gap-0.5" title="Change note pitch (or drag horizontally / press Up & Down arrows)">
                  <button
                    type="button"
                    onClick={() => void nudgeSelectedNotesPitch(-1)}
                    className="px-1 text-[13px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                    title="Lower 1 semitone [Down]"
                  >
                    −
                  </button>
                  <span className="mono-num font-semibold text-[var(--color-text-primary)] min-w-[30px] text-center">
                    {midiToName(selectedNote.pitch)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void nudgeSelectedNotesPitch(1)}
                    className="px-1 text-[13px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                    title="Raise 1 semitone [Up]"
                  >
                    +
                  </button>
                </div>
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: selectedNote.hand === "L" ? "var(--color-lh)" : "var(--color-rh)" }}
                />
                <span className="mono-num text-[12.5px] text-[var(--color-text-muted)]">
                  {selectedNote.onset.toFixed(2)}s · v{selectedNote.velocity}
                </span>
                <div className="h-4 w-px bg-[var(--color-border-hairline)]" />
                <div className="flex items-center gap-0.5" title="Assign piano finger (1-5)">
                  {[1, 2, 3, 4, 5].map((f) => (
                    <button
                      key={f}
                      onClick={() => void setSelectedNoteFinger(f)}
                      className={`w-6 h-6 rounded mono-num text-[12.5px] cursor-pointer transition-colors ${
                        selectedNote.finger === f
                          ? "bg-[#eceae4] text-[#141416] font-semibold"
                          : "hover:bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)]"
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </>
            )
          )}

          <div className="h-4 w-px bg-[var(--color-border-hairline)]" />

          <button
            onClick={() => void flipSelectedNoteHand()}
            className="flex items-center gap-1.5 px-2.5 py-0.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
            title="Flip hand [H]"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Flip
          </button>
          <button
            onClick={() => void toggleSelectedNotesDeactivated()}
            className="flex items-center gap-1.5 px-2.5 py-0.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
            title={selectedNote?.deactivated ? "Reactivate note (show in score & playback)" : "Deactivate note (hide from score & print without deleting)"}
          >
            {selectedNote?.deactivated ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            {selectedNote?.deactivated ? "Show" : "Hide"}
          </button>
          {multiCount >= 2 && (
            <button
              onClick={() => void joinSelectedNotes()}
              className="flex items-center gap-1.5 px-2.5 py-0.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
              title="Join consecutive same-pitch notes [J]"
            >
              <Merge className="w-3.5 h-3.5" />
              Join
            </button>
          )}
          <button
            onClick={() => void deleteSelectedNote()}
            className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-rose-500/15 text-[var(--color-midi-miss)] cursor-pointer"
            title="Delete [Del]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => selectNote(null)}
            className="p-0.5 text-[var(--color-text-muted)] hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Right-Click Context Menu */}
      {ctxMenu && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="surface-popover fixed z-50 w-[230px] rounded-md py-1 text-[13.5px]"
        >
          <div className="px-3 py-1.5 border-b border-[var(--color-border-hairline)] flex items-center justify-between text-[12.5px] text-[var(--color-text-muted)]">
            <span className="mono-num text-[var(--color-text-primary)] font-semibold">{midiToName(ctxMenu.pitch)}</span>
            <span>{ctxMenu.hand === "L" ? "Left Hand" : "Right Hand"}</span>
          </div>
          <button
            onClick={() => {
              setCtxMenu(null);
              void flipSelectedNoteHand();
            }}
            className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <ArrowLeftRight className="w-4 h-4 text-[var(--color-text-secondary)]" />
              Flip Hand
            </span>
            <span className="mono-num text-[12px] text-[var(--color-text-muted)]">H</span>
          </button>
          <button
            onClick={() => {
              setCtxMenu(null);
              void toggleSelectedNotesDeactivated();
            }}
            className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              {selectedNote?.deactivated ? (
                <Eye className="w-4 h-4 text-[var(--color-text-secondary)]" />
              ) : (
                <EyeOff className="w-4 h-4 text-[var(--color-text-secondary)]" />
              )}
              {selectedNote?.deactivated ? "Reactivate in Score" : "Deactivate (Hide in Score)"}
            </span>
          </button>
          {selectedNoteIds.length >= 2 && (
            <button
              onClick={() => {
                setCtxMenu(null);
                void joinSelectedNotes();
              }}
              className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Merge className="w-4 h-4 text-[var(--color-text-secondary)]" />
                Join Selected Notes
              </span>
              <span className="mono-num text-[12px] text-[var(--color-text-muted)]">J</span>
            </button>
          )}
          <button
            onClick={() => {
              setCtxMenu(null);
              const m = currentSong?.measures.find((x) => ctxMenu.onset >= x.start_sec && ctxMenu.onset < x.end_sec);
              if (m) setLoop(true, m.start_sec, m.end_sec);
            }}
            className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Repeat className="w-4 h-4 text-[var(--color-text-secondary)]" />
              Loop This Bar
            </span>
          </button>
          <div className="px-3 py-2 flex items-center justify-between border-t border-[var(--color-border-hairline)]">
            <span className="text-[12.5px] text-[var(--color-text-muted)]">Pitch</span>
            <div className="flex gap-1">
              {[
                { d: -12, lbl: "-8va" },
                { d: -1, lbl: "-1" },
                { d: 1, lbl: "+1" },
                { d: 12, lbl: "+8va" },
              ].map((p) => (
                <button
                  key={p.lbl}
                  onClick={() => {
                    setCtxMenu(null);
                    void nudgeSelectedNotesPitch(p.d);
                  }}
                  className="px-1.5 h-6 rounded mono-num text-[11.5px] bg-[var(--color-bg-canvas)] hover:bg-[#eceae4] hover:text-[#141416] text-[var(--color-text-secondary)] cursor-pointer"
                >
                  {p.lbl}
                </button>
              ))}
            </div>
          </div>
          <div className="px-3 py-2 flex items-center justify-between border-t border-[var(--color-border-hairline)]">
            <span className="text-[12.5px] text-[var(--color-text-muted)]">Finger</span>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((f) => (
                <button
                  key={f}
                  onClick={() => {
                    setCtxMenu(null);
                    void setSelectedNoteFinger(f);
                  }}
                  className="w-6 h-6 rounded mono-num text-[12.5px] bg-[var(--color-bg-canvas)] hover:bg-[#eceae4] hover:text-[#141416] text-[var(--color-text-secondary)] cursor-pointer"
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={() => {
              setCtxMenu(null);
              void deleteSelectedNote();
            }}
            className="w-full flex items-center justify-between px-3 py-2 border-t border-[var(--color-border-hairline)] hover:bg-rose-500/12 text-[var(--color-midi-miss)] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Trash2 className="w-4 h-4" />
              Delete
            </span>
            <span className="mono-num text-[12px]">Del</span>
          </button>
        </div>
      )}
    </div>
  );
};
