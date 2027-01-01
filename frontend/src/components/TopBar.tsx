/**
 * Floating top bar: what you are looking at (title, view, score tools) and what you can do
 * with the piece (practice, export). Playback lives in the dock at the bottom.
 */

import React, { useEffect, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import {
  ArrowLeft,
  ArrowUpCircle,
  Camera,
  ChevronDown,
  Ellipsis,
  Minus,
  Palette,
  Redo2,
  RefreshCw,
  Search,
  Share,
  SlidersHorizontal,
  TabletSmartphone,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import {
  desktopClose,
  desktopMinimize,
  desktopToggleMaximize,
  isMacOSDesktop,
  isTauriDesktop,
  modKey,
  subscribeDesktopFullscreen,
} from "../desktop/tauriBridge";
import { useStudioStore, type LayoutMode, type PracticeStageMode } from "../store/studioStore";
import { Glass, GlassIconButton, Segmented } from "./ui/Glass";
import { StudioLogoMark, StudioMenu, type StudioMenuItem } from "./ui/StudioControls";

const LAYOUTS: ReadonlyArray<{ value: LayoutMode; label: string; title: string }> = [
  { value: "split", label: "Split", title: "Sheet music and falling notes [1]" },
  { value: "sheet", label: "Sheet", title: "Sheet music only [2]" },
  { value: "waterfall", label: "Roll", title: "Falling notes only [3]" },
];

const printSheet = () => {
  const st = useStudioStore.getState();
  if (st.layout === "waterfall") {
    st.setLayout("sheet");
    window.setTimeout(() => window.dispatchEvent(new Event("resona:print-sheet")), 350);
  } else {
    window.dispatchEvent(new Event("resona:print-sheet"));
  }
};

const ExportMenu: React.FC = () => {
  const currentSong = useStudioStore((s) => s.currentSong);
  const arrangementMode = useStudioStore((s) => s.arrangementMode);
  const transpose = useStudioStore((s) => s.transpose);
  const setExportModal = useStudioStore((s) => s.setExportModal);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const timerRef = useRef<number | null>(null);

  const showNotice = (text: string, isError = false) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setNotice({ text, isError });
    timerRef.current = window.setTimeout(() => setNotice(null), isError ? 5000 : 3200);
  };

  const buildItems = (): StudioMenuItem[] => {
    if (!currentSong) return [];
    const slug =
      (currentSong.title || "resona_piano").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") ||
      "resona_piano";
    const save = (url: string, fallbackName: string, filterName: string, ext: string) => {
      void api
        .downloadExportFile(url, fallbackName, filterName, ext)
        .then((res) => {
          if (res.saved) showNotice(`Saved ${(res.path || fallbackName).split(/[\\/]/).pop() || fallbackName}`);
        })
        .catch((err) => showNotice(err instanceof Error ? err.message : "Export failed", true));
    };
    const saveMidi = (arrangement: "original" | "block_chords" | "simple_bass", suffix: string) =>
      save(api.midiExportUrl(currentSong.id, { arrangement, transpose }), `${slug}${suffix}.mid`, "MIDI File", "mid");
    const xml =
      arrangementMode === "block_chords"
        ? { label: "MusicXML, easy chords", suffix: "_easy" }
        : arrangementMode === "simple_bass"
          ? { label: "MusicXML, beginner bass", suffix: "_beginner" }
          : { label: "MusicXML for MuseScore or Dorico", suffix: "" };

    return [
      { label: "Print or save sheet PDF", shortcut: modKey("P"), onClick: printSheet },
      { label: "Falling-notes video", shortcut: ".mp4", onClick: () => setExportModal("mp4") },
      { label: "Piano audio", shortcut: ".wav", onClick: () => setExportModal("wav") },
      { label: "MIDI, original", shortcut: ".mid", onClick: () => saveMidi("original", "") },
      { label: "MIDI, easy chords", shortcut: ".mid", onClick: () => saveMidi("block_chords", "_easy") },
      { label: "MIDI, beginner bass", shortcut: ".mid", onClick: () => saveMidi("simple_bass", "_beginner") },
      {
        label: xml.label,
        shortcut: ".musicxml",
        onClick: () =>
          save(
            api.xmlExportUrl(currentSong.id, { arrangement: arrangementMode, transpose }),
            `${slug}${xml.suffix}.musicxml`,
            "MusicXML Score",
            "musicxml"
          ),
      },
    ];
  };

  return (
    <>
      <StudioMenu
        disabled={!currentSong}
        trigger={
          <span
            className={`key inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[var(--fill-hover)] text-[13.5px] font-medium text-[var(--color-text-primary)] ${
              currentSong ? "cursor-pointer" : "opacity-35"
            }`}
          >
            <Share className="w-4 h-4" />
            <span className="hidden lg:inline">Export</span>
          </span>
        }
        items={buildItems()}
      />
      {notice && (
        <div
          role="status"
          className={`surface-popover absolute right-2.5 top-[62px] px-3.5 py-2 text-[13px] max-w-[320px] truncate ${
            notice.isError ? "text-[var(--tone-bad)]" : "text-[var(--tone-good)]"
          }`}
          title={notice.text}
        >
          {notice.text}
        </div>
      )}
    </>
  );
};

const MoreMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const st = useStudioStore.getState();
  const rows = [
    { icon: Search, label: "Find a command or piece", hint: modKey("K"), run: () => st.setCommandPaletteOpen(true) },
    { icon: TabletSmartphone, label: "Tablet music stand and OBS", run: () => st.setCompanionModalOpen(true) },
    { icon: Camera, label: "Hand posture camera", run: () => st.setHandMirrorOpen(true) },
    ...(st.practiceStageOpen
      ? []
      : [
          {
            icon: Palette,
            label: "Appearance",
            run: () => {
              st.setLeftTab("appearance");
              if (!st.leftOpen) st.toggleLeft();
            },
          },
        ]),
    { icon: RefreshCw, label: "Check for updates", run: () => void st.checkForUpdates({ manual: true }) },
  ];

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={<GlassIconButton label="More" active={open} />}>
        <Ellipsis className="w-[18px] h-[18px]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={12} align="end" className="z-50">
          <Popover.Popup className="surface-popover w-[280px] p-1.5 outline-none text-[13.5px]">
            {rows.map((r) => (
              <button
                key={r.label}
                type="button"
                onClick={run(r.run)}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
              >
                <r.icon className="w-4 h-4 text-[var(--color-text-secondary)]" />
                <span className="flex-1">{r.label}</span>
                {r.hint && <span className="text-[12px] text-[var(--color-text-muted)]">{r.hint}</span>}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

const WindowControls: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState(false);
  return (
    <Glass radius={22} className="flex items-center gap-1.5 h-11 px-1.5">
      <GlassIconButton label="Minimize" onClick={() => void desktopMinimize()}>
        <Minus className="w-3.5 h-3.5" />
      </GlassIconButton>
      <GlassIconButton
        label={isMaximized ? "Restore" : "Maximize"}
        onClick={() => void desktopToggleMaximize().then(setIsMaximized)}
      >
        <span className="w-2.5 h-2.5 rounded-[2px] border-[1.4px] border-current" />
      </GlassIconButton>
      <GlassIconButton
        label="Close Resona Studio"
        className="enabled:hover:!bg-[#d9464f] enabled:hover:!text-white"
        onClick={() => void desktopClose()}
      >
        <X className="w-4 h-4" />
      </GlassIconButton>
    </Glass>
  );
};

export const TopBar: React.FC<{ scoreToolsRef: (el: HTMLElement | null) => void }> = ({ scoreToolsRef }) => {
  const isMacDesktop = isMacOSDesktop();
  const [isMacFullscreen, setIsMacFullscreen] = useState(false);
  useEffect(() => {
    if (!isMacDesktop) return;
    return subscribeDesktopFullscreen(setIsMacFullscreen);
  }, [isMacDesktop]);

  const currentSong = useStudioStore((s) => s.currentSong);
  const layout = useStudioStore((s) => s.layout);
  const darkSheetPaper = useStudioStore((s) => s.darkSheetPaper);
  const practiceStageOpen = useStudioStore((s) => s.practiceStageOpen);
  const practiceMode = useStudioStore((s) => s.practiceMode);
  const leftOpen = useStudioStore((s) => s.leftOpen);
  const rightOpen = useStudioStore((s) => s.rightOpen);
  const pastCount = useStudioStore((s) => s.pastNotes.length);
  const futureCount = useStudioStore((s) => s.futureNotes.length);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const skippedUpdateVersion = useStudioStore((s) => s.skippedUpdateVersion);

  const setLayout = useStudioStore((s) => s.setLayout);
  const setLeftTab = useStudioStore((s) => s.setLeftTab);
  const toggleLeft = useStudioStore((s) => s.toggleLeft);
  const toggleRight = useStudioStore((s) => s.toggleRight);
  const undoNotes = useStudioStore((s) => s.undoNotes);
  const redoNotes = useStudioStore((s) => s.redoNotes);
  const enterPracticeStage = useStudioStore((s) => s.enterPracticeStage);
  const exitPracticeStage = useStudioStore((s) => s.exitPracticeStage);
  const setPracticeMode = useStudioStore((s) => s.setPracticeMode);
  const setUpdateModalOpen = useStudioStore((s) => s.setUpdateModalOpen);

  const showUpdate = Boolean(updateInfo?.update_available && updateInfo.latest_version !== skippedUpdateVersion);
  const onPaper = layout !== "waterfall" && !darkSheetPaper;
  const showScoreTools = Boolean(currentSong) && layout !== "waterfall";

  const openLibrary = () => {
    setLeftTab("library");
    if (!leftOpen) toggleLeft();
  };

  return (
    <header
      data-tauri-drag-region
      className={`no-print absolute inset-x-0 top-0 z-30 flex items-center gap-2 max-[579px]:gap-1 h-16 pr-2.5 select-none ${
        isMacDesktop && !isMacFullscreen ? "pl-[86px]" : "pl-2.5"
      } ${onPaper ? "on-paper" : ""}`}
    >
      {/* What is open */}
      <div data-tauri-drag-region className="flex min-[1180px]:flex-1 min-[1180px]:basis-0 items-center gap-2 min-w-0">
        <Glass className={`flex items-center h-11 px-1.5 max-[579px]:px-1 ${practiceStageOpen ? "shrink-0" : "glass-ink min-w-0"}`}>
          {practiceStageOpen ? (
            <button
              type="button"
              onClick={exitPracticeStage}
              className="key inline-flex items-center gap-1.5 h-8 pl-2 pr-3 rounded-full bg-[var(--fill-hover)] text-[13.5px] font-medium text-[var(--color-text-primary)] cursor-pointer shrink-0"
              aria-label="Back to studio"
              title="Leave practice and go back to the studio [Esc]"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="max-[579px]:hidden">Studio</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={openLibrary}
              className="press inline-flex items-center gap-2 h-8 pl-1 pr-3 rounded-full min-w-0 text-[14px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer max-[1179px]:!px-0.5"
              title={currentSong ? `${currentSong.title} (open library)` : "Open library"}
            >
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[#18181b] shrink-0 shadow-[0_0_5px_rgba(255,255,255,0.45),0_0_14px_2px_rgba(255,255,255,0.28)]">
                <StudioLogoMark className="w-[18px] h-[18px]" />
              </span>
              <span className="truncate hidden min-[1180px]:inline max-w-[300px]">{currentSong?.title ?? "Resona Studio"}</span>
            </button>
          )}
          {(pastCount > 0 || futureCount > 0) && (
            <div className="flex items-center gap-1.5 ml-1 pl-2 pr-0.5 border-l border-[var(--color-border-hairline)] shrink-0">
              <GlassIconButton label="Undo" title={`Undo [${modKey("Z")}]`} disabled={pastCount === 0} onClick={() => void undoNotes()}>
                <Undo2 className="w-4 h-4" />
              </GlassIconButton>
              <GlassIconButton
                label="Redo"
                title={`Redo [${modKey("Shift+Z")}]`}
                disabled={futureCount === 0}
                onClick={() => void redoNotes()}
              >
                <Redo2 className="w-4 h-4" />
              </GlassIconButton>
            </div>
          )}
        </Glass>
        {practiceStageOpen && currentSong && (
          <Glass className="glass-ink hidden xl:flex items-center h-11 px-4 min-w-0">
            <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">{currentSong.title}</span>
          </Glass>
        )}
      </div>

      {/* How you look at it */}
      <div className="flex items-center gap-2 max-[579px]:gap-1 shrink-0">
        {practiceStageOpen && (
          <Glass className="p-1">
            <Segmented<PracticeStageMode>
              ariaLabel="Practice type"
              size="md"
              className="!bg-transparent !shadow-none"
              value={practiceMode}
              onChange={setPracticeMode}
              options={[
                { value: "play_along", label: "Play along", title: "Practise with help: wait, loop, slow down" },
                { value: "spotlight", label: "Spotlight", title: "Perform it and get a review" },
              ]}
            />
          </Glass>
        )}
        {/* Small windows: the view switch folds into a menu so nothing overlaps */}
        <Glass className="flex min-[680px]:hidden items-center h-11 px-1.5 max-[579px]:px-1">
          <StudioMenu
            trigger={
              <span className="key inline-flex items-center gap-1 h-8 pl-3 pr-2 rounded-full bg-[var(--fill-hover)] text-[13.5px] font-medium text-[var(--color-text-primary)] cursor-pointer">
                {LAYOUTS.find((l) => l.value === layout)?.label}
                <ChevronDown className="w-3.5 h-3.5" />
              </span>
            }
            items={LAYOUTS.map((l, i) => ({ label: l.label, shortcut: String(i + 1), onClick: () => setLayout(l.value) }))}
          />
        </Glass>
        <Glass className="hidden min-[680px]:block p-1">
          <Segmented<LayoutMode>
            ariaLabel="View"
            size="md"
            className="!bg-transparent !shadow-none"
            value={layout}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </Glass>
      </div>

      {/* What you can do with it */}
      <div data-tauri-drag-region className="flex flex-1 basis-0 items-center justify-end gap-2 max-[579px]:gap-1 min-w-max">
        {showScoreTools && (
          <Glass className="hidden min-[900px]:flex items-center h-11 px-1.5">
            <div ref={scoreToolsRef} className="flex items-center gap-1.5" />
          </Glass>
        )}
        {showUpdate && updateInfo && (
          <button
            type="button"
            onClick={() => setUpdateModalOpen(true)}
            className="key key-green inline-flex items-center gap-1.5 h-9 px-3 rounded-full bg-[var(--color-midi-hit)] text-[#0d2018] text-[13px] font-semibold mono-num cursor-pointer shrink-0"
            title={`Version ${updateInfo.latest_version} is available`}
          >
            <ArrowUpCircle className="w-4 h-4" />
            {updateInfo.latest_version}
          </button>
        )}
        <Glass className="flex items-center gap-1.5 h-11 px-1.5 max-[579px]:px-1">
          {!practiceStageOpen && <ExportMenu />}
          <MoreMenu />
          {!practiceStageOpen && (
            <GlassIconButton
              label="Practice, sound and score settings"
              active={rightOpen}
              aria-pressed={rightOpen}
              onClick={toggleRight}
            >
              <SlidersHorizontal className="w-4 h-4" />
            </GlassIconButton>
          )}
        </Glass>
        {!practiceStageOpen && (
          <button
            type="button"
            disabled={!currentSong}
            onClick={() => enterPracticeStage("play_along")}
            className={`key key-ivory bg-[var(--accent)] enabled:hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] h-11 px-5 rounded-full text-[14px] font-semibold disabled:opacity-35 cursor-pointer disabled:cursor-default shrink-0`}
            title="Full-screen practice with play along, spotlight and review"
          >
            Practice
          </button>
        )}
        {isTauriDesktop() && !isMacDesktop && <WindowControls />}
      </div>
    </header>
  );
};
