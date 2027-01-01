import React, { useEffect, useState } from "react";
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import { openExternalUpdateUrl } from "../desktop/tauriBridge";
import { useStudioStore } from "../store/studioStore";
import { StudioSwitch } from "./ui/StudioControls";

const RELEASES_URL = "https://github.com/MorsusDev/resona-studio/releases/latest";
const MACOS_QUARANTINE_CMD = 'xattr -dr com.apple.quarantine "/Applications/Resona Studio.app"';
const LINUX_APPIMAGE_CMD = "chmod +x Resona.Studio_*.AppImage && ./Resona.Studio_*.AppImage";

function formatReleaseDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function downloadButtonLabel(platform: string, version: string): string {
  if (platform === "windows") return `Download v${version} for Windows (.exe)`;
  if (platform === "macos") return `Download v${version} for macOS (.dmg)`;
  if (platform === "linux") return `Download v${version} for Linux (.AppImage)`;
  return `Download v${version}`;
}

export const UpdateModal: React.FC = () => {
  const open = useStudioStore((s) => s.updateModalOpen);
  const setOpen = useStudioStore((s) => s.setUpdateModalOpen);
  const appVersion = useStudioStore((s) => s.appVersion);
  const updateStatus = useStudioStore((s) => s.updateStatus);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const updateError = useStudioStore((s) => s.updateError);
  const autoCheckUpdates = useStudioStore((s) => s.autoCheckUpdates);
  const checkForUpdates = useStudioStore((s) => s.checkForUpdates);
  const skipUpdateVersion = useStudioStore((s) => s.skipUpdateVersion);
  const setAutoCheckUpdates = useStudioStore((s) => s.setAutoCheckUpdates);

  const [copiedMacCmd, setCopiedMacCmd] = useState(false);
  const [copiedLinuxCmd, setCopiedLinuxCmd] = useState(false);
  const [openErr, setOpenErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOpenErr(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);

  if (!open) return null;

  const currentVer = updateInfo?.current_version || appVersion || "1.3.1";
  const latestVer = updateInfo?.latest_version ?? currentVer;
  const hasUpdate = Boolean(updateInfo?.update_available);
  const releaseUrl = updateInfo?.release_url || RELEASES_URL;
  const downloadUrl = updateInfo?.download_url || null;
  const pubDateLabel = formatReleaseDate(updateInfo?.pub_date);
  const isMac = updateInfo?.platform === "macos";
  const isLinux = updateInfo?.platform === "linux";

  const handleOpenUrl = async (url: string) => {
    setOpenErr(null);
    try {
      await openExternalUpdateUrl(url);
    } catch (err) {
      setOpenErr(err instanceof Error ? err.message : "Could not open browser link.");
    }
  };

  const handleCopyMacCmd = () => {
    void navigator.clipboard.writeText(MACOS_QUARANTINE_CMD).then(() => {
      setCopiedMacCmd(true);
      window.setTimeout(() => setCopiedMacCmd(false), 1800);
    });
  };

  const handleCopyLinuxCmd = () => {
    void navigator.clipboard.writeText(LINUX_APPIMAGE_CMD).then(() => {
      setCopiedLinuxCmd(true);
      window.setTimeout(() => setCopiedLinuxCmd(false), 1800);
    });
  };

  return (
    <div
      onClick={() => setOpen(false)}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/68 backdrop-blur-[3px] p-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Resona Studio Updates"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[500px] max-w-[94vw] rounded-xl overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 h-[52px] border-b border-[var(--color-border-hairline)]">
          <div className="flex items-center gap-2 text-[14.5px] font-medium text-[var(--color-text-primary)]">
            <ArrowUpCircle className="w-4 h-4 text-[var(--tone-good)]" />
            {hasUpdate ? "Update Available" : "Resona Studio Updates"}
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill)] cursor-pointer transition-colors"
            title="Close [Esc]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {updateStatus === "checking" && (
            <div className="flex items-center gap-3 py-4 text-[13.5px] text-[var(--color-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--tone-good)]" />
              Checking GitHub Releases for a newer version...
            </div>
          )}

          {updateStatus !== "checking" && hasUpdate && updateInfo && (
            <>
              <div className="space-y-1.5">
                <p className="text-[14.5px] font-medium text-[var(--color-text-primary)]">
                  There is a new version of Resona Studio ready to install.
                </p>
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-muted)]">
                  <span className="mono-num px-2 py-0.5 rounded-sm bg-[var(--fill)] text-[var(--color-text-secondary)]">
                    v{currentVer}
                  </span>
                  <span>→</span>
                  <span className="mono-num px-2 py-0.5 rounded-sm bg-[var(--color-midi-hit)]/15 border border-[var(--color-midi-hit)]/35 text-[var(--tone-good)] font-medium">
                    v{latestVer}
                  </span>
                  {pubDateLabel && <span className="ml-1">· Released {pubDateLabel}</span>}
                </div>
              </div>

              {updateInfo.notes && (
                <div className="rounded-lg border border-[var(--color-border-hairline)] bg-[var(--fill)] p-3.5 max-h-[190px] overflow-y-auto space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--color-text-muted)]">
                    What&apos;s New
                  </div>
                  <div className="text-[12.5px] text-[var(--color-text-secondary)] whitespace-pre-line leading-relaxed">
                    {updateInfo.notes}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1">
                {downloadUrl ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleOpenUrl(downloadUrl)}
                      className="w-full inline-flex items-center justify-center gap-2 h-[38px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13.5px] font-semibold cursor-pointer transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      {downloadButtonLabel(updateInfo.platform, latestVer)}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenUrl(releaseUrl)}
                      className="key surface-raised w-full inline-flex items-center justify-center gap-2 h-[34px] px-4 rounded-md hover:bg-[var(--fill-hover)] text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      View Release Notes on GitHub
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleOpenUrl(releaseUrl)}
                    className="w-full inline-flex items-center justify-center gap-2 h-[38px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13.5px] font-semibold cursor-pointer transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Update on GitHub Releases (v{latestVer})
                  </button>
                )}
              </div>

              <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                Your library, recordings, models, and SoundFonts in{" "}
                <span className="mono-num text-[var(--color-text-secondary)]">~/.resona-studio</span> stay intact when updating.
              </p>

              {isMac && (
                <div className="rounded-lg border border-[var(--color-border-hairline)] bg-[var(--fill)] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                      <Terminal className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
                      macOS Gatekeeper Note
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyMacCmd}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rh-bright)] hover:underline cursor-pointer"
                    >
                      {copiedMacCmd ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedMacCmd ? "Copied" : "Copy command"}
                    </button>
                  </div>
                  <code className="block mono-num text-[11px] text-[var(--color-text-muted)] bg-[var(--well)] rounded-sm px-2.5 py-1.5 break-all">
                    {MACOS_QUARANTINE_CMD}
                  </code>
                </div>
              )}

              {isLinux && (
                <div className="rounded-lg border border-[var(--color-border-hairline)] bg-[var(--fill)] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                      <Terminal className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
                      Linux AppImage Launch Note
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyLinuxCmd}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rh-bright)] hover:underline cursor-pointer"
                    >
                      {copiedLinuxCmd ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedLinuxCmd ? "Copied" : "Copy command"}
                    </button>
                  </div>
                  <code className="block mono-num text-[11px] text-[var(--color-text-muted)] bg-[var(--well)] rounded-sm px-2.5 py-1.5 break-all">
                    {LINUX_APPIMAGE_CMD}
                  </code>
                </div>
              )}
            </>
          )}

          {updateStatus !== "checking" && !hasUpdate && updateStatus !== "error" && (
            <div className="space-y-3 py-1">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-[var(--tone-good)] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                    You&apos;re on the latest version.
                  </p>
                  <p className="text-[12.5px] text-[var(--color-text-muted)]">
                    Resona Studio <span className="mono-num text-[var(--color-text-secondary)]">v{currentVer}</span> is up to date.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void checkForUpdates({ manual: true })}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-primary)] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Check Again
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenUrl(RELEASES_URL)}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  GitHub Releases
                </button>
              </div>
            </div>
          )}

          {updateStatus === "error" && (
            <div className="space-y-3 py-1">
              <p className="text-[13.5px] text-[var(--color-text-primary)]">
                Could not check for updates right now.
              </p>
              {updateError && (
                <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">{updateError}</p>
              )}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void checkForUpdates({ manual: true })}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-primary)] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenUrl(RELEASES_URL)}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open GitHub Releases
                </button>
              </div>
            </div>
          )}

          {openErr && <p className="text-[12px] text-[var(--tone-bad)]">{openErr}</p>}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-[var(--color-border-hairline)] bg-[var(--fill)]">
          <StudioSwitch
            label="Check on startup"
            checked={autoCheckUpdates}
            onChange={setAutoCheckUpdates}
          />
          <div className="flex items-center gap-2 shrink-0">
            {hasUpdate && (
              <button
                type="button"
                onClick={() => skipUpdateVersion(latestVer)}
                className="px-2.5 h-[30px] rounded-sm text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill)] cursor-pointer transition-colors"
              >
                Skip v{latestVer}
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="key surface-raised px-3 h-[30px] rounded-sm text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
            >
              {hasUpdate ? "Remind Later" : "Close"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
