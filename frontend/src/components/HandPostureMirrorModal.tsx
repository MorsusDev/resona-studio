/**
 * Optional 100% Local Webcam Hand-Posture & Overhead Alignment Mirror:
 * - Zero cloud uploads; stream stays exclusively inside local memory
 * - Provides adjustable wrist-height guide line, mirror flip, and 88-key overhead grid
 */

import React, { useEffect, useRef, useState } from "react";
import { Camera, FlipHorizontal2, Grid, X } from "lucide-react";
import { useStudioStore } from "../store/studioStore";
import { StudioSlider, StudioSwitch } from "./ui/StudioControls";

export const HandPostureMirrorModal: React.FC = () => {
  const open = useStudioStore((s) => s.handMirrorOpen);
  const setOpen = useStudioStore((s) => s.setHandMirrorOpen);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [mirrorX, setMirrorX] = useState(true);
  const [showKeyGrid, setShowKeyGrid] = useState(true);
  const [wristGuidePct, setWristGuidePct] = useState(62);

  useEffect(() => {
    if (!open) return;
    let activeStream: MediaStream | null = null;
    setError(null);
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then((stream) => {
        activeStream = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      })
      .catch((err) => {
        setError(
          err instanceof Error && err.name === "NotAllowedError"
            ? "Camera access was denied. Enable webcam permission to use the Hand Posture Mirror."
            : "No local webcam detected."
        );
      });

    return () => {
      activeStream?.getTracks().forEach((t) => t.stop());
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      onClick={() => setOpen(false)}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/68 backdrop-blur-[3px] p-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[760px] max-w-[94vw] rounded-xl overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-5 h-[52px] border-b border-[var(--color-border-hairline)]">
          <div className="flex items-center gap-2 text-[14.5px] font-medium text-[var(--color-text-primary)]">
            <Camera className="w-4 h-4 text-[var(--color-rh-bright)]" />
            Hand Posture &amp; Overhead Technique Mirror
            <span className="text-[11px] px-2 py-0.5 rounded-sm bg-[var(--fill)] text-[var(--color-text-muted)]">
              100% Local
            </span>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <div className="relative w-full aspect-video rounded-lg bg-[var(--stage-bg)] border border-[var(--color-border-hairline)] overflow-hidden flex items-center justify-center">
            {error ? (
              <p className="text-[13px] text-[var(--tone-bad)] px-6 text-center">{error}</p>
            ) : (
              <>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                  style={{ transform: mirrorX ? "scaleX(-1)" : undefined }}
                />

                {/* Adjustable Wrist-Level Technique Guide */}
                <div
                  style={{ top: `${wristGuidePct}%` }}
                  className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[var(--color-midi-hit)]/80"
                >
                  <span className="absolute right-2 -top-5 px-1.5 py-0.5 rounded-sm bg-black/65 text-[var(--tone-good)] text-[10.5px] mono-num">
                    Wrist Level Guide
                  </span>
                </div>

                {/* Overhead 88-Key Alignment Reference Grid */}
                {showKeyGrid && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[18%] bg-[var(--well)] border-t border-[var(--color-border-strong)] flex">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className="flex-1 border-r border-[var(--color-border-strong)] last:border-r-0 relative">
                        <span className="absolute bottom-1 left-1 text-[10px] mono-num text-[var(--color-text-secondary)]">
                          C{i + 1}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
            <button
              type="button"
              onClick={() => setMirrorX((v) => !v)}
              className={`inline-flex items-center justify-center gap-1.5 h-[32px] rounded-md text-[12.5px] font-medium cursor-pointer ${
                mirrorX ? "key bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "key surface-recessed text-[var(--color-text-muted)]"
              }`}
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" />
              Mirror Flip
            </button>

            <StudioSwitch
              label="Octave Grid"
              checked={showKeyGrid}
              onChange={setShowKeyGrid}
            />

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11.5px] text-[var(--color-text-muted)]">
                <span className="inline-flex items-center gap-1">
                  <Grid className="w-3 h-3" /> Wrist Guide
                </span>
                <span className="mono-num">{wristGuidePct}%</span>
              </div>
              <StudioSlider
                min={20}
                max={85}
                step={1}
                defaultValue={62}
                value={wristGuidePct}
                onChange={setWristGuidePct}
                className="w-full"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
