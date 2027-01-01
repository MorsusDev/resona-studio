/** Settings for turning audio into notes, plus the optional local add-ons. */

import React from "react";
import { ArrowUpCircle, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import type { StemModelId } from "../api/client";
import { openExternalUpdateUrl } from "../desktop/tauriBridge";
import { useStudioStore } from "../store/studioStore";
import { StudioSelect, StudioSlider, StudioSwitch } from "./ui/StudioControls";

export const TranscriptionPanel: React.FC = () => {
  const system = useStudioStore((s) => s.system);
  const plugins = useStudioStore((s) => s.plugins);
  const installPlugin = useStudioStore((s) => s.installPlugin);
  const appVersion = useStudioStore((s) => s.appVersion);
  const updateStatus = useStudioStore((s) => s.updateStatus);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const checkForUpdates = useStudioStore((s) => s.checkForUpdates);
  const setUpdateModalOpen = useStudioStore((s) => s.setUpdateModalOpen);
  const currentSong = useStudioStore((s) => s.currentSong);
  const transcribeOpts = useStudioStore((s) => s.transcribeOpts);
  const setTranscribeOpts = useStudioStore((s) => s.setTranscribeOpts);
  const busyMessage = useStudioStore((s) => s.busyMessage);
  const applyPedalSustainToCurrentSong = useStudioStore((s) => s.applyPedalSustainToCurrentSong);
  const stemPlugin = plugins.find((p) => p.id === "stem_separator");

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-5">
      <div>
        <div className="text-[17px] font-semibold text-[var(--color-text-primary)]">Transcription</div>
        <p className="text-[13px] text-[var(--color-text-muted)] mt-1 leading-relaxed">
          Used the next time you import audio. Runs on {system?.gpu_name ?? "your CPU"}.
        </p>
      </div>

      <div className="space-y-2">
        <span className="block text-[13px] text-[var(--color-text-secondary)]">Transcription Mode</span>
        <div className="surface-recessed grid grid-cols-2 p-[3px] rounded-full">
          <button
            onClick={() => setTranscribeOpts({ tta: false })}
            className={`py-2 rounded-full text-[13px] font-medium cursor-pointer transition-colors ${
              !transcribeOpts.tta ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
            }`}
          >
            Fast (1-pass)
          </button>
          <button
            onClick={() => setTranscribeOpts({ tta: true })}
            className={`py-2 rounded-full text-[13px] font-medium cursor-pointer transition-colors ${
              transcribeOpts.tta ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
            }`}
          >
            Studio (3× TTA)
          </button>
        </div>
        <p className="text-[12.5px] text-[var(--color-text-muted)] leading-snug">
          {transcribeOpts.tta
            ? "Listens three times and combines the results. About three times slower, but more careful."
            : "Listens once. The quickest way to get a score."}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex justify-between text-[13.5px]">
          <span className="text-[var(--color-text-secondary)]">Note Sensitivity</span>
          <span className="mono-num text-[var(--color-text-primary)]">
            {transcribeOpts.note_bias >= 0 ? `+${transcribeOpts.note_bias.toFixed(1)}` : transcribeOpts.note_bias.toFixed(1)}
          </span>
        </div>
        <StudioSlider
          min={-1.0}
          max={3.0}
          step={0.1}
          defaultValue={1.2}
          value={transcribeOpts.note_bias}
          onChange={(v) => setTranscribeOpts({ note_bias: v })}
          className="w-full"
          title="The default is +1.2"
        />
        <p className="text-[12.5px] text-[var(--color-text-muted)] leading-snug">
          Higher finds more quiet notes, but can add wrong ones. Lower keeps only the clear ones.
        </p>
      </div>

      <StudioSwitch
        label="Rubato Beat-Track"
        description="Tracks real pianist tempo changes for cleaner barlines"
        checked={transcribeOpts.rubato_beat_track}
        onChange={(v) => setTranscribeOpts({ rubato_beat_track: v })}
      />

      <div className="space-y-2.5">
        <StudioSwitch
          label="Isolate Piano from Full Mix"
          description="Separates piano out of pop, anime, or band tracks before transcribing"
          checked={transcribeOpts.isolate_piano}
          onChange={(v) => setTranscribeOpts({ isolate_piano: v })}
        />

        {transcribeOpts.isolate_piano && (
          <div className="space-y-2 pl-2.5 border-l border-[var(--color-border-hairline)]">
            <div className="space-y-1.5">
              <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Stem Model</span>
              <StudioSelect<StemModelId>
                value={transcribeOpts.stem_model}
                className="w-full"
                options={[
                  { value: "bs_roformer_sw", label: "BS-RoFormer SW (Best)" },
                  { value: "htdemucs_6s", label: "HTDemucs 6s (Fast)" },
                ]}
                onChange={(v) => setTranscribeOpts({ stem_model: v })}
              />
            </div>
            {stemPlugin && stemPlugin.status !== "ready" && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-lh)]/35 bg-[var(--color-lh)]/10 px-2.5 py-2">
                <span className="text-[11.5px] text-[var(--color-text-primary)] leading-snug">
                  Add-on required (~350 MB)
                </span>
                <button
                  type="button"
                  disabled={stemPlugin.install_status === "installing"}
                  onClick={() => void installPlugin("stem_separator")}
                  className="key key-sm surface-raised inline-flex items-center gap-1 px-2 py-1 rounded-sm text-[11px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {stemPlugin.install_status === "installing" ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  {stemPlugin.install_status === "installing" ? "Installing" : "Install"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <StudioSwitch
          label="Extend Notes by Pedal"
          description="Extends note durations using predicted CC64 sustain"
          checked={transcribeOpts.extend_pedal}
          onChange={(v) => setTranscribeOpts({ extend_pedal: v })}
        />
        {currentSong &&
          (currentSong.pedals?.length ?? 0) > 0 &&
          !currentSong.settings?.extend_pedal && (
            <button
              type="button"
              disabled={Boolean(busyMessage)}
              onClick={() => void applyPedalSustainToCurrentSong()}
              className="key key-sm surface-raised w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
            >
              Apply Sustain Pedal to Current Song
            </button>
          )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-[13.5px] text-[var(--color-text-secondary)]">Device</span>
        <StudioSelect<"cuda" | "cpu">
          value={transcribeOpts.device}
          className="w-[146px]"
          options={
            system?.cuda_available
              ? [
                  { value: "cuda", label: system.gpu_backend === "rocm" ? "AMD GPU" : "NVIDIA GPU" },
                  { value: "cpu", label: "CPU" },
                ]
              : [{ value: "cpu", label: "CPU" }]
          }
          onChange={(v) => setTranscribeOpts({ device: v })}
        />
      </div>

      {plugins.length > 0 && (
        <>
          <div className="h-px bg-[var(--color-border-hairline)]" />
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--color-text-muted)]">
                Local Add-Ons
              </span>
              <span className="text-[11.5px] text-[var(--color-text-muted)]">100% offline</span>
            </div>
            <div className="space-y-2">
              {plugins.map((p) => {
                const installing = p.install_status === "installing";
                const dotColor =
                  p.status === "ready"
                    ? "bg-[var(--color-midi-hit)]"
                    : p.status === "needs_ffmpeg"
                    ? "bg-[var(--color-midi-miss)]"
                    : "bg-[var(--color-lh)]";
                const statusLabel =
                  installing
                    ? "Installing"
                    : p.status === "ready"
                    ? "Ready"
                    : p.status === "needs_ffmpeg"
                    ? "Needs FFmpeg"
                    : "Optional";
                return (
                  <div
                    key={p.id}
                    className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--fill)] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
                        <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
                          {p.name}
                        </span>
                      </div>
                      <span className="mono-num text-[11px] text-[var(--color-text-muted)] shrink-0">
                        {p.size_label}
                      </span>
                    </div>
                    <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                      {p.install_message || p.detail}
                    </p>
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[11px] text-[var(--color-text-secondary)]">{statusLabel}</span>
                      <div className="flex items-center gap-1.5">
                        {p.status === "needs_ffmpeg" && p.help_url && (
                          <a
                            href={p.help_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rh-bright)] hover:underline"
                          >
                            Get FFmpeg <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {p.setup_guide_url && (
                          <button
                            type="button"
                            onClick={() => void openExternalUpdateUrl(p.setup_guide_url!)}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rh-bright)] hover:underline cursor-pointer"
                          >
                            Setup steps <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                        {p.can_install && (
                          <button
                            disabled={installing}
                            onClick={() => void installPlugin(p.id)}
                            className="key key-sm surface-raised inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
                          >
                            {installing ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Download className="w-3 h-3" />
                            )}
                            {installing ? "Installing..." : "Install"}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      <div className="h-px bg-[var(--color-border-hairline)]" />
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="mono-num text-[11.5px] text-[var(--color-text-muted)]">
          Resona Studio {appVersion ? `v${appVersion}` : ""}
        </span>
        {updateInfo?.update_available ? (
          <button
            type="button"
            onClick={() => setUpdateModalOpen(true)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-sm bg-[var(--color-midi-hit)]/14 hover:bg-[var(--color-midi-hit)]/22 border border-[var(--color-midi-hit)]/35 text-[var(--tone-good)] text-[11.5px] font-medium cursor-pointer transition-colors"
          >
            <ArrowUpCircle className="w-3 h-3" />
            Update v{updateInfo.latest_version}
          </button>
        ) : (
          <button
            type="button"
            disabled={updateStatus === "checking"}
            onClick={() => void checkForUpdates({ manual: true })}
            className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] disabled:opacity-50 cursor-pointer transition-colors"
          >
            {updateStatus === "checking" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            {updateStatus === "checking" ? "Checking..." : "Check for updates"}
          </button>
        )}
      </div>
    </div>
  );
};
