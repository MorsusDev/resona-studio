import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  Camera,
  Flame,
  Hand,
  Menu as MenuIcon,
  Minus,
  PanelLeft,
  Pause,
  Play,
  Redo2,
  Repeat,
  Sparkles,
  Square,
  Timer,
  Undo2,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { masterClock } from "../audio/masterClock";
import {
  desktopClose,
  desktopMinimize,
  desktopToggleMaximize,
  isMacOSDesktop,
  isMacOSPlatform,
  isTauriDesktop,
  subscribeDesktopFullscreen,
} from "../desktop/tauriBridge";
import { formatTimecode } from "../midi/theory";
import { useStudioStore, type LayoutMode } from "../store/studioStore";
import { StudioLogoMark, StudioMenu } from "./ui/StudioControls";

export const TransportBar: React.FC = () => {
  const timeRef = useRef<HTMLSpanElement>(null);
  const inDesktop = isTauriDesktop();
  const isMacDesktop = isMacOSDesktop();
  const isMac = isMacOSPlatform();
  const [isMaximized, setIsMaximized] = useState(false);
  const [isMacFullscreen, setIsMacFullscreen] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const exportNoticeTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!isMacDesktop) return;
    return subscribeDesktopFullscreen(setIsMacFullscreen);
  }, [isMacDesktop]);

  const showExportNotice = (text: string, isError = false) => {
    if (exportNoticeTimer.current !== null) window.clearTimeout(exportNoticeTimer.current);
    setExportNotice({ text, isError });
    exportNoticeTimer.current = window.setTimeout(() => setExportNotice(null), isError ? 5000 : 3200);
  };

  const arrangementMode = useStudioStore((s) => s.arrangementMode);
  const transpose = useStudioStore((s) => s.transpose);

  const currentSong = useStudioStore((s) => s.currentSong);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const speed = useStudioStore((s) => s.speed);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const metronomeEnabled = useStudioStore((s) => s.metronomeEnabled);
  const waitMode = useStudioStore((s) => s.waitMode);
  const playAlong = useStudioStore((s) => s.playAlong);
  const pastCount = useStudioStore((s) => s.pastNotes.length);
  const futureCount = useStudioStore((s) => s.futureNotes.length);
  const layout = useStudioStore((s) => s.layout);
  const leftOpen = useStudioStore((s) => s.leftOpen);
  const rightOpen = useStudioStore((s) => s.rightOpen);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const stopPlayback = useStudioStore((s) => s.stopPlayback);
  const setSpeed = useStudioStore((s) => s.setSpeed);
  const setLoop = useStudioStore((s) => s.setLoop);
  const setMetronome = useStudioStore((s) => s.setMetronome);
  const setWaitMode = useStudioStore((s) => s.setWaitMode);
  const resetPlayAlong = useStudioStore((s) => s.resetPlayAlong);
  const undoNotes = useStudioStore((s) => s.undoNotes);
  const redoNotes = useStudioStore((s) => s.redoNotes);
  const setLayout = useStudioStore((s) => s.setLayout);
  const toggleLeft = useStudioStore((s) => s.toggleLeft);
  const toggleRight = useStudioStore((s) => s.toggleRight);
  const setExportModal = useStudioStore((s) => s.setExportModal);
  const setCompanionModalOpen = useStudioStore((s) => s.setCompanionModalOpen);
  const setHandMirrorOpen = useStudioStore((s) => s.setHandMirrorOpen);
  const enterPracticeStage = useStudioStore((s) => s.enterPracticeStage);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const skippedUpdateVersion = useStudioStore((s) => s.skippedUpdateVersion);
  const setUpdateModalOpen = useStudioStore((s) => s.setUpdateModalOpen);

  const showUpdatePill = Boolean(
    updateInfo?.update_available && updateInfo.latest_version !== skippedUpdateVersion
  );

  // Live timecode DOM update (0 React re-renders; only writes DOM when 0.1s text changes)
  useEffect(() => {
    let rafId = 0;
    let lastStr = "";
    const tick = () => {
      if (timeRef.current) {
        const nextStr = formatTimecode(masterClock.getTime());
        if (nextStr !== lastStr) {
          lastStr = nextStr;
          timeRef.current.textContent = nextStr;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const layouts: Array<{ id: LayoutMode; label: string }> = [
    { id: "split", label: "Split" },
    { id: "sheet", label: "Sheet" },
    { id: "waterfall", label: "Roll" },
  ];

  const totalGraded = playAlong.hits + playAlong.misses;

  return (
    <header
      data-tauri-drag-region
      className={`no-print flex items-center justify-between gap-2 h-[54px] pr-3 ${
        isMacDesktop && !isMacFullscreen ? "pl-[82px]" : "pl-3"
      } bg-[var(--color-bg-panel)] border-b border-[var(--color-border-hairline)] shrink-0 z-20 select-none overflow-hidden`}
    >
      {/* Left: Minimal Brand Mark + Piece Title + Contextual Undo/Redo */}
      <div className="flex items-center gap-2.5 min-w-0 shrink">
        <button
          onClick={toggleLeft}
          className={`p-1.5 rounded hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors shrink-0 ${
            leftOpen ? "text-[var(--color-text-secondary)] hover:text-white" : "text-[var(--color-text-muted)]"
          }`}
          title="Toggle Repertoire Sidebar [Ctrl+B]"
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <StudioLogoMark className="w-[26px] h-[26px]" />
          <span className="font-medium tracking-[-0.015em] text-[15.5px] text-[var(--color-text-primary)] hidden lg:inline">
            Resona Studio
          </span>
        </div>

        {currentSong && (
          <>
            <div className="h-4 w-px bg-[var(--color-border-strong)] shrink-0 hidden xl:block" />
            <span className="truncate text-[14px] text-[var(--color-text-secondary)] hidden xl:inline max-w-[220px]" title={currentSong.title}>
              {currentSong.title}
            </span>
          </>
        )}

        {(pastCount > 0 || futureCount > 0) && (
          <div className="flex items-center gap-0.5 ml-1">
            <button
              onClick={() => void undoNotes()}
              disabled={pastCount === 0}
              className="p-1.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] disabled:opacity-25 cursor-pointer"
              title="Undo [Ctrl+Z]"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              onClick={() => void redoNotes()}
              disabled={futureCount === 0}
              className="p-1.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-secondary)] disabled:opacity-25 cursor-pointer"
              title="Redo [Ctrl+Shift+Z]"
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Center: Unified Recessed Hardware Transport Capsule */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="surface-recessed flex items-center h-[40px] px-2.5 rounded-lg gap-2">
          <button
            onClick={stopPlayback}
            disabled={!currentSong}
            className="p-1.5 rounded text-[var(--color-text-secondary)] hover:text-white disabled:opacity-30 cursor-pointer transition-colors"
            title="Stop & return to start"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>

          <button
            onClick={togglePlay}
            disabled={!currentSong}
            className="flex items-center justify-center w-[31px] h-[31px] rounded-full bg-[#eceae4] hover:bg-white text-[#141416] disabled:opacity-30 transition-colors cursor-pointer"
            title="Play / Pause [Space]"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <div className="flex items-center gap-1.5 px-2.5 mono-num text-[13.5px]">
            <span ref={timeRef} className="text-[var(--color-text-primary)] font-medium">
              00:00.0
            </span>
            <span className="text-[var(--color-text-muted)]">/</span>
            <span className="text-[var(--color-text-muted)]">
              {formatTimecode(currentSong?.duration_sec ?? 0)}
            </span>
          </div>

          <div className="h-4 w-px bg-[var(--color-border-hairline)]" />

          {/* Compact Integrated Speed Control (double-click resets to 100%) */}
          <div
            className="flex items-center gap-1 px-1"
            onDoubleClick={() => setSpeed(1.0)}
            title="Playback speed · Double-click to reset to 100%"
          >
            <button
              onClick={() => setSpeed(speed - 0.1)}
              className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
            >
              −
            </button>
            <span className="mono-num text-[13.5px] text-[var(--color-text-primary)] w-11 text-center">
              {Math.round(speed * 100)}%
            </span>
            <button
              onClick={() => setSpeed(speed + 0.1)}
              className="px-1 text-[15px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
            >
              +
            </button>
          </div>

          <div className="h-4 w-px bg-[var(--color-border-hairline)]" />

          {/* Quiet Borderless Monochrome Practice Icons */}
          <button
            onClick={() => setLoop(!loopEnabled)}
            disabled={!currentSong}
            className={`p-2 rounded transition-colors cursor-pointer disabled:opacity-30 ${
              loopEnabled
                ? "text-[#d8964e] bg-[#d8964e]/12"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            }`}
            title="A–B Section Loop ([ and ] set bounds)"
          >
            <Repeat className="w-4 h-4" />
          </button>

          <button
            onClick={() => setWaitMode(!waitMode)}
            disabled={!currentSong}
            className={`p-2 rounded transition-colors cursor-pointer disabled:opacity-30 ${
              waitMode
                ? "text-[#48b884] bg-[#48b884]/12"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            }`}
            title="Wait Mode: pauses until you play the target notes"
          >
            <Hand className="w-4 h-4" />
          </button>

          <button
            onClick={() => setMetronome(!metronomeEnabled)}
            className={`p-2 rounded transition-colors cursor-pointer ${
              metronomeEnabled
                ? "text-[#eceae4] bg-white/10"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            }`}
            title="Song-synced Metronome [M]"
          >
            <Timer className="w-4 h-4" />
          </button>
        </div>

        {/* Live Play-Along Accuracy Pill (only visible while grading live MIDI) */}
        {totalGraded > 0 && (
          <button
            onClick={resetPlayAlong}
            className="flex items-center gap-1.5 h-[36px] px-3 rounded-md bg-[#48b884]/12 border border-[#48b884]/35 text-[#68c99a] mono-num text-[13px] cursor-pointer hover:bg-[#48b884]/18"
            title="Live MIDI Accuracy (click to reset)"
          >
            <span className="font-semibold">{playAlong.accuracyPct.toFixed(0)}%</span>
            {playAlong.streak >= 3 && (
              <span className="flex items-center gap-0.5 text-[#d8964e]">
                <Flame className="w-3.5 h-3.5" />
                {playAlong.streak}
              </span>
            )}
          </button>
        )}
      </div>

      {/* Right: Practice Stage Button + Segmented Layout Switch + Matte Export Menu + Inspector Toggle */}
      <div className="flex items-center gap-2.5">
        {showUpdatePill && updateInfo && (
          <button
            type="button"
            onClick={() => setUpdateModalOpen(true)}
            className="inline-flex items-center gap-1.5 h-[32px] px-2.5 rounded-md bg-[#48b884]/14 hover:bg-[#48b884]/22 border border-[#48b884]/35 text-[#68c99a] text-[12.5px] font-medium mono-num cursor-pointer transition-colors shrink-0"
            title={`Resona Studio v${updateInfo.latest_version} is available — click to update`}
          >
            <ArrowUpCircle className="w-3.5 h-3.5" />
            <span>v{updateInfo.latest_version}</span>
          </button>
        )}

        <button
          type="button"
          disabled={!currentSong}
          onClick={() => enterPracticeStage("play_along")}
          className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md bg-[#eceae4] hover:bg-white text-[#141416] text-[13px] font-semibold disabled:opacity-30 transition-colors cursor-pointer"
          title="Enter Distraction-Free Practice Stage (Play Along, Spotlight & Post-Run Review)"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Practice
        </button>

        <div className="surface-recessed flex items-center p-[3px] rounded-md">
          {layouts.map((l) => (
            <button
              key={l.id}
              onClick={() => setLayout(l.id)}
              className={`px-3 py-1 rounded-[4px] text-[13.5px] font-medium transition-colors cursor-pointer ${
                layout === l.id
                  ? "bg-[#2a2a30] text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
              }`}
              title={`${l.label} View`}
            >
              {l.label}
            </button>
          ))}
        </div>

        {exportNotice && (
          <div
            className={`hidden xl:flex items-center h-[30px] px-2.5 rounded-md text-[12px] border max-w-[240px] truncate ${
              exportNotice.isError
                ? "bg-rose-500/15 border-rose-500/35 text-rose-300"
                : "bg-[#48b884]/12 border-[#48b884]/35 text-[#68c99a]"
            }`}
            title={exportNotice.text}
          >
            {exportNotice.text}
          </div>
        )}

        <StudioMenu
          disabled={!currentSong}
          trigger={
            <span
              className={`surface-raised inline-flex items-center h-[34px] px-3.5 rounded-md text-[13.5px] font-medium text-[var(--color-text-primary)] transition-colors ${
                currentSong ? "hover:bg-[var(--color-bg-hover)] cursor-pointer" : "opacity-35 cursor-not-allowed"
              }`}
            >
              Export
            </span>
          }
          items={
            currentSong
              ? (() => {
                  const slug =
                    (currentSong.title || "resona_piano")
                      .replace(/[^A-Za-z0-9._-]+/g, "_")
                      .replace(/^_+|_+$/g, "") || "resona_piano";
                  const runExport = (
                    url: string,
                    fallbackName: string,
                    filterName: string,
                    ext: string
                  ) => {
                    void api
                      .downloadExportFile(url, fallbackName, filterName, ext)
                      .then((res) => {
                        if (res.saved) {
                          const base = (res.path || fallbackName).split(/[\\/]/).pop() || fallbackName;
                          showExportNotice(`Saved ${base}`);
                        }
                      })
                      .catch((err) => {
                        showExportNotice(err instanceof Error ? err.message : "Export failed", true);
                      });
                  };
                  const xmlLabel =
                    arrangementMode === "block_chords"
                      ? "MusicXML — Easy (Chords)"
                      : arrangementMode === "simple_bass"
                        ? "MusicXML — Beginner (Bass)"
                        : "MusicXML (MuseScore / Dorico)";
                  const xmlSuffix =
                    arrangementMode === "block_chords"
                      ? "_easy"
                      : arrangementMode === "simple_bass"
                        ? "_beginner"
                        : "";
                  return [
                    {
                      label: "Falling-Notes Video (1080p60)",
                      shortcut: ".mp4",
                      onClick: () => setExportModal("mp4"),
                    },
                    {
                      label: "Studio Piano Audio",
                      shortcut: ".wav",
                      onClick: () => setExportModal("wav"),
                    },
                    {
                      label: "MIDI — Original (RH + LH + Pedals)",
                      shortcut: ".mid",
                      onClick: () =>
                        runExport(
                          api.midiExportUrl(currentSong.id, { arrangement: "original", transpose }),
                          `${slug}.mid`,
                          "MIDI File",
                          "mid"
                        ),
                    },
                    {
                      label: "MIDI — Easy (Chords)",
                      shortcut: ".mid",
                      onClick: () =>
                        runExport(
                          api.midiExportUrl(currentSong.id, { arrangement: "block_chords", transpose }),
                          `${slug}_easy.mid`,
                          "MIDI File",
                          "mid"
                        ),
                    },
                    {
                      label: "MIDI — Beginner (Bass)",
                      shortcut: ".mid",
                      onClick: () =>
                        runExport(
                          api.midiExportUrl(currentSong.id, { arrangement: "simple_bass", transpose }),
                          `${slug}_beginner.mid`,
                          "MIDI File",
                          "mid"
                        ),
                    },
                    {
                      label: xmlLabel,
                      shortcut: ".musicxml",
                      onClick: () =>
                        runExport(
                          api.xmlExportUrl(currentSong.id, { arrangement: arrangementMode, transpose }),
                          `${slug}${xmlSuffix}.musicxml`,
                          "MusicXML Score",
                          "musicxml"
                        ),
                    },
                    {
                      label: "Print / Save Sheet PDF",
                      shortcut: isMac ? "⌘P" : "Ctrl+P",
                      onClick: () => {
                        if (layout === "waterfall") {
                          setLayout("sheet");
                          window.setTimeout(() => window.dispatchEvent(new Event("resona:print-sheet")), 350);
                        } else {
                          window.dispatchEvent(new Event("resona:print-sheet"));
                        }
                      },
                    },
                  ];
                })()
              : []
          }
        />

        <button
          type="button"
          onClick={() => setCompanionModalOpen(true)}
          className="p-1.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] hover:text-white cursor-pointer transition-colors"
          title="Wireless Tablet Music Stand (QR) & OBS Transparent Overlay"
        >
          <Wifi className="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => setHandMirrorOpen(true)}
          className="p-1.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] hover:text-white cursor-pointer transition-colors"
          title="Local Webcam Hand Posture & Overhead Mirror"
        >
          <Camera className="w-[17px] h-[17px]" />
        </button>

        <button
          onClick={toggleRight}
          className={`p-1.5 rounded hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors ${
            rightOpen ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
          }`}
          title="Toggle Studio Inspector"
        >
          <MenuIcon className="w-[18px] h-[18px]" />
        </button>

        {/* Native Frameless Desktop Window Controls (Windows & Linux; macOS uses native Overlay traffic lights) */}
        {inDesktop && !isMacDesktop && (
          <div className="flex items-center ml-1 pl-2 border-l border-[var(--color-border-hairline)] gap-0.5">
            <button
              onClick={() => void desktopMinimize()}
              className="inline-flex items-center justify-center w-[30px] h-[30px] rounded text-[var(--color-text-secondary)] hover:text-white hover:bg-white/8 cursor-pointer transition-colors"
              title="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void desktopToggleMaximize().then(setIsMaximized)}
              className="inline-flex items-center justify-center w-[30px] h-[30px] rounded text-[var(--color-text-secondary)] hover:text-white hover:bg-white/8 cursor-pointer transition-colors"
              title={isMaximized ? "Restore" : "Maximize"}
            >
              <span className="w-2.5 h-2.5 rounded-[1.5px] border-[1.4px] border-current" />
            </button>
            <button
              onClick={() => void desktopClose()}
              className="inline-flex items-center justify-center w-[30px] h-[30px] rounded text-[var(--color-text-secondary)] hover:text-white hover:bg-[#d9464f] cursor-pointer transition-colors"
              title="Close Resona Studio"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
