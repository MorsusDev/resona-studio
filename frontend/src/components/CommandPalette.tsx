import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { modKey } from "../desktop/tauriBridge";
import { useStudioStore, type InspectorTab, type LeftTab } from "../store/studioStore";

interface CmdItem {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const open = useStudioStore((s) => s.commandPaletteOpen);
  const setOpen = useStudioStore((s) => s.setCommandPaletteOpen);
  const songs = useStudioStore((s) => s.songs);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  if (!open) return null;

  const st = useStudioStore.getState();
  const openInspector = (tab: InspectorTab) => {
    st.setInspectorTab(tab);
    if (!st.rightOpen) st.toggleRight();
  };
  const openTool = (tab: LeftTab) => {
    st.setLeftTab(tab);
    if (!st.leftOpen) st.toggleLeft();
  };
  const commands: CmdItem[] = [
    { id: "play", label: st.isPlaying ? "Pause playback" : "Play active piece", shortcut: "Space", run: () => st.togglePlay() },
    { id: "bm", label: "Drop section bookmark at playhead", shortcut: "B", run: () => void st.addBookmark() },
    { id: "take", label: st.midiTakeRecording ? "Stop & save MIDI take" : "Record live MIDI take", run: () => void st.toggleMidiTakeRecord() },
    { id: "loop", label: st.loopEnabled ? "Disable A–B loop" : "Enable A–B loop", shortcut: "[ / ]", run: () => st.setLoop(!st.loopEnabled) },
    { id: "wait", label: st.waitMode ? "Disable Wait Mode" : "Enable Wait Mode", run: () => st.setWaitMode(!st.waitMode) },
    { id: "metro", label: st.metronomeEnabled ? "Mute Metronome" : "Enable Song Metronome", shortcut: "M", run: () => st.setMetronome(!st.metronomeEnabled) },
    { id: "split", label: "View: Split", shortcut: "1", run: () => st.setLayout("split") },
    { id: "sheet", label: "View: Sheet", shortcut: "2", run: () => st.setLayout("sheet") },
    { id: "roll", label: "View: Roll", shortcut: "3", run: () => st.setLayout("waterfall") },
    { id: "sidebar", label: st.leftOpen ? "Hide Repertoire Sidebar" : "Show Repertoire Sidebar", shortcut: modKey("B"), run: () => st.toggleLeft() },
    { id: "paper", label: st.darkSheetPaper ? "Use light paper" : "Use dark paper", run: () => st.toggleDarkSheetPaper() },
    { id: "rh", label: st.rhEnabled ? "Mute Right Hand" : "Enable Right Hand", shortcut: "R", run: () => st.setHandState("R", !st.rhEnabled) },
    { id: "lh", label: st.lhEnabled ? "Mute Left Hand" : "Enable Left Hand", shortcut: "L", run: () => st.setHandState("L", !st.lhEnabled) },
    { id: "insp-practice", label: "Open Practice Settings", run: () => openInspector("practice") },
    { id: "insp-mix", label: "Open Sound Settings", run: () => openInspector("mix") },
    { id: "insp-score", label: "Open Score Settings", run: () => openInspector("score") },
    { id: "tool-appearance", label: "Open Appearance", run: () => openTool("appearance") },
    { id: "mode-light", label: "Use light mode", run: () => st.setAppearance({ mode: "light" }) },
    { id: "mode-dark", label: "Use dark mode", run: () => st.setAppearance({ mode: "dark" }) },
    { id: "tool-midi", label: "Open MIDI Keyboard Settings", run: () => openTool("midi") },
    { id: "tool-ai", label: "Open Transcription Settings", run: () => openTool("ai") },
    { id: "mem-50", label: "Memory Fade: 50% Blinded Bars", run: () => st.setMemoryFadePct(50) },
    { id: "mem-0", label: "Memory Fade: Show All Bars", run: () => st.setMemoryFadePct(0) },
    { id: "sr", label: "Open Sight-Reading Studio (Endless Generator)", run: () => st.setTrainerModal("sight_reading") },
    { id: "ear", label: "Open Interactive Ear Trainer", run: () => st.setTrainerModal("ear_trainer") },
    { id: "exp-mp4", label: "Export Falling-Notes Video (1080p60 .mp4)", run: () => st.setExportModal("mp4") },
    { id: "exp-wav", label: "Export Studio Piano Audio (.wav)", run: () => st.setExportModal("wav") },
    { id: "tone-grand", label: "Piano Tone: Concert Grand", run: () => st.setPianoTone("concert_grand") },
    { id: "tone-felt", label: "Piano Tone: Soft Felt Piano", run: () => st.setPianoTone("soft_felt") },
    { id: "tone-ep", label: "Piano Tone: Electric Piano", run: () => st.setPianoTone("electric_piano") },
    { id: "tone-harp", label: "Piano Tone: Harpsichord", run: () => st.setPianoTone("harpsichord") },
    {
      id: "print",
      label: "Print / Save Sheet Music PDF",
      shortcut: modKey("P"),
      run: () => {
        if (st.layout === "waterfall") {
          st.setLayout("sheet");
          window.setTimeout(() => window.dispatchEvent(new Event("resona:print-sheet")), 350);
        } else {
          window.dispatchEvent(new Event("resona:print-sheet"));
        }
      },
    },
    {
      id: "check-updates",
      label: "Check for Resona Studio Updates",
      run: () => void st.checkForUpdates({ manual: true }),
    },
    ...songs.map((s) => ({
      id: `song-${s.id}`,
      label: `Open Piece: ${s.title}`,
      run: () => void st.selectSong(s.id),
    })),
  ];

  const filtered = commands.filter((c) => c.label.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div
      onClick={() => setOpen(false)}
      className="no-print fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/60 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[540px] max-w-[92vw] rounded-lg overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 h-12 border-b border-[var(--color-border-hairline)]">
          <Search className="w-4 h-4 text-[var(--color-text-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              if (e.key === "Enter" && filtered[0]) {
                filtered[0].run();
                setOpen(false);
              }
            }}
            placeholder="Type a command or piece name..."
            className="flex-1 bg-transparent text-[14.5px] text-[var(--color-text-primary)] !outline-none placeholder:text-[var(--color-text-muted)]"
          />
          <kbd className="mono-num text-[12px] px-2 py-0.5 rounded-sm bg-[var(--fill)] text-[var(--color-text-muted)]">
            Esc
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto py-1">
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              onClick={() => {
                cmd.run();
                setOpen(false);
              }}
              className="w-full flex items-center justify-between px-4 py-2.5 text-left text-[14px] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer transition-colors"
            >
              <span>{cmd.label}</span>
              {cmd.shortcut && (
                <kbd className="mono-num text-[12px] px-2 py-0.5 rounded-sm bg-[var(--fill)] text-[var(--color-text-muted)]">
                  {cmd.shortcut}
                </kbd>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
