import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, ChevronRight, Eye, EyeOff, Merge, Repeat, Trash2 } from "lucide-react";
import { midiToName } from "../midi/theory";
import { useStudioStore } from "../store/studioStore";

interface ContextPopoverProps {
  x: number;
  y: number;
  width?: number;
  onClose: () => void;
  children: React.ReactNode;
}

/** Right-click popover kept fully on screen; closes on outside click or Escape. */
export const ContextPopover: React.FC<ContextPopoverProps> = ({ x, y, width = 230, onClose, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      setPos({
        left: Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)),
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node | null)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{ left: pos.left, top: pos.top, width }}
      className="no-print surface-popover fixed z-50 rounded-md py-1 text-[13.5px]"
    >
      {children}
    </div>
  );
};

interface NoteContextMenuProps {
  x: number;
  y: number;
  noteId: string;
  onClose: () => void;
  /** Staff only: switch to the menu for the bar the note is in. */
  barMenu?: { label: string; onOpen: () => void };
}

/** Edit menu for the selected note(s), shared by the piano roll and the sheet music staff. */
export const NoteContextMenu: React.FC<NoteContextMenuProps> = ({ x, y, noteId, onClose, barMenu }) => {
  const currentSong = useStudioStore((s) => s.currentSong);
  const selectedNoteIds = useStudioStore((s) => s.selectedNoteIds);
  const flipSelectedNoteHand = useStudioStore((s) => s.flipSelectedNoteHand);
  const toggleSelectedNotesDeactivated = useStudioStore((s) => s.toggleSelectedNotesDeactivated);
  const joinSelectedNotes = useStudioStore((s) => s.joinSelectedNotes);
  const nudgeSelectedNotesPitch = useStudioStore((s) => s.nudgeSelectedNotesPitch);
  const setSelectedNoteFinger = useStudioStore((s) => s.setSelectedNoteFinger);
  const deleteSelectedNote = useStudioStore((s) => s.deleteSelectedNote);
  const setLoop = useStudioStore((s) => s.setLoop);

  const note = currentSong?.notes.find((n) => n.id === noteId);
  if (!note) return null;

  return (
    <ContextPopover x={x} y={y} onClose={onClose}>
      <div className="px-3 py-1.5 border-b border-[var(--color-border-hairline)] flex items-center justify-between text-[12.5px] text-[var(--color-text-muted)]">
        <span className="mono-num text-[var(--color-text-primary)] font-semibold">{midiToName(note.pitch)}</span>
        <span>{note.hand === "L" ? "Left Hand" : "Right Hand"}</span>
      </div>
      <button
        onClick={() => {
          onClose();
          void flipSelectedNoteHand();
        }}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <ArrowLeftRight className="w-4 h-4 text-[var(--color-text-secondary)]" />
          Flip Hand
        </span>
        <span className="mono-num text-[12px] text-[var(--color-text-muted)]">H</span>
      </button>
      <button
        onClick={() => {
          onClose();
          void toggleSelectedNotesDeactivated();
        }}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          {note.deactivated ? (
            <Eye className="w-4 h-4 text-[var(--color-text-secondary)]" />
          ) : (
            <EyeOff className="w-4 h-4 text-[var(--color-text-secondary)]" />
          )}
          {note.deactivated ? "Reactivate in Score" : "Deactivate (Hide in Score)"}
        </span>
      </button>
      {selectedNoteIds.length >= 2 && (
        <button
          onClick={() => {
            onClose();
            void joinSelectedNotes();
          }}
          className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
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
          onClose();
          const m = currentSong?.measures.find((x) => note.onset >= x.start_sec && note.onset < x.end_sec);
          if (m) setLoop(true, m.start_sec, m.end_sec);
        }}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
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
                onClose();
                void nudgeSelectedNotesPitch(p.d);
              }}
              className="px-1.5 h-6 rounded-sm mono-num text-[11.5px] key key-sm bg-[var(--fill)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] text-[var(--color-text-secondary)] cursor-pointer"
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
                onClose();
                void setSelectedNoteFinger(f);
              }}
              className="w-6 h-6 rounded-sm mono-num text-[12.5px] key key-sm bg-[var(--fill)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] text-[var(--color-text-secondary)] cursor-pointer"
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      <button
        onClick={() => {
          onClose();
          void deleteSelectedNote();
        }}
        className="w-full flex items-center justify-between px-3 py-2 border-t border-[var(--color-border-hairline)] hover:bg-rose-500/12 text-[var(--tone-bad)] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Trash2 className="w-4 h-4" />
          Delete
        </span>
        <span className="mono-num text-[12px]">Del</span>
      </button>
      {barMenu && (
        <button
          onClick={barMenu.onOpen}
          className="w-full flex items-center justify-between px-3 py-2 border-t border-[var(--color-border-hairline)] hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)] cursor-pointer"
        >
          <span>{barMenu.label}</span>
          <ChevronRight className="w-4 h-4 text-[var(--color-text-secondary)]" />
        </button>
      )}
    </ContextPopover>
  );
};
