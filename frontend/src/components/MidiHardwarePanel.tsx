import React, { useEffect, useState } from "react";
import { Activity, Cpu, Keyboard, Lightbulb, Mic, RefreshCw, Sliders, Volume2 } from "lucide-react";
import { calibrateA4FromMicrophone } from "../audio/a4Tuner";
import { pianoEngine, type LatencyDiagnostics } from "../audio/pianoEngine";
import {
  isTauriDesktop,
  listNativeAudioDevices,
  listNativeMidiDescriptors,
  startNativeAudio,
  stopNativeAudio,
  testWledStrip,
  type MidiDeviceDescriptor,
} from "../desktop/tauriBridge";
import {
  centsToA4Hz,
  HAND_PALETTES,
  isVirtualLoopbackMidiPort,
  KEYBOARD_PRESETS,
  type AudioLatencyMode,
  type HalfPedalCurveId,
  type KeyboardRangePreset,
  type MidiOutputMode,
  type VelocityCurveId,
} from "../midi/midiSettings";
import { midiToName, type NoteNamingSystem } from "../midi/theory";
import { webMidiHub } from "../midi/webMidi";
import { useStudioStore } from "../store/studioStore";
import { StudioSelect, StudioSlider, StudioSwitch } from "./ui/StudioControls";

export const MidiHardwarePanel: React.FC = () => {
  const midiDevices = useStudioStore((s) => s.midiDevices);
  const midiOutputDevices = useStudioStore((s) => s.midiOutputDevices);
  const liveSustainValue = useStudioStore((s) => s.liveSustainValue);
  const hardware = useStudioStore((s) => s.hardware);
  const learningRangeStage = useStudioStore((s) => s.learningRangeStage);
  const nativeAudioStatus = useStudioStore((s) => s.nativeAudioStatus);

  const updateHardware = useStudioStore((s) => s.updateHardware);
  const applyKeyboardPreset = useStudioStore((s) => s.applyKeyboardPreset);
  const startLearnKeyboardRange = useStudioStore((s) => s.startLearnKeyboardRange);
  const cancelLearnKeyboardRange = useStudioStore((s) => s.cancelLearnKeyboardRange);
  const refreshNativeAudioStatus = useStudioStore((s) => s.refreshNativeAudioStatus);

  const inDesktop = isTauriDesktop();
  const [latency, setLatency] = useState<LatencyDiagnostics>(() => pianoEngine.getLatencyDiagnostics());
  const [audioDevices, setAudioDevices] = useState<string[]>([]);
  const [midiDescriptors, setMidiDescriptors] = useState<MidiDeviceDescriptor[]>([]);
  const [nativeAudioError, setNativeAudioError] = useState<string | null>(null);
  const [nativeAudioBusy, setNativeAudioBusy] = useState(false);
  const [wledNotice, setWledNotice] = useState<string | null>(null);
  const [calibratingA4, setCalibratingA4] = useState(false);

  useEffect(() => {
    if (!inDesktop) return;
    void listNativeAudioDevices().then(setAudioDevices);
    void listNativeMidiDescriptors().then(setMidiDescriptors);
    void refreshNativeAudioStatus();
  }, [inDesktop, midiDevices.length]);

  const handleToggleNativeAudio = async (enable: boolean) => {
    setNativeAudioError(null);
    setNativeAudioBusy(true);
    try {
      if (enable) {
        await startNativeAudio(
          hardware.nativeAudioSf2Path.trim() || null,
          hardware.nativeAudioDevice
        );
        await updateHardware({ nativeAudioEnabled: true });
      } else {
        await stopNativeAudio();
        await updateHardware({ nativeAudioEnabled: false });
      }
      await refreshNativeAudioStatus();
    } catch (err) {
      setNativeAudioError(err instanceof Error ? err.message : String(err));
    } finally {
      setNativeAudioBusy(false);
    }
  };
  const [a4Progress, setA4Progress] = useState(0);
  const [a4LiveHz, setA4LiveHz] = useState<number | null>(null);
  const [a4Error, setA4Error] = useState<string | null>(null);

  const handleCalibrateA4 = async () => {
    if (calibratingA4) return;
    setCalibratingA4(true);
    setA4Progress(0);
    setA4LiveHz(null);
    setA4Error(null);
    try {
      const res = await calibrateA4FromMicrophone(2800, (pct, hz) => {
        setA4Progress(pct);
        if (hz !== null) setA4LiveHz(hz);
      });
      await updateHardware({ a4TuningCents: res.cents });
    } catch (err) {
      setA4Error(err instanceof Error ? err.message : "Calibration failed.");
    } finally {
      setCalibratingA4(false);
    }
  };

  useEffect(() => {
    const refresh = () => setLatency(pianoEngine.getLatencyDiagnostics());
    refresh();
    const id = window.setInterval(refresh, 700);
    return () => window.clearInterval(id);
  }, [hardware.liveBypassLimiter, hardware.latencyMode]);

  const allInputPorts = inDesktop
    ? midiDescriptors.filter((d) => d.direction === "in").map((d) => d.name)
    : webMidiHub.listInputs();
  const selectableInputPorts = Array.from(new Set([...allInputPorts, ...midiDevices]));

  const handleRescan = () => {
    window.dispatchEvent(new CustomEvent("resona:midi-rescan"));
    if (inDesktop) {
      void listNativeMidiDescriptors().then(setMidiDescriptors);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-5">
      {/* Connected Devices & Live Latency Check */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[14.5px] font-medium text-[var(--color-text-primary)]">
            <Keyboard className="w-4 h-4 text-[var(--color-text-secondary)]" />
            MIDI Keyboard
          </div>
          <button
            type="button"
            onClick={handleRescan}
            className="surface-raised inline-flex items-center gap-1 px-2 py-1 rounded text-[11.5px] text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
            title="Rescan USB / Bluetooth MIDI ports"
          >
            <RefreshCw className="w-3 h-3" />
            Rescan
          </button>
        </div>

        <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--color-bg-canvas)]/80 px-2.5 py-2 space-y-1">
          {midiDevices.length > 0 ? (
            midiDevices.map((name, idx) => {
              const desc = midiDescriptors.find((d) => d.direction === "in" && d.name === name);
              const badge =
                desc?.transport === "ble"
                  ? "BLE"
                  : desc?.transport === "midi2"
                  ? "MIDI 2.0"
                  : desc?.transport === "virtual"
                  ? "VIRT"
                  : "USB";
              return (
                <div key={`${name}_${idx}`} className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--color-text-primary)]">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-[var(--color-midi-hit)] shrink-0" />
                    <span className="truncate">{name}</span>
                  </div>
                  <span className="mono-num text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-[var(--color-text-muted)] shrink-0">
                    {badge}
                  </span>
                </div>
              );
            })
          ) : (
            <p className="text-[12px] text-[var(--color-text-muted)]">
              No MIDI input detected. Plug in a USB/BLE piano and click Rescan.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Input Port</span>
          <StudioSelect<string>
            value={hardware.midiInputPort ?? ""}
            className="w-full"
            options={[
              { value: "", label: "Auto (Hardware Only — skips IAC / Loopback)" },
              ...selectableInputPorts.map((d) => ({
                value: d,
                label: d === hardware.midiOutputPort ? `${d} (Active Output)` : d,
              })),
            ]}
            onChange={(v) => void updateHardware({ midiInputPort: v || null })}
          />
        </div>

        {/* Live Key -> Speaker Latency Telemetry */}
        <div className="rounded-md border border-[var(--color-border-hairline)] bg-[var(--color-bg-canvas)]/70 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <Activity className="w-3.5 h-3.5 text-[var(--color-rh)]" />
              Est. Key → Speaker
            </span>
            <span className="mono-num text-[12.5px] font-semibold text-[var(--color-text-primary)]">
              ~{latency.totalEstimatedMs.toFixed(1)} ms
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1 text-[10.5px] text-[var(--color-text-muted)] mono-num">
            <span>MIDI {latency.midiHandlerMs.toFixed(1)}ms</span>
            <span>DSP {latency.limiterDelayMs.toFixed(0)}ms</span>
            <span>OS {(latency.audioBaseMs + latency.audioOutputMs).toFixed(1)}ms</span>
          </div>
        </div>
      </div>

      {/* Low-Latency Live Audio */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
          <Volume2 className="w-3.5 h-3.5" />
          Low-Latency Audio
        </div>
        <StudioSwitch
          label="Zero-Delay Live Path"
          description="Bypasses 6 ms compressor look-ahead via soft-clip saturation"
          checked={hardware.liveBypassLimiter}
          onChange={(v) => void updateHardware({ liveBypassLimiter: v })}
        />
        <div className="flex items-center justify-between gap-2 text-[13px]">
          <span className="text-[var(--color-text-secondary)]">Audio Buffer</span>
          <div className="surface-recessed flex p-[2px] rounded-md">
            {(
              [
                { id: "interactive", label: "Low Lat" },
                { id: "balanced", label: "Balanced" },
              ] as ReadonlyArray<{ id: AudioLatencyMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => void updateHardware({ latencyMode: m.id })}
                className={`px-2 py-0.5 rounded-[4px] text-[12px] cursor-pointer transition-colors ${
                  hardware.latencyMode === m.id
                    ? "bg-[#2c2c32] text-white font-medium"
                    : "text-[var(--color-text-muted)]"
                }`}
                title="Applies on next app restart if audio context is already active"
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="h-px bg-[var(--color-border-hairline)]" />

      {/* MIDI-Out: Digital Piano Speakers, Pianoteq, or Lighted Keys */}
      <div className="space-y-3">
        <div className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
          MIDI Out & Piano Routing
        </div>
        <div className="space-y-1.5">
          <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Output Port</span>
          <StudioSelect<string>
            value={hardware.midiOutputPort ?? ""}
            className="w-full"
            options={[
              { value: "", label: "None (Internal Synth Only)" },
              ...midiOutputDevices.map((d) => ({ value: d, label: d })),
            ]}
            onChange={(v) => void updateHardware({ midiOutputPort: v || null })}
          />
        </div>

        <div className="space-y-1.5">
          <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Output Mode</span>
          <StudioSelect<MidiOutputMode>
            value={hardware.midiOutputMode}
            disabled={!hardware.midiOutputPort}
            className="w-full"
            options={[
              { value: "off", label: "Off" },
              { value: "playback", label: "Playback → Piano / Pianoteq" },
              { value: "guide_lights", label: "Lighted Keyboard Guide LEDs" },
            ]}
            onChange={(v) => void updateHardware({ midiOutputMode: v })}
          />
        </div>

        <StudioSwitch
          label="Mute Internal Piano"
          description="Silences Resona's built-in SoundFont when routing Playback to Pianoteq or an external piano"
          checked={hardware.muteInternalOnMidiOut}
          disabled={!hardware.midiOutputPort || hardware.midiOutputMode !== "playback"}
          onChange={(v) => void updateHardware({ muteInternalOnMidiOut: v })}
        />

        <StudioSwitch
          label="Forward Live Keys to MIDI Out (Thru)"
          description={
            hardware.midiInputPort && hardware.midiInputPort === hardware.midiOutputPort
              ? "Disabled when Input and Output use the same port (prevents MIDI feedback)"
              : "Sends your live playing & sustain pedal to Pianoteq / external synth via MIDI Out (leave Off if Pianoteq already listens to your keyboard directly)"
          }
          checked={hardware.midiThruToOutput}
          disabled={
            !hardware.midiOutputPort ||
            hardware.midiOutputMode !== "playback" ||
            (Boolean(hardware.midiInputPort) && hardware.midiInputPort === hardware.midiOutputPort)
          }
          onChange={(v) => void updateHardware({ midiThruToOutput: v })}
        />

        <StudioSwitch
          label="Local Control Off (CC122)"
          description={
            isVirtualLoopbackMidiPort(hardware.midiOutputPort)
              ? "Disabled on virtual loopback ports (IAC / loopMIDI) to prevent MIDI feedback"
              : "Mutes your piano's built-in speakers while playing Resona's synth (auto-restores on exit)"
          }
          checked={hardware.localControlOff}
          disabled={!hardware.midiOutputPort || isVirtualLoopbackMidiPort(hardware.midiOutputPort)}
          onChange={(v) => void updateHardware({ localControlOff: v })}
        />
      </div>

      <div className="h-px bg-[var(--color-border-hairline)]" />

      {/* Compact Keyboard Range (61 / 73 / 88) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
            Keyboard Range
          </span>
          <span className="mono-num text-[12px] text-[var(--color-text-secondary)]">
            {midiToName(hardware.keyboardRangeLow, hardware.noteNaming)}–
            {midiToName(hardware.keyboardRangeHigh, hardware.noteNaming)}
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1">
          {(["88", "73", "61", "49"] as Array<Exclude<KeyboardRangePreset, "custom">>).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => void applyKeyboardPreset(preset)}
              className={`py-1 rounded text-[12px] mono-num cursor-pointer transition-colors ${
                hardware.keyboardPreset === preset
                  ? "bg-[#eceae4] text-[#141416] font-semibold"
                  : "surface-recessed text-[var(--color-text-secondary)] hover:text-white"
              }`}
              title={KEYBOARD_PRESETS[preset].label}
            >
              {preset}k
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => (learningRangeStage === "idle" ? startLearnKeyboardRange() : cancelLearnKeyboardRange())}
          className={`w-full h-[30px] rounded-md text-[12.5px] font-medium cursor-pointer transition-colors ${
            learningRangeStage !== "idle"
              ? "bg-[var(--color-midi-hit)]/22 text-[var(--color-midi-hit)] border border-[var(--color-midi-hit)]/40"
              : "surface-raised text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)]"
          }`}
        >
          {learningRangeStage === "low"
            ? "Press LOWEST key (click to cancel)"
            : learningRangeStage === "high"
            ? "Press HIGHEST key (click to cancel)"
            : "Learn Range from Keyboard"}
        </button>

        <StudioSwitch
          label="Octave-In Out-of-Range"
          description="Folds notes outside your keyboard range by octaves in Wait Mode"
          checked={hardware.octaveInOutOfRange}
          onChange={(v) => void updateHardware({ octaveInOutOfRange: v })}
        />
      </div>

      <div className="h-px bg-[var(--color-border-hairline)]" />

      {/* Touch Response & Sustain Pedal Calibration */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
          <Sliders className="w-3.5 h-3.5" />
          Touch & Pedals
        </div>

        <div className="flex items-center justify-between text-[13px]">
          <span className="text-[var(--color-text-secondary)]">Touch Curve</span>
          <div className="surface-recessed flex p-[2px] rounded-md">
            {(
              [
                { id: "soft", label: "Soft" },
                { id: "linear", label: "Linear" },
                { id: "heavy", label: "Heavy" },
              ] as ReadonlyArray<{ id: VelocityCurveId; label: string }>
            ).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void updateHardware({ velocityCurve: c.id })}
                className={`px-2 py-0.5 rounded-[4px] text-[12px] cursor-pointer ${
                  hardware.velocityCurve === c.id
                    ? "bg-[#2c2c32] text-white font-medium"
                    : "text-[var(--color-text-muted)]"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-[12.5px]">
            <span className="text-[var(--color-text-secondary)]">Double-Note Filter</span>
            <span className="mono-num text-[var(--color-text-primary)]">{hardware.doubleNoteDebounceMs} ms</span>
          </div>
          <StudioSlider
            min={0}
            max={50}
            step={2}
            defaultValue={18}
            value={hardware.doubleNoteDebounceMs}
            onChange={(v) => void updateHardware({ doubleNoteDebounceMs: v })}
            className="w-full"
            title="Blocks phantom rapid double-triggers on aging digital piano keybeds"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-[12.5px]">
            <span className="text-[var(--color-text-secondary)]">Ignore Light Touches</span>
            <span className="mono-num text-[var(--color-text-primary)]">
              {hardware.velocityFloor === 0 ? "Off" : `≤ v${hardware.velocityFloor}`}
            </span>
          </div>
          <StudioSlider
            min={0}
            max={25}
            step={1}
            defaultValue={0}
            value={hardware.velocityFloor}
            onChange={(v) => void updateHardware({ velocityFloor: v })}
            className="w-full"
          />
        </div>

        <StudioSwitch
          label="Invert Sustain Pedal"
          description="Fixes reversed polarity on universal switch pedals"
          checked={hardware.invertSustainPedal}
          onChange={(v) => void updateHardware({ invertSustainPedal: v })}
        />

        <div className="flex items-center justify-between text-[13px]">
          <span className="text-[var(--color-text-secondary)]">Half-Pedal Curve</span>
          <div className="surface-recessed flex p-[2px] rounded-md">
            {(
              [
                { id: "early", label: "Early" },
                { id: "linear", label: "Linear" },
                { id: "late", label: "Late" },
              ] as ReadonlyArray<{ id: HalfPedalCurveId; label: string }>
            ).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void updateHardware({ halfPedalCurve: c.id })}
                className={`px-2 py-0.5 rounded-[4px] text-[12px] cursor-pointer ${
                  hardware.halfPedalCurve === c.id
                    ? "bg-[#2c2c32] text-white font-medium"
                    : "text-[var(--color-text-muted)]"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11.5px] text-[var(--color-text-muted)]">
          <span>CC64 Live</span>
          <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-[var(--color-midi-hit)] transition-[width] duration-75"
              style={{ width: `${Math.round(liveSustainValue * 100)}%` }}
            />
          </div>
          <span className="mono-num w-8 text-right">{Math.round(liveSustainValue * 127)}</span>
        </div>
      </div>

      <div className="h-px bg-[var(--color-border-hairline)]" />

      {/* Acoustic Piano A4 Tuning Calibration (for slightly flat uprights) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
            <Mic className="w-3.5 h-3.5" />
            Acoustic A4 Tuning
          </span>
          <span className="mono-num text-[12px] text-[var(--color-text-primary)]">
            {centsToA4Hz(hardware.a4TuningCents).toFixed(1)} Hz (
            {hardware.a4TuningCents > 0 ? `+${hardware.a4TuningCents}` : hardware.a4TuningCents}¢)
          </span>
        </div>

        <p className="text-[11.5px] text-[var(--color-text-muted)] leading-snug">
          Detunes Mic Follow &amp; playback synth to match flat acoustic uprights.
        </p>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={calibratingA4}
            onClick={() => void handleCalibrateA4()}
            className={`flex-1 h-[30px] rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
              calibratingA4
                ? "bg-[var(--color-midi-hit)]/22 text-[var(--color-midi-hit)] border border-[var(--color-midi-hit)]/40"
                : "surface-raised text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)]"
            }`}
          >
            {calibratingA4
              ? `Play & hold A4... ${a4LiveHz ? `${a4LiveHz.toFixed(1)} Hz` : `${a4Progress}%`}`
              : "Play A4 to Calibrate (3s)"}
          </button>
          {hardware.a4TuningCents !== 0 && (
            <button
              type="button"
              onClick={() => void updateHardware({ a4TuningCents: 0 })}
              className="surface-recessed h-[30px] px-2 rounded-md text-[11.5px] text-[var(--color-text-muted)] hover:text-white cursor-pointer"
              title="Reset to standard A4 = 440 Hz"
            >
              440
            </button>
          )}
        </div>

        <StudioSlider
          min={-60}
          max={60}
          step={1}
          defaultValue={0}
          value={hardware.a4TuningCents}
          onChange={(v) => void updateHardware({ a4TuningCents: v })}
          className="w-full"
          title="Fine-tune A4 pitch reference in cents (±60¢)"
        />
        {a4Error && <p className="text-[11.5px] text-[var(--color-midi-miss)] leading-snug">{a4Error}</p>}
      </div>

      <div className="h-px bg-[var(--color-border-hairline)]" />

      {/* Display, Accessibility & Foot Pedal Page Turner */}
      <div className="space-y-3">
        <div className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
          Notation & Accessibility
        </div>

        <div className="flex items-center justify-between text-[13px]">
          <span className="text-[var(--color-text-secondary)]">Note Naming</span>
          <StudioSelect<NoteNamingSystem>
            value={hardware.noteNaming}
            className="w-[126px]"
            options={[
              { value: "english", label: "English (B)" },
              { value: "german", label: "German (H)" },
              { value: "solfege", label: "Solfège (Do)" },
            ]}
            onChange={(v) => void updateHardware({ noteNaming: v })}
          />
        </div>

        <div className="space-y-1.5">
          <span className="block text-[12.5px] text-[var(--color-text-secondary)]">Hand Colors (Colorblind-Safe)</span>
          <div className="grid grid-cols-2 gap-1.5">
            {HAND_PALETTES.map((pal) => {
              const active = hardware.handPaletteId === pal.id;
              return (
                <button
                  key={pal.id}
                  type="button"
                  onClick={() => void updateHardware({ handPaletteId: pal.id })}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[11.5px] cursor-pointer transition-colors ${
                    active
                      ? "bg-[#2a2a30] text-white border border-white/25"
                      : "surface-recessed text-[var(--color-text-secondary)] hover:text-white"
                  }`}
                >
                  <span className="flex items-center -space-x-1 shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: pal.rhCss }} />
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: pal.lhCss }} />
                  </span>
                  <span className="truncate">{pal.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <StudioSwitch
          label="L / R Hand Badges"
          description="Prints L/R markers on falling notes for extra clarity"
          checked={hardware.showHandBadges}
          onChange={(v) => void updateHardware({ showHandBadges: v })}
        />

        <StudioSwitch
          label="Foot Pedal Page Turner"
          description="Maps Bluetooth pedals (PageDown / PageUp) to smooth half-page turns"
          checked={hardware.pedalTurnerEnabled}
          onChange={(v) => void updateHardware({ pedalTurnerEnabled: v })}
        />

        {hardware.pedalTurnerEnabled && (
          <div className="space-y-1.5 pl-2 border-l border-[var(--color-border-hairline)]">
            <div className="flex justify-between text-[12px]">
              <span className="text-[var(--color-text-muted)]">Pedal Debounce</span>
              <span className="mono-num text-[var(--color-text-secondary)]">{hardware.pedalTurnerDebounceMs} ms</span>
            </div>
            <StudioSlider
              min={150}
              max={500}
              step={25}
              defaultValue={280}
              value={hardware.pedalTurnerDebounceMs}
              onChange={(v) => void updateHardware({ pedalTurnerDebounceMs: v })}
              className="w-full"
            />
          </div>
        )}
      </div>

      {/* Phase C: Native Rust Low-Latency Synth (`rustysynth` + `cpal`) & WLED DIY LED Strip */}
      {inDesktop && (
        <>
          <div className="h-px bg-[var(--color-border-hairline)]" />

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                <Cpu className="w-3.5 h-3.5" />
                Native Rust Synth (WASAPI)
              </span>
              {nativeAudioStatus?.active && (
                <span className="mono-num text-[11px] text-[var(--color-midi-hit)]">
                  ~{nativeAudioStatus.estimated_latency_ms} ms
                </span>
              )}
            </div>

            <StudioSwitch
              label="Direct Rust Audio Engine"
              description="Bypasses WebAudio via cpal + rustysynth (.sf2 required)"
              checked={Boolean(nativeAudioStatus?.active)}
              disabled={nativeAudioBusy}
              onChange={(v) => void handleToggleNativeAudio(v)}
            />

            {audioDevices.length > 0 && (
              <StudioSelect<string>
                value={hardware.nativeAudioDevice ?? ""}
                className="w-full"
                options={[
                  { value: "", label: "System Default Output" },
                  ...audioDevices.map((d) => ({ value: d, label: d })),
                ]}
                onChange={(v) => void updateHardware({ nativeAudioDevice: v || null })}
              />
            )}

            <input
              type="text"
              value={hardware.nativeAudioSf2Path}
              onChange={(e) => void updateHardware({ nativeAudioSf2Path: e.target.value })}
              placeholder="Optional .sf2 path (auto-scans soundfonts/)"
              className="w-full h-[30px] px-2.5 rounded-md bg-[var(--color-bg-canvas)] border border-[var(--color-border-hairline)] text-[11.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none"
            />
            {nativeAudioError && (
              <p className="text-[11px] text-[var(--color-midi-miss)] leading-snug">{nativeAudioError}</p>
            )}
          </div>

          <div className="h-px bg-[var(--color-border-hairline)]" />

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                <Lightbulb className="w-3.5 h-3.5" />
                WLED DIY LED Strip (UDP)
              </span>
              <span className="mono-num text-[11px] text-[var(--color-text-muted)]">:{hardware.wledPort}</span>
            </div>

            <StudioSwitch
              label="Stream Keys to WLED Strip"
              description="Lights up WS2812B ESP32 strips in L/R hand colors over Wi-Fi"
              checked={hardware.wledEnabled}
              onChange={(v) => void updateHardware({ wledEnabled: v })}
            />

            <div className="grid grid-cols-3 gap-1.5">
              <input
                type="text"
                value={hardware.wledHost}
                onChange={(e) => void updateHardware({ wledHost: e.target.value })}
                placeholder="192.168.1.50"
                className="col-span-2 h-[30px] px-2 rounded-md bg-[var(--color-bg-canvas)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
              />
              <input
                type="number"
                min={16}
                max={490}
                value={hardware.wledLedCount}
                onChange={(e) => void updateHardware({ wledLedCount: Math.max(16, Math.min(490, Number(e.target.value) || 176)) })}
                title="LED count (e.g. 144 or 176)"
                className="h-[30px] px-2 rounded-md bg-[var(--color-bg-canvas)] border border-[var(--color-border-hairline)] mono-num text-[12px] text-[var(--color-text-primary)] outline-none"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <StudioSwitch
                label="Reverse Strip"
                checked={hardware.wledReversed}
                onChange={(v) => void updateHardware({ wledReversed: v })}
              />
              <button
                type="button"
                onClick={() => {
                  setWledNotice(null);
                  void testWledStrip()
                    .then(() => {
                      setWledNotice("Sent test glow to WLED!");
                      window.setTimeout(() => setWledNotice(null), 2500);
                    })
                    .catch((e) => setWledNotice(e instanceof Error ? e.message : "WLED test failed."));
                }}
                className="surface-raised h-[28px] px-2.5 rounded text-[11.5px] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] cursor-pointer shrink-0"
              >
                Test LEDs
              </button>
            </div>
            {wledNotice && <p className="text-[11px] text-[var(--color-text-muted)]">{wledNotice}</p>}
          </div>
        </>
      )}
    </div>
  );
};
