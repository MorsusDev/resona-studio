/**
 * Resona Studio Video & Audio Exporter:
 * 1. Offline Studio Piano Audio Render (.wav):
 *    Uses SpessaSynth WorkletSynthesizer + OfflineAudioContext + local MuseScore_General.sf3
 *    (respects active Piano Tone, Transpose, and RH/LH mix balance) -> 16-bit stereo WAV.
 * 2. 1080p60 Falling-Notes Video Export (.mp4):
 *    WebCodecs VideoEncoder (H.264) + AudioEncoder (AAC) + mp4-muxer rendering Resona Studio's
 *    warm matte obsidian falling notes + sculptural 88-key keyboard faster than real-time!
 */

import { getHandPalette, type HandPalette } from "../midi/midiSettings";
import { BasicMIDI } from "spessasynth_core";
import { audioBufferToWav, WorkletSynthesizer } from "spessasynth_lib";
import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { api, type SongDetail } from "../api/client";
import { isTauriDesktop, saveExportBytesNative } from "../desktop/tauriBridge";
import { KEY_BY_PITCH, PIANO_GEOMETRY } from "../components/pianoGeometry";
import { midiToName } from "../midi/theory";
import {
  createConcertHallIR,
  isAcousticPianoTone,
  pianoEngine,
  pianoToneToProgram,
  type PianoToneId,
} from "./pianoEngine";

export type ExportAspectRatio = "16:9" | "9:16";
export type ParticleFxStyle = "embers" | "comets" | "ripples" | "glow";

export interface StudioExportOptions {
  tone: PianoToneId;
  transpose: number;
  rhGain: number;
  lhGain: number;
  resolution?: "1080p" | "720p";
  aspectRatio?: ExportAspectRatio;
  particleStyle?: ParticleFxStyle;
  fps?: 30 | 60;
  lookaheadSec?: number;
  includeLabels?: boolean;
  includeAudio?: boolean;
  /** Hand colours and background; defaults to the classic look */
  palette?: HandPalette;
  stageColor?: string;
}

export interface ExportProgress {
  stage: string;
  percent: number;
}

function safeFileSlug(title: string): string {
  return (title || "resona_piano").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "resona_piano";
}

async function triggerBlobDownload(
  blob: Blob,
  filename: string,
  filterName: string,
  ext: string
): Promise<boolean> {
  if (isTauriDesktop()) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await saveExportBytesNative(bytes, filename, filterName, ext);
    if (res) return res.saved;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}

/**
 * Renders the song offline through SpessaSynth + MuseScore_General.sf3 (or custom SF2/SF3)
 * into a crisp 44.1 kHz stereo AudioBuffer at 10x-30x real-time.
 */
export async function renderSongAudioBuffer(
  song: SongDetail,
  opts: StudioExportOptions,
  onProgress?: (p: ExportProgress) => void
): Promise<AudioBuffer> {
  onProgress?.({ stage: "Loading studio soundfont...", percent: 8 });
  const sfBuf = await pianoEngine.getCachedSoundFontBuffer(opts.tone);
  if (!sfBuf || sfBuf.byteLength < 100_000) {
    throw new Error("Local SoundFont (.sf3) is not available for offline rendering.");
  }

  onProgress?.({ stage: "Preparing expressive MIDI...", percent: 18 });
  const program = opts.tone === "custom" || isAcousticPianoTone(opts.tone) ? 0 : pianoToneToProgram(opts.tone);
  const midiRes = await fetch(
    api.midiExportUrl(song.id, {
      program,
      transpose: opts.transpose,
      rhGain: opts.rhGain,
      lhGain: opts.lhGain,
    })
  );
  if (!midiRes.ok) throw new Error("Failed to fetch MIDI data for export.");
  const midiArr = await midiRes.arrayBuffer();
  const midiSeq = BasicMIDI.fromArrayBuffer(midiArr);

  const sampleRate = 44100;
  const totalSec = Math.max(2, Math.ceil(song.duration_sec + 2.5));
  onProgress?.({ stage: "Rendering studio piano audio offline...", percent: 35 });

  const offlineCtx = new OfflineAudioContext(2, totalSec * sampleRate, sampleRate);
  await offlineCtx.audioWorklet.addModule("/spessasynth_processor.min.js");
  const synth = new WorkletSynthesizer(offlineCtx);
  await synth.startOfflineRender({
    midiSequence: midiSeq,
    loopCount: 0,
    soundBankList: [{ bankOffset: 0, soundBankBuffer: sfBuf.slice(0) }],
  });

  const filter = offlineCtx.createBiquadFilter();
  if (opts.tone === "soft_felt") {
    filter.type = "lowpass";
    filter.frequency.value = 1650;
    filter.Q.value = 0.55;
  } else if (opts.tone === "bright_studio") {
    filter.type = "highshelf";
    filter.frequency.value = 2600;
    filter.gain.value = 3.0;
  } else if (opts.tone === "concert_grand") {
    filter.type = "lowshelf";
    filter.frequency.value = 190;
    filter.gain.value = 1.6;
  } else {
    filter.type = "allpass";
    filter.frequency.value = 1000;
  }

  const dryGain = offlineCtx.createGain();
  const wetGain = offlineCtx.createGain();
  const reverb = offlineCtx.createConvolver();
  reverb.buffer = createConcertHallIR(offlineCtx, 1.55);
  dryGain.gain.value = 1.0;
  wetGain.gain.value = opts.tone === "concert_grand" ? 0.24 : opts.tone === "soft_felt" ? 0.18 : 0.16;

  const makeup = offlineCtx.createGain();
  makeup.gain.value = isAcousticPianoTone(opts.tone) ? 2.4 : 3.2;
  const limiter = offlineCtx.createDynamicsCompressor();
  limiter.threshold.value = -2.5;
  limiter.knee.value = 8;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;

  synth.connect(filter);
  filter.connect(dryGain);
  filter.connect(reverb);
  reverb.connect(wetGain);
  dryGain.connect(makeup);
  wetGain.connect(makeup);
  makeup.connect(limiter);
  limiter.connect(offlineCtx.destination);

  const rendered = await offlineCtx.startRendering();
  onProgress?.({ stage: "Piano audio rendered", percent: 92 });
  return rendered;
}

export async function exportSongWav(
  song: SongDetail,
  opts: StudioExportOptions,
  onProgress?: (p: ExportProgress) => void
): Promise<void> {
  const audioBuffer = await renderSongAudioBuffer(song, opts, onProgress);
  onProgress?.({ stage: "Encoding 16-bit stereo WAV...", percent: 96 });
  const wavBlob = audioBufferToWav(audioBuffer);
  const saved = await triggerBlobDownload(wavBlob, `${safeFileSlug(song.title)}_piano.wav`, "WAV Audio", "wav");
  onProgress?.({ stage: saved ? "Saved WAV!" : "Cancelled", percent: 100 });
}

interface ExportSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  life: number;
  maxLife: number;
  kind: "spark" | "ring" | "comet";
}

function drawFallingNotesFrame(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  song: SongDetail,
  now: number,
  opts: StudioExportOptions,
  sparks: ExportSpark[],
  activePrev: Set<string>,
  dt: number
): void {
  const isPortrait = opts.aspectRatio === "9:16";
  const kbH = Math.round(H * (isPortrait ? 0.105 : 0.145));
  const rollH = H - kbH;
  const strikeY = rollH - 6;
  const lookahead = opts.lookaheadSec ?? (isPortrait ? 3.8 : 3.2);
  const pxPerSec = (rollH - 12) / lookahead;
  const pStyle = opts.particleStyle ?? "embers";

  // 1. Matte obsidian backdrop
  const pal = opts.palette ?? getHandPalette("classic");
  ctx.fillStyle = opts.stageColor ?? "#111114";
  ctx.fillRect(0, 0, W, H);

  // Key lane columns & C-octave hairlines
  for (const k of PIANO_GEOMETRY) {
    const kx = k.x * W;
    const kw = k.w * W;
    if (k.isBlack) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
      ctx.fillRect(kx, 0, kw, strikeY);
    } else if (k.pitch % 12 === 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
      ctx.fillRect(kx, 0, 1, strikeY);
    }
  }

  // Beat / bar grid lines
  const bpm = song.bpm || 120;
  const beatSec = 60 / bpm;
  const beatsPerBar = parseInt(song.time_signature.split("/")[0] || "4", 10) || 4;
  const firstBeat = Math.max(0, Math.floor(now / beatSec));
  const lastBeat = Math.ceil((now + lookahead) / beatSec);
  for (let b = firstBeat; b <= lastBeat; b++) {
    const y = strikeY - (b * beatSec - now) * pxPerSec;
    if (y < 0 || y > strikeY) continue;
    ctx.fillStyle = b % beatsPerBar === 0 ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.025)";
    ctx.fillRect(0, y, W, 1);
  }

  // 2. Falling notes + active hands map
  const activeHands = new Map<number, "L" | "R">();
  const activeNow = new Set<string>();
  const notes = song.notes;

  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (n.deactivated) continue;
    if (n.onset > now + lookahead) break;
    if (n.offset < now - 0.15) continue;

    const isLH = n.hand === "L";
    const gain = isLH ? opts.lhGain : opts.rhGain;
    if (gain <= 0.01) continue;

    const effPitch = Math.max(21, Math.min(108, n.pitch + opts.transpose));
    const geom = KEY_BY_PITCH[effPitch];
    if (!geom) continue;

    const pad = geom.isBlack ? 1.2 : 2.0;
    const x = geom.x * W + pad;
    const w = Math.max(4, geom.w * W - pad * 2);
    const yBot = strikeY - (n.onset - now) * pxPerSec;
    const yTop = strikeY - (n.offset - now) * pxPerSec;
    const drawTop = Math.max(-6, yTop);
    const drawBot = Math.min(strikeY, yBot);
    const h = Math.max(5, drawBot - drawTop);
    if (drawBot < 0 || drawTop > strikeY) continue;

    const isActive = n.onset <= now && n.offset >= now;
    if (isActive) {
      activeHands.set(effPitch, n.hand);
      activeNow.add(n.id);
      if (!activePrev.has(n.id) && pStyle !== "glow") {
        const sc = isLH ? pal.lhBrightCss : pal.rhBrightCss;
        if (pStyle === "ripples") {
          sparks.push({
            x: x + w / 2,
            y: strikeY - 2,
            vx: 0,
            vy: 0,
            color: sc,
            life: 0,
            maxLife: 0.42,
            kind: "ring",
          });
        } else {
          const count = pStyle === "comets" ? 3 : 6;
          for (let k = 0; k < count && sparks.length < 180; k++) {
            sparks.push({
              x: x + w / 2 + (Math.random() - 0.5) * w * 0.6,
              y: strikeY - 2,
              vx: (Math.random() - 0.5) * (pStyle === "comets" ? 45 : 95),
              vy: -(pStyle === "comets" ? 130 + Math.random() * 140 : 45 + Math.random() * 95),
              color: sc,
              life: 0,
              maxLife: pStyle === "comets" ? 0.46 : 0.28 + Math.random() * 0.22,
              kind: pStyle === "comets" ? "comet" : "spark",
            });
          }
        }
      }
    }

    const baseColor = isLH
      ? isActive
        ? pal.lhBrightCss
        : geom.isBlack
        ? pal.lhDimCss
        : pal.lhCss
      : isActive
      ? pal.rhBrightCss
      : geom.isBlack
      ? pal.rhDimCss
      : pal.rhCss;

    if (isActive) {
      ctx.save();
      ctx.globalAlpha = 0.26;
      ctx.fillStyle = baseColor;
      ctx.fillRect(x - 4, Math.max(drawTop - 4, strikeY - 56), w + 8, Math.min(h + 10, 62));
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = isActive ? 1 : 0.72 + 0.28 * (n.velocity / 127);
    ctx.fillStyle = baseColor;
    ctx.beginPath();
    ctx.roundRect(x, drawTop, w, h, Math.min(5, w * 0.25));
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.24)";
    ctx.fillRect(x + 1, drawTop, Math.max(1, w - 2), 2);
    ctx.restore();

    if (opts.includeLabels && h >= 22 && w >= 16) {
      ctx.fillStyle = "rgba(18, 18, 20, 0.85)";
      ctx.font = `600 ${Math.round(Math.max(10, W / 165))}px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(midiToName(effPitch), x + w / 2, drawBot - 3);
    }
  }

  // Update & draw particles (Embers, Comets, or Ripple Rings)
  for (let i = sparks.length - 1; i >= 0; i--) {
    const sp = sparks[i];
    sp.life += dt;
    if (sp.life >= sp.maxLife) {
      sparks.splice(i, 1);
      continue;
    }
    const progress = sp.life / sp.maxLife;
    ctx.save();
    if (sp.kind === "ring") {
      const rad = 10 + progress * 44;
      ctx.globalAlpha = (1 - progress) * 0.72;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 2.5 * (1 - progress * 0.6);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
      ctx.stroke();
    } else if (sp.kind === "comet") {
      const prevX = sp.x;
      const prevY = sp.y;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      ctx.globalAlpha = (1 - progress) * 0.85;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY + 14);
      ctx.lineTo(sp.x, sp.y);
      ctx.stroke();
    } else {
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 180 * dt;
      ctx.globalAlpha = (1 - progress) * 0.78;
      ctx.fillStyle = sp.color;
      ctx.fillRect(sp.x, sp.y, 3.2, 3.2);
    }
    ctx.restore();
  }
  activePrev.clear();
  activeNow.forEach((id) => activePrev.add(id));

  // Strike line
  ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
  ctx.fillRect(0, strikeY, W, 1.5);

  // Subtle corner watermark
  ctx.save();
  ctx.fillStyle = "rgba(236, 234, 228, 0.42)";
  ctx.font = `500 ${Math.round(W * 0.0115)}px "Inter", sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(`${song.title}  ·  Resona Studio`, Math.round(W * 0.018), Math.round(H * 0.02));
  ctx.restore();

  // 3. Sculptural 88-key ivory keyboard at bottom
  const kbTop = rollH;
  for (const k of PIANO_GEOMETRY) {
    if (k.isBlack) continue;
    const x = k.x * W;
    const w = k.w * W;
    const hand = activeHands.get(k.pitch);
    const grad = ctx.createLinearGradient(0, kbTop, 0, H);
    if (hand === "R") {
      grad.addColorStop(0, pal.rhBrightCss);
      grad.addColorStop(1, pal.rhDimCss);
    } else if (hand === "L") {
      grad.addColorStop(0, pal.lhBrightCss);
      grad.addColorStop(1, pal.lhDimCss);
    } else {
      grad.addColorStop(0, "#f6f3ec");
      grad.addColorStop(1, "#e2ddd0");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x, kbTop, w - 1, kbH);
    ctx.strokeStyle = "rgba(180, 175, 162, 0.75)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, kbTop, w, kbH);
  }

  const blackH = Math.round(kbH * 0.58);
  for (const k of PIANO_GEOMETRY) {
    if (!k.isBlack) continue;
    const x = k.x * W;
    const w = k.w * W;
    const hand = activeHands.get(k.pitch);
    const grad = ctx.createLinearGradient(0, kbTop, 0, kbTop + blackH);
    if (hand === "R") {
      grad.addColorStop(0, pal.rhCss);
      grad.addColorStop(1, pal.rhDimCss);
    } else if (hand === "L") {
      grad.addColorStop(0, pal.lhCss);
      grad.addColorStop(1, pal.lhDimCss);
    } else {
      grad.addColorStop(0, "#29292e");
      grad.addColorStop(1, "#0f0f12");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x, kbTop, w, blackH);
    ctx.strokeStyle = "#000000";
    ctx.strokeRect(x, kbTop, w, blackH);
  }
}

export async function exportSongMp4(
  song: SongDetail,
  opts: StudioExportOptions,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<void> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw new Error("Your browser does not support WebCodecs VideoEncoder. Use Chrome, Edge, or Brave.");
  }

  const isPortrait = opts.aspectRatio === "9:16";
  const W = isPortrait
    ? opts.resolution === "720p"
      ? 720
      : 1080
    : opts.resolution === "720p"
    ? 1280
    : 1920;
  const H = isPortrait
    ? opts.resolution === "720p"
      ? 1280
      : 1920
    : opts.resolution === "720p"
    ? 720
    : 1080;
  const fps = opts.fps ?? 60;
  const totalSec = Math.max(2, song.duration_sec + 1.2);
  const totalFrames = Math.ceil(totalSec * fps);

  let audioBuffer: AudioBuffer | null = null;
  const wantAudio = opts.includeAudio !== false && typeof AudioEncoder !== "undefined" && typeof AudioData !== "undefined";
  if (wantAudio) {
    try {
      audioBuffer = await renderSongAudioBuffer(song, opts, (p) => {
        onProgress?.({ stage: p.stage, percent: Math.round(p.percent * 0.25) });
      });
    } catch {
      audioBuffer = null;
    }
  }
  if (signal?.aborted) throw new Error("Export cancelled");

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: W, height: H, frameRate: fps },
    audio: audioBuffer
      ? { codec: "aac", numberOfChannels: audioBuffer.numberOfChannels, sampleRate: audioBuffer.sampleRate }
      : undefined,
    fastStart: "in-memory",
  });

  // Encode AAC audio track first if rendered
  if (audioBuffer) {
    onProgress?.({ stage: "Encoding studio AAC audio track...", percent: 28 });
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => console.error("AudioEncoder error:", err),
    });
    audioEncoder.configure({
      codec: "mp4a.40.2",
      numberOfChannels: audioBuffer.numberOfChannels,
      sampleRate: audioBuffer.sampleRate,
      bitrate: 192_000,
    });

    const chunkFrames = 4096;
    const chCount = audioBuffer.numberOfChannels;
    const totalSamples = audioBuffer.length;
    for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
      if (signal?.aborted) {
        audioEncoder.close();
        throw new Error("Export cancelled");
      }
      const frames = Math.min(chunkFrames, totalSamples - offset);
      const planar = new Float32Array(frames * chCount);
      for (let ch = 0; ch < chCount; ch++) {
        planar.set(audioBuffer.getChannelData(ch).subarray(offset, offset + frames), ch * frames);
      }
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: audioBuffer.sampleRate,
        numberOfFrames: frames,
        numberOfChannels: chCount,
        timestamp: Math.round((offset / audioBuffer.sampleRate) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }

  onProgress?.({ stage: `Rendering ${W}×${H} @ ${fps}fps H.264...`, percent: 32 });
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => console.error("VideoEncoder error:", err),
  });
  videoEncoder.configure({
    codec: W >= 1920 ? "avc1.64002a" : "avc1.640020",
    width: W,
    height: H,
    bitrate: W >= 1920 ? 10_000_000 : 6_000_000,
    framerate: fps,
  });

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  const sparks: ExportSpark[] = [];
  const activePrev = new Set<string>();
  const dt = 1 / fps;

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    if (signal?.aborted) {
      videoEncoder.close();
      throw new Error("Export cancelled");
    }
    // Backpressure guard so hardware encoder queue never overflows RAM
    while (videoEncoder.encodeQueueSize > 24) {
      await new Promise((r) => window.setTimeout(r, 4));
    }

    const nowSec = frameIdx * dt;
    drawFallingNotesFrame(ctx, W, H, song, nowSec, opts, sparks, activePrev, dt);

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round(nowSec * 1_000_000),
      duration: Math.round(dt * 1_000_000),
    });
    videoEncoder.encode(frame, { keyFrame: frameIdx % (fps * 2) === 0 });
    frame.close();

    if (frameIdx % 30 === 0 || frameIdx === totalFrames - 1) {
      const pct = 32 + Math.round(((frameIdx + 1) / totalFrames) * 64);
      onProgress?.({
        stage: `Rendering frame ${frameIdx + 1} / ${totalFrames} (${W}×${H})...`,
        percent: Math.min(96, pct),
      });
      await new Promise((r) => window.setTimeout(r, 0));
    }
  }

  onProgress?.({ stage: "Finalizing MP4 container...", percent: 98 });
  await videoEncoder.flush();
  videoEncoder.close();
  muxer.finalize();

  const mp4Blob = new Blob([target.buffer], { type: "video/mp4" });
  const saved = await triggerBlobDownload(
    mp4Blob,
    `${safeFileSlug(song.title)}_${W}x${H}_${fps}fps.mp4`,
    "MP4 Video",
    "mp4"
  );
  onProgress?.({ stage: saved ? "Saved MP4!" : "Cancelled", percent: 100 });
}
