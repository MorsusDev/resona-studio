/**
 * Export Modal (1080p60 MP4 Falling-Notes Video + Offline WAV Piano Audio):
 * - Clean warm obsidian studio dialog; zero main-screen clutter
 * - Reflects current Piano Tone, Transpose, and RH/LH balance
 */

import React, { useRef, useState } from "react";
import { Download, Film, Music, X } from "lucide-react";
import { PIANO_TONES } from "../audio/pianoEngine";
import {
  exportSongMp4,
  exportSongWav,
  type ExportAspectRatio,
  type ExportProgress,
  type ParticleFxStyle,
} from "../audio/studioExporter";
import { stageCss } from "../appearance";
import { getHandPalette } from "../midi/midiSettings";
import { useStudioStore } from "../store/studioStore";
import { StudioSwitch } from "./ui/StudioControls";

export const ExportStudioModal: React.FC = () => {
  const mode = useStudioStore((s) => s.exportModal);
  const setExportModal = useStudioStore((s) => s.setExportModal);
  const currentSong = useStudioStore((s) => s.currentSong);
  const pianoTone = useStudioStore((s) => s.pianoTone);
  const customSoundFontName = useStudioStore((s) => s.customSoundFontName);
  const transpose = useStudioStore((s) => s.transpose);
  const rhEnabled = useStudioStore((s) => s.rhEnabled);
  const lhEnabled = useStudioStore((s) => s.lhEnabled);
  const rhVolume = useStudioStore((s) => s.rhVolume);
  const lhVolume = useStudioStore((s) => s.lhVolume);
  const rollLookaheadSec = useStudioStore((s) => s.rollLookaheadSec);

  const [resolution, setResolution] = useState<"1080p" | "720p">("1080p");
  const [aspectRatio, setAspectRatio] = useState<ExportAspectRatio>("16:9");
  const [particleStyle, setParticleStyle] = useState<ParticleFxStyle>("embers");
  const [fps, setFps] = useState<30 | 60>(60);
  const [includeLabels, setIncludeLabels] = useState(true);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!mode || !currentSong) return null;

  const toneLabel =
    pianoTone === "custom" && customSoundFontName
      ? customSoundFontName
      : PIANO_TONES.find((t) => t.id === pianoTone)?.label ?? "Concert Grand";

  const handleClose = () => {
    if (running) {
      abortRef.current?.abort();
      setRunning(false);
    }
    setProgress(null);
    setError(null);
    setExportModal(null);
  };

  const handleStart = async () => {
    setError(null);
    setRunning(true);
    const ac = new AbortController();
    abortRef.current = ac;

    const opts = {
      tone: pianoTone,
      transpose,
      rhGain: rhEnabled ? rhVolume : 0,
      lhGain: lhEnabled ? lhVolume : 0,
      resolution,
      aspectRatio,
      particleStyle,
      fps,
      lookaheadSec: rollLookaheadSec,
      includeLabels,
      includeAudio,
      palette: getHandPalette(useStudioStore.getState().hardware.handPaletteId),
      stageColor: stageCss(useStudioStore.getState().appearance.stage),
    };

    try {
      if (mode === "wav") {
        await exportSongWav(currentSong, opts, setProgress);
      } else {
        await exportSongMp4(currentSong, opts, setProgress, ac.signal);
      }
      window.setTimeout(() => {
        setRunning(false);
      }, 600);
    } catch (err) {
      setRunning(false);
      const msg = err instanceof Error ? err.message : "Export failed";
      if (msg !== "Export cancelled") setError(msg);
    }
  };

  return (
    <div
      onClick={handleClose}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/68 backdrop-blur-[3px] p-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[490px] max-w-[94vw] rounded-xl overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-5 h-[54px] border-b border-[var(--color-border-hairline)]">
          <div className="surface-recessed flex p-[3px] rounded-full">
            <button
              disabled={running}
              onClick={() => setExportModal("mp4")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13.5px] font-medium cursor-pointer transition-colors ${
                mode === "mp4"
                  ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
              }`}
            >
              <Film className="w-4 h-4" />
              Video (.mp4)
            </button>
            <button
              disabled={running}
              onClick={() => setExportModal("wav")}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13.5px] font-medium cursor-pointer transition-colors ${
                mode === "wav"
                  ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
              }`}
            >
              <Music className="w-4 h-4" />
              Piano Audio (.wav)
            </button>
          </div>
          <button
            onClick={handleClose}
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="surface-recessed rounded-md p-3.5 space-y-1 text-[13px]">
            <div className="font-medium text-[var(--color-text-primary)] truncate">{currentSong.title}</div>
            <div className="mono-num text-[12px] text-[var(--color-text-muted)]">
              Tone: {toneLabel} · Transpose: {transpose > 0 ? `+${transpose}` : transpose} st · RH{" "}
              {rhEnabled ? `${Math.round(rhVolume * 100)}%` : "Muted"} / LH{" "}
              {lhEnabled ? `${Math.round(lhVolume * 100)}%` : "Muted"}
            </div>
          </div>

          {mode === "mp4" && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Format</span>
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {(
                    [
                      { id: "16:9", label: "16:9 Landscape" },
                      { id: "9:16", label: "9:16 Shorts / Reels" },
                    ] as ReadonlyArray<{ id: ExportAspectRatio; label: string }>
                  ).map((ar) => (
                    <button
                      key={ar.id}
                      disabled={running}
                      onClick={() => setAspectRatio(ar.id)}
                      className={`px-2.5 py-1 rounded-full text-[12.5px] cursor-pointer ${
                        aspectRatio === ar.id ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {ar.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Particle FX</span>
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {(
                    [
                      { id: "embers", label: "Embers" },
                      { id: "comets", label: "Comets" },
                      { id: "ripples", label: "Ripples" },
                      { id: "glow", label: "Glow" },
                    ] as ReadonlyArray<{ id: ParticleFxStyle; label: string }>
                  ).map((fx) => (
                    <button
                      key={fx.id}
                      disabled={running}
                      onClick={() => setParticleStyle(fx.id)}
                      className={`px-2 py-1 rounded-full text-[12px] cursor-pointer ${
                        particleStyle === fx.id ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {fx.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Resolution</span>
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {(["1080p", "720p"] as const).map((r) => (
                    <button
                      key={r}
                      disabled={running}
                      onClick={() => setResolution(r)}
                      className={`px-3 py-1 rounded-full mono-num text-[13px] cursor-pointer ${
                        resolution === r ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {r === "1080p" ? "1080p HD" : "720p Fast"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">Frame Rate</span>
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {([60, 30] as const).map((f) => (
                    <button
                      key={f}
                      disabled={running}
                      onClick={() => setFps(f)}
                      className={`px-3 py-1 rounded-full mono-num text-[13px] cursor-pointer ${
                        fps === f ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {f} fps
                    </button>
                  ))}
                </div>
              </div>

              <StudioSwitch
                label="Show Pitch Labels on Notes"
                checked={includeLabels}
                onChange={setIncludeLabels}
                disabled={running}
              />

              <StudioSwitch
                label="Mux Studio Piano Audio (AAC)"
                description="Renders offline via SpessaSynth SoundFont and syncs to video"
                checked={includeAudio}
                onChange={setIncludeAudio}
                disabled={running}
              />
            </div>
          )}

          {mode === "wav" && (
            <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
              Renders a lossless 16-bit 44.1 kHz stereo <code className="mono-num">.wav</code> offline through your
              active <strong>{toneLabel}</strong> SoundFont with full CC64 sustain pedal expression.
            </p>
          )}

          {progress && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-[var(--color-text-secondary)] truncate">{progress.stage}</span>
                <span className="mono-num text-[var(--color-text-primary)] font-medium">{progress.percent}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[var(--fill-hover)] overflow-hidden">
                <div
                  className="h-full bg-[var(--color-text-primary)] transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-md bg-[var(--color-record)]/12 border border-[var(--color-record)]/35 text-[13px] text-[var(--tone-bad)]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              onClick={handleClose}
              className="key surface-raised h-[36px] px-4 rounded-md hover:bg-[var(--fill-hover)] text-[13.5px] text-[var(--color-text-secondary)] cursor-pointer"
            >
              {running ? "Cancel" : "Close"}
            </button>
            <button
              disabled={running}
              onClick={() => void handleStart()}
              className="inline-flex items-center gap-2 h-[36px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13.5px] font-semibold disabled:opacity-45 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              {running ? "Rendering..." : mode === "mp4" ? `Export ${resolution} MP4` : "Export Studio WAV"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
