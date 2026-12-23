/**
 * LAN Tablet / iPad Music-Stand Companion & OBS Transparent Overlay Hub Modal:
 * - Opt-in Wi-Fi LAN companion toggle with 4-digit PIN & inline SVG quick-connect card
 * - 1-click Copy URL & Live Preview for OBS Transparent Browser Source (`/overlay`)
 */

import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw, Tablet, Tv, Wifi, X } from "lucide-react";
import { api, type CompanionStatus } from "../api/client";
import { useStudioStore } from "../store/studioStore";
import { StudioSwitch } from "./ui/StudioControls";

/** Compact visual matrix badge representing the companion URL + PIN cleanly offline. */
const CompanionVisualBadge: React.FC<{ url: string; pin: string }> = ({ url, pin }) => {
  // Deterministic visual 11x11 pattern seeded from URL+PIN with standard finder corners
  const cells: boolean[][] = Array.from({ length: 11 }, () => Array(11).fill(false));
  const drawFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        cells[r0 + r][c0 + c] = r === 0 || r === 2 || c === 0 || c === 2 || (r === 1 && c === 1);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, 8);
  drawFinder(8, 0);
  let hash = 2166136261;
  const seed = `${url}#${pin}`;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let r = 0; r < 11; r++) {
    for (let c = 0; c < 11; c++) {
      const inFinder = (r < 4 && c < 4) || (r < 4 && c > 6) || (r > 6 && c < 4);
      if (inFinder) continue;
      hash = Math.imul(hash ^ (r * 31 + c * 17), 16777619);
      cells[r][c] = ((hash >>> 3) & 1) === 1;
    }
  }
  return (
    <div className="p-2 rounded-lg bg-white inline-flex flex-col items-center gap-1 shrink-0">
      <svg viewBox="0 0 11 11" className="w-[82px] h-[82px]" shapeRendering="crispEdges">
        {cells.map((row, r) =>
          row.map((on, c) =>
            on ? <rect key={`${r}_${c}`} x={c} y={r} width={1} height={1} fill="#141416" /> : null
          )
        )}
      </svg>
      <span className="mono-num text-[10px] font-bold text-[#141416] tracking-[0.2em]">PIN {pin}</span>
    </div>
  );
};

export const CompanionModal: React.FC = () => {
  const open = useStudioStore((s) => s.companionModalOpen);
  const setOpen = useStudioStore((s) => s.setCompanionModalOpen);

  const [status, setStatus] = useState<CompanionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const refresh = async () => {
    const st = await api.getCompanionStatus().catch(() => null);
    if (st) setStatus(st);
  };

  useEffect(() => {
    if (!open) return;
    void refresh();
    const id = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(id);
  }, [open]);

  if (!open) return null;

  const handleToggle = async (enabled: boolean, regen = false) => {
    setBusy(true);
    try {
      const st = await api.toggleCompanion(enabled, regen);
      setStatus(st);
    } finally {
      setBusy(false);
    }
  };

  const copyText = (key: string, txt: string) => {
    void navigator.clipboard.writeText(txt).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    });
  };

  const overlayBase =
    window.location.protocol.startsWith("http") &&
    !window.location.hostname.includes("tauri") &&
    window.location.port !== "5173"
      ? window.location.origin
      : status?.overlay_url
      ? new URL(status.overlay_url).origin
      : "http://127.0.0.1:8742";
  const obsUrl = `${overlayBase}/?mode=overlay`;
  const tabletUrlWithPin = status?.companion_url ? `${status.companion_url}&pin=${status.pin}` : "";

  return (
    <div
      onClick={() => setOpen(false)}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/68 backdrop-blur-[3px] p-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[560px] max-w-[94vw] rounded-xl overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-5 h-[52px] border-b border-[var(--color-border-hairline)]">
          <div className="flex items-center gap-2 text-[14.5px] font-medium text-[var(--color-text-primary)]">
            <Wifi className="w-4 h-4 text-[var(--color-rh)]" />
            Music Stand Companion &amp; OBS Overlay
          </div>
          <button
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-white hover:bg-[var(--color-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* 1. Wireless iPad / Tablet Music Stand */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--color-text-primary)]">
                <Tablet className="w-4 h-4 text-[var(--color-lh)]" />
                Wireless Tablet / iPad Music Stand
              </div>
              {status && status.tablet_count > 0 && (
                <span className="mono-num text-[11.5px] px-2 py-0.5 rounded bg-[var(--color-midi-hit)]/18 text-[var(--color-midi-hit)]">
                  {status.tablet_count} connected
                </span>
              )}
            </div>

            <StudioSwitch
              label="Enable Local Wi-Fi Music Stand (Port 8743)"
              description="Opens a PIN-protected live sheet music & remote transport page on your home Wi-Fi"
              checked={Boolean(status?.enabled)}
              disabled={busy}
              onChange={(v) => void handleToggle(v)}
            />

            {status?.enabled && status.companion_url && (
              <div className="surface-recessed rounded-lg p-3.5 flex items-center gap-4">
                <CompanionVisualBadge url={tabletUrlWithPin} pin={status.pin} />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="text-[12px] text-[var(--color-text-muted)]">
                    Open on your iPad / Android tablet (same Wi-Fi):
                  </div>
                  <div className="mono-num text-[12.5px] text-[var(--color-text-primary)] truncate bg-[var(--color-bg-canvas)] px-2.5 py-1.5 rounded border border-[var(--color-border-hairline)]">
                    {status.companion_url}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="mono-num text-[13px] font-semibold text-[var(--color-lh)]">
                      PIN: {status.pin}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("tablet", tabletUrlWithPin)}
                      className="surface-raised inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer"
                    >
                      {copiedKey === "tablet" ? <Check className="w-3 h-3 text-[#48b884]" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === "tablet" ? "Copied" : "Copy Link"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggle(true, true)}
                      className="surface-recessed inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
                      title="Generate new 4-digit PIN"
                    >
                      <RefreshCw className="w-3 h-3" />
                      New PIN
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="h-px bg-[var(--color-border-hairline)]" />

          {/* 2. OBS Studio Transparent Browser Source Overlay */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--color-text-primary)]">
                <Tv className="w-4 h-4 text-[var(--color-rh)]" />
                OBS Studio Transparent Visualizer
              </div>
              {status && status.overlay_count > 0 && (
                <span className="mono-num text-[11.5px] text-[var(--color-midi-hit)]">
                  {status.overlay_count} active
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-[var(--color-text-muted)] leading-snug">
              Add a <strong>Browser Source</strong> in OBS Studio pointing to the local URL below for alpha-transparent
              falling notes, glowing keys, and live chord banners (append <code className="mono-num">&amp;bg=green</code>{" "}
              for chroma key).
            </p>
            <div className="flex items-center gap-2">
              <div className="flex-1 mono-num text-[12.5px] text-[var(--color-text-primary)] truncate bg-[var(--color-bg-canvas)] px-2.5 py-2 rounded border border-[var(--color-border-hairline)]">
                {obsUrl}
              </div>
              <button
                type="button"
                onClick={() => copyText("obs", obsUrl)}
                className="surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer shrink-0"
              >
                {copiedKey === "obs" ? <Check className="w-3.5 h-3.5 text-[#48b884]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === "obs" ? "Copied" : "Copy"}
              </button>
              <a
                href={`${obsUrl}&bg=dark`}
                target="_blank"
                rel="noreferrer"
                className="surface-recessed inline-flex items-center gap-1 h-[34px] px-2.5 rounded-md text-[12px] text-[var(--color-text-secondary)] hover:text-white shrink-0"
                title="Preview overlay in a new window"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Preview
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
