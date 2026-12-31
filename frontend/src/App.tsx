import React, { useEffect, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Upload } from "lucide-react";
import { api } from "./api/client";
import { masterClock } from "./audio/masterClock";
import { pianoEngine } from "./audio/pianoEngine";
import { isTauriDesktop, startNativeMidiBridge } from "./desktop/tauriBridge";
import {
  isVirtualLoopbackMidiPort,
  midiOutputBridge,
  shapeHardwareVelocity,
  shapeSustainPedal,
} from "./midi/midiSettings";
import { detectChordName } from "./midi/theory";
import { webMidiHub } from "./midi/webMidi";
import { CommandPalette } from "./components/CommandPalette";
import { CompanionModal } from "./components/CompanionModal";
import { ExportStudioModal } from "./components/ExportStudioModal";
import { HandPostureMirrorModal } from "./components/HandPostureMirrorModal";
import { LeftSidebar } from "./components/LeftSidebar";
import { PianistTrainerModal } from "./components/PianistTrainerModal";
import { PianoKeyboard } from "./components/PianoKeyboard";
import { PianoRollCanvas } from "./components/PianoRollCanvas";
import { PracticeBottomRibbon, PracticeStageBar } from "./components/PracticeStageBar";
import { RightInspector } from "./components/RightInspector";
import { SheetMusicPane } from "./components/SheetMusicPane";
import { TimelineScrubber } from "./components/TimelineScrubber";
import { TransportBar } from "./components/TransportBar";
import { ImportEditModal } from "./components/ImportEditModal";
import { UpdateModal } from "./components/UpdateModal";
import { useStudioStore } from "./store/studioStore";

export const App: React.FC = () => {
  const [dragOver, setDragOver] = useState(false);

  const layout = useStudioStore((s) => s.layout);
  const leftOpen = useStudioStore((s) => s.leftOpen);
  const rightOpen = useStudioStore((s) => s.rightOpen);
  const practiceStageOpen = useStudioStore((s) => s.practiceStageOpen);
  const uploadFile = useStudioStore((s) => s.uploadFile);

  useEffect(() => {
    void useStudioStore.getState().init();
    const lastNoteOnMs = new Map<number, number>();
    const activeInputPitches = new Set<number>();
    const droppedNoteOffs = new Set<number>();

    const onMidiNote = (type: "on" | "off", pitch: number, vel: number, recvMs?: number) => {
      const st = useStudioStore.getState();
      const hw = st.hardware;
      const muteInternalLive =
        hw.midiOutputMode === "playback" && Boolean(hw.midiOutputPort) && hw.muteInternalOnMidiOut;
      const canForwardLiveMidi =
        hw.midiOutputMode === "playback" &&
        Boolean(hw.midiOutputPort) &&
        hw.midiInputPort !== hw.midiOutputPort &&
        (hw.midiThruToOutput || (hw.localControlOff && !isVirtualLoopbackMidiPort(hw.midiOutputPort)));

      if (type === "on") {
        // Intercept for 2-key keyboard range wizard if armed
        if (st.consumeLearnedRangeKey(pitch)) {
          return;
        }
        // Double-note debounce filter (blocks rapid phantom re-triggers on older keybeds).
        // Never mark an already-held pitch in `droppedNoteOffs`, otherwise its real NoteOff
        // gets swallowed and leaves the key permanently stuck in Wait Mode.
        const nowMs = performance.now();
        if (hw.doubleNoteDebounceMs > 0) {
          const prevMs = lastNoteOnMs.get(pitch) ?? -1e9;
          if (nowMs - prevMs < hw.doubleNoteDebounceMs) {
            if (!activeInputPitches.has(pitch)) droppedNoteOffs.add(pitch);
            return;
          }
        }
        const shapedVel = shapeHardwareVelocity(vel, hw.velocityCurve, hw.velocityFloor);
        if (shapedVel === null) {
          if (!activeInputPitches.has(pitch)) droppedNoteOffs.add(pitch);
          return;
        }
        lastNoteOnMs.set(pitch, nowMs);
        activeInputPitches.add(pitch);
        droppedNoteOffs.delete(pitch);

        // Sound first, React store second — zero UI overhead between key press and synth!
        if (!muteInternalLive) {
          void pianoEngine.ensurePianoLoaded();
          pianoEngine.playLiveNote(pitch, shapedVel);
        }
        if (canForwardLiveMidi) {
          midiOutputBridge.sendNoteOn(2, pitch, shapedVel);
        }
        if (recvMs !== undefined) {
          pianoEngine.recordMidiInputLatency(performance.now() - recvMs);
        }
        pianoEngine.notifyUserKey("on", pitch, shapedVel);
        st.setLiveKey("on", pitch);
      } else {
        if (droppedNoteOffs.has(pitch) && !activeInputPitches.has(pitch)) {
          droppedNoteOffs.delete(pitch);
          return;
        }
        activeInputPitches.delete(pitch);
        droppedNoteOffs.delete(pitch);
        if (!muteInternalLive) {
          pianoEngine.stopLiveNote(pitch);
        }
        if (canForwardLiveMidi) {
          midiOutputBridge.sendNoteOff(2, pitch);
        }
        pianoEngine.notifyUserKey("off", pitch);
        st.setLiveKey("off", pitch);
      }
    };

    const onMidiPedal = (cc: number, val: number) => {
      const st = useStudioStore.getState();
      if (cc === 64) {
        const hw = st.hardware;
        const shaped = shapeSustainPedal(val, hw.invertSustainPedal, hw.halfPedalCurve);
        const muteInternalLive =
          hw.midiOutputMode === "playback" && Boolean(hw.midiOutputPort) && hw.muteInternalOnMidiOut;
        if (!muteInternalLive) {
          pianoEngine.sendSustainPedal(shaped, 1);
        }
        if (
          hw.midiOutputMode === "playback" &&
          Boolean(hw.midiOutputPort) &&
          hw.midiInputPort !== hw.midiOutputPort &&
          (hw.midiThruToOutput || (hw.localControlOff && !isVirtualLoopbackMidiPort(hw.midiOutputPort)))
        ) {
          midiOutputBridge.sendCC(2, 64, Math.round(shaped * 127));
        }
        pianoEngine.recordPracticePedal(shaped);
        st.setLiveSustainValue(shaped);
      }
    };
    const onMidiDevices = (devs: string[]) => useStudioStore.getState().setMidiDevices(devs);
    const onMidiOutputs = (outs: string[]) => useStudioStore.getState().setMidiOutputDevices(outs);

    const connectMidi = async () => {
      const hw = useStudioStore.getState().hardware;
      const midiOpts = {
        preferredInput: hw.midiInputPort,
        excludedOutput: hw.midiOutputPort,
      };
      if (isTauriDesktop()) {
        const ok = await startNativeMidiBridge(onMidiNote, onMidiPedal, onMidiDevices, onMidiOutputs, midiOpts);
        if (ok) return;
      }
      await webMidiHub.connect(onMidiNote, onMidiPedal, onMidiDevices, onMidiOutputs, midiOpts);
    };

    void connectMidi();
    const onRescan = () => void connectMidi();
    const onBeforeUnload = () => {
      if (useStudioStore.getState().hardware.localControlOff) {
        void midiOutputBridge.setLocalControl(true);
      }
      midiOutputBridge.clearGuideLights();
      midiOutputBridge.sendAllNotesOff();
    };
    window.addEventListener("resona:midi-rescan", onRescan);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("resona:midi-rescan", onRescan);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  // Real-time host sync broadcaster for Wireless Tablet Companion & OBS Transparent Overlay
  useEffect(() => {
    let ws: WebSocket | null = null;
    let bc: BroadcastChannel | null = null;
    let closed = false;
    let reconnectTimer: number | null = null;

    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel("resona_studio_sync");
    }

    const connectHostWs = () => {
      if (closed) return;
      try {
        ws = new WebSocket(api.companionWsUrl("host"));
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data as string) as { type?: string; action?: string };
            if (msg.type === "command") {
              const st = useStudioStore.getState();
              if (msg.action === "play_pause") st.togglePlay();
              else if (msg.action === "loop_restart") {
                st.seek(st.loopEnabled ? st.loopStart : 0);
              }
            }
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!closed) reconnectTimer = window.setTimeout(connectHostWs, 2500);
        };
      } catch {
        if (!closed) reconnectTimer = window.setTimeout(connectHostWs, 3000);
      }
    };
    // Delay initial WS slightly so backend boot resolves first
    reconnectTimer = window.setTimeout(connectHostWs, 1200);

    let lastPayloadStr = "";
    const syncId = window.setInterval(() => {
      const wsOpen = Boolean(ws && ws.readyState === WebSocket.OPEN);
      const st = useStudioStore.getState();
      if (!wsOpen && !st.companionModalOpen) return;
      const song = st.currentSong;
      const t = Math.round(masterClock.getTime() * 100) / 100;
      const activeM =
        song?.measures.find((m) => t >= m.start_sec && t < m.end_sec)?.number ?? 1;
      const chord = st.livePressedPitches.length > 0 ? detectChordName(st.livePressedPitches) || "" : "";
      const data = {
        song_id: song?.id ?? null,
        title: song?.title ?? "",
        time_sec: t,
        is_playing: st.isPlaying,
        measure: activeM,
        speed: st.speed,
        live_pitches: st.livePressedPitches,
        chord,
        palette: st.hardware.handPaletteId,
      };
      const serialized = JSON.stringify({ type: "state", data });
      if (serialized === lastPayloadStr && !st.isPlaying) return;
      lastPayloadStr = serialized;
      if (wsOpen && ws) {
        ws.send(serialized);
      }
      bc?.postMessage({ type: "state", data });
    }, 125);

    return () => {
      closed = true;
      window.clearInterval(syncId);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
      bc?.close();
    };
  }, []);

  // Desktop keyboard shortcuts + Bluetooth foot pedal page turner (with debounce)
  useEffect(() => {
    let lastPedalTurnMs = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        useStudioStore.getState().setCommandPaletteOpen(!useStudioStore.getState().commandPaletteOpen);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        useStudioStore.getState().toggleLeft();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
        const stPrint = useStudioStore.getState();
        if (stPrint.currentSong?.musicxml) {
          e.preventDefault();
          if (stPrint.layout === "waterfall") {
            stPrint.setLayout("sheet");
            window.setTimeout(() => window.dispatchEvent(new Event("resona:print-sheet")), 350);
          } else {
            window.dispatchEvent(new Event("resona:print-sheet"));
          }
          return;
        }
      }
      if (inInput) return;

      const st = useStudioStore.getState();

      // Bluetooth foot pedal / page turner (AirTurn, PageFlip, Donner) with anti-double-tap debounce
      if (st.hardware.pedalTurnerEnabled && (e.key === "PageDown" || e.key === "PageUp")) {
        e.preventDefault();
        const nowMs = performance.now();
        if (nowMs - lastPedalTurnMs < st.hardware.pedalTurnerDebounceMs) return;
        lastPedalTurnMs = nowMs;
        const dir = e.key === "PageDown" ? 1 : -1;
        window.dispatchEvent(new CustomEvent("resona:pedal-turn", { detail: { direction: dir } }));
        if (st.layout === "waterfall" && st.currentSong && st.currentSong.measures.length > 0) {
          const curT = masterClock.getTime();
          const curIdx = st.currentSong.measures.findIndex((m) => curT >= m.start_sec && curT < m.end_sec);
          const nextIdx = Math.max(0, Math.min(st.currentSong.measures.length - 1, (curIdx < 0 ? 0 : curIdx) + dir * 4));
          st.seek(st.currentSong.measures[nextIdx].start_sec);
        }
        return;
      }

      if (
        e.key === "Escape" &&
        st.practiceStageOpen &&
        !st.commandPaletteOpen &&
        !st.trainerModal &&
        !st.exportModal &&
        !st.updateModalOpen
      ) {
        e.preventDefault();
        st.exitPracticeStage();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        st.togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        st.stepThrough(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        st.stepThrough(-1);
      } else if (e.key === "[") {
        st.setLoop(true, masterClock.getTime(), Math.max(masterClock.getTime() + 2, st.loopEnd));
      } else if (e.key === "]") {
        st.setLoop(true, Math.min(st.loopStart, masterClock.getTime() - 1), masterClock.getTime());
      } else if (e.key.toLowerCase() === "b") {
        void st.addBookmark();
      } else if (e.key.toLowerCase() === "m") {
        st.setMetronome(!st.metronomeEnabled);
      } else if (e.key.toLowerCase() === "l") {
        st.setHandState("L", !st.lhEnabled);
      } else if (e.key.toLowerCase() === "r") {
        st.setHandState("R", !st.rhEnabled);
      } else if (e.key === "ArrowUp" && (st.selectedNoteId || st.selectedNoteIds.length > 0)) {
        e.preventDefault();
        void st.nudgeSelectedNotesPitch(e.shiftKey ? 12 : 1);
      } else if (e.key === "ArrowDown" && (st.selectedNoteId || st.selectedNoteIds.length > 0)) {
        e.preventDefault();
        void st.nudgeSelectedNotesPitch(e.shiftKey ? -12 : -1);
      } else if (e.key.toLowerCase() === "h" && (st.selectedNoteId || st.selectedNoteIds.length > 0)) {
        void st.flipSelectedNoteHand();
      } else if (e.key.toLowerCase() === "j" && st.selectedNoteIds.length >= 2) {
        e.preventDefault();
        void st.joinSelectedNotes();
      } else if (st.selectedNoteId && ["1", "2", "3", "4", "5"].includes(e.key) && e.altKey) {
        e.preventDefault();
        void st.setSelectedNoteFinger(Number(e.key));
      } else if ((e.key === "Delete" || e.key === "Backspace") && (st.selectedNoteId || st.selectedNoteIds.length > 0)) {
        e.preventDefault();
        void st.deleteSelectedNote();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) void st.redoNotes();
        else void st.undoNotes();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void st.redoNotes();
      } else if (e.key === "1") {
        st.setLayout("split");
      } else if (e.key === "2") {
        st.setLayout("sheet");
      } else if (e.key === "3") {
        st.setLayout("waterfall");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget || e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void uploadFile(f);
      }}
      className="print-flow flex flex-col w-screen h-screen overflow-hidden bg-[var(--color-bg-void)] text-[var(--color-text-primary)]"
    >
      {practiceStageOpen ? <PracticeStageBar /> : <TransportBar />}

      <div className="print-flow flex-1 min-h-0 overflow-hidden">
        <Group orientation="horizontal" className="print-flow w-full h-full">
          {leftOpen && (
            <>
              <Panel id="left-sidebar" defaultSize="17%" minSize="14%" maxSize="26%" className="no-print">
                <LeftSidebar />
              </Panel>
              <Separator className="no-print w-[1px] bg-[var(--color-border-hairline)] hover:bg-white/25 active:bg-white/40 transition-colors cursor-col-resize" />
            </>
          )}

          <Panel id="center-stage" minSize="44%" className="print-flow">
            <main className="print-flow flex flex-col w-full h-full min-w-0 min-h-0 overflow-hidden">
              <TimelineScrubber />

              <div className="print-flow flex-1 min-h-0 overflow-hidden">
                {layout === "split" && (
                  <Group orientation="vertical" className="print-flow w-full h-full">
                    <Panel id="sheet-pane" defaultSize="47%" minSize="22%" maxSize="78%" className="print-flow">
                      <SheetMusicPane />
                    </Panel>
                    <Separator className="no-print h-[3px] bg-[#18181b] hover:bg-white/25 active:bg-white/40 border-y border-[var(--color-border-hairline)] transition-colors cursor-row-resize" />
                    <Panel id="roll-pane" defaultSize="53%" minSize="22%" className="no-print">
                      <PianoRollCanvas />
                    </Panel>
                  </Group>
                )}

                {layout === "sheet" && <SheetMusicPane />}
                {layout === "waterfall" && <PianoRollCanvas />}
              </div>

              <PracticeBottomRibbon />
              <PianoKeyboard />
            </main>
          </Panel>

          {rightOpen && (
            <>
              <Separator className="no-print w-[1px] bg-[var(--color-border-hairline)] hover:bg-white/25 active:bg-white/40 transition-colors cursor-col-resize" />
              <Panel id="right-inspector" defaultSize="18%" minSize="15%" maxSize="28%" className="no-print">
                <RightInspector />
              </Panel>
            </>
          )}
        </Group>
      </div>

      {dragOver && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111114]/88 backdrop-blur-xs border border-dashed border-white/30 m-4 rounded-xl pointer-events-none">
          <div className="flex flex-col items-center gap-2.5 text-[#eceae4]">
            <Upload className="w-10 h-10 opacity-80" />
            <p className="text-[16px] font-medium tracking-tight">Drop piano audio, MIDI, MusicXML, or sheet PDF/photo to open in Resona Studio</p>
            <p className="text-[13.5px] text-[var(--color-text-muted)]">MP3 · WAV · FLAC · M4A · MID · MUSICXML · MXL · PDF · PNG · JPG</p>
          </div>
        </div>
      )}

      <CommandPalette />
      <PianistTrainerModal />
      <ExportStudioModal />
      <CompanionModal />
      <HandPostureMirrorModal />
      <UpdateModal />
      <ImportEditModal />
    </div>
  );
};
