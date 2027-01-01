import React, { useEffect } from "react";
import { useStudioStore } from "../store/studioStore";

/** Asked once per imported or scanned score, before the first edit re-engraves it. */
export const ImportEditModal: React.FC = () => {
  const respond = useStudioStore((s) => s.importEditPrompt);

  useEffect(() => {
    if (!respond) return;
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") respond(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [respond]);

  if (!respond) return null;

  return (
    <div className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-black/60" onClick={() => respond(false)}>
      <div
        role="alertdialog"
        aria-labelledby="import-edit-title"
        aria-describedby="import-edit-body"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[400px] rounded-lg p-5 space-y-3"
      >
        <h2 id="import-edit-title" className="text-[15px] font-semibold text-[var(--color-text-primary)]">
          Edit this imported score?
        </h2>
        <p id="import-edit-body" className="text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
          Resona will redraw the whole score from its notes. Original slurs, lyrics, text, and repeat signs will be
          lost, and undo cannot bring them back. Keep your original file if you need them.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => respond(false)}
            className="key surface-raised h-[32px] px-3 rounded-md text-[13px] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => respond(true)}
            className="h-[32px] px-3 rounded-md key key-ivory bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            Redraw and Edit
          </button>
        </div>
      </div>
    </div>
  );
};
