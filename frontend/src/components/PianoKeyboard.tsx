import React, { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Flame } from "lucide-react";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import { detectChordName, getScalePitchClasses, midiToName } from "../midi/theory";
import { useStudioStore } from "../store/studioStore";
import { PIANO_GEOMETRY } from "./pianoGeometry";
import { useShellSlots } from "./shellSlots";
import { Glass } from "./ui/Glass";

/** Playable part of the keys. The white keys carry on below it, under the floating dock. */
const KEYS_HEIGHT = 112;
const BLACK_KEY_HEIGHT = 66;

export const PianoKeyboard: React.FC<{ dock: React.ReactNode }> = ({ dock }) => {
  const { readout } = useShellSlots();
  const playAlong = useStudioStore((s) => s.playAlong);
  const resetPlayAlong = useStudioStore((s) => s.resetPlayAlong);
  const keyboardRef = useRef<HTMLDivElement>(null);
  const keyElsRef = useRef<Map<number, HTMLButtonElement>>(new Map());
  const chordBadgeRef = useRef<HTMLSpanElement>(null);
  const pedalFillRef = useRef<HTMLSpanElement>(null);
  const swipePointerIdRef = useRef<number | null>(null);
  const activeSwipePitchRef = useRef<number | null>(null);
  const lastSwipeNxRef = useRef<number | null>(null);

  const scaleRootPc = useStudioStore((s) => s.scaleRootPc);
  const scaleName = useStudioStore((s) => s.scaleName);
  const noteNaming = useStudioStore((s) => s.hardware.noteNaming);
  const rangeLow = useStudioStore((s) => s.hardware.keyboardRangeLow);
  const rangeHigh = useStudioStore((s) => s.hardware.keyboardRangeHigh);
  const learningRangeStage = useStudioStore((s) => s.learningRangeStage);
  const cancelLearnKeyboardRange = useStudioStore((s) => s.cancelLearnKeyboardRange);
  const hasCompactRange = rangeLow > 21 || rangeHigh < 108;

  const scalePcs = useMemo(() => getScalePitchClasses(scaleRootPc, scaleName), [scaleRootPc, scaleName]);
  const whiteKeys = useMemo(() => PIANO_GEOMETRY.filter((k) => !k.isBlack), []);
  const blackKeys = useMemo(() => PIANO_GEOMETRY.filter((k) => k.isBlack), []);

  // Zero-React-render 60fps key, chord & sustain highlight loop
  useEffect(() => {
    let rafId = 0;
    const prevState = new Map<number, string>();
    const activeHands = new Map<number, "L" | "R">();
    const liveSet = new Set<number>();
    const theorySet = new Set<number>();
    let lastChordText = "";
    let lastPedalPct = -1;
    let lastIdleSig = "";

    const tick = () => {
      const st = useStudioStore.getState();
      const song = st.currentSong;
      const now = masterClock.getTime();
      const transpose = st.transpose;
      const waitSet = pianoEngine.getExpectedWaitPitches();

      if (!st.isPlaying) {
        const idleSig = `${song?.id ?? ""}|${now.toFixed(3)}|${transpose}|${st.rhEnabled ? 1 : 0}${st.lhEnabled ? 1 : 0}|${st.livePressedPitches.join(",")}|${st.theoryHighlightPitches.join(",")}|${waitSet.size}|${st.liveSustainValue.toFixed(2)}`;
        if (idleSig === lastIdleSig) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        lastIdleSig = idleSig;
      } else {
        lastIdleSig = "";
      }

      activeHands.clear();
      liveSet.clear();
      for (let i = 0; i < st.livePressedPitches.length; i++) liveSet.add(st.livePressedPitches[i]);
      theorySet.clear();
      for (let i = 0; i < st.theoryHighlightPitches.length; i++) theorySet.add(st.theoryHighlightPitches[i]);

      if (song && song.notes.length > 0) {
        const notes =
          st.rhythmicVariation === "straight" && st.arrangementMode === "original"
            ? song.notes
            : pianoEngine.getEffectiveNotes();
        let lo = 0;
        let hi = notes.length;
        const minOnset = now - 12.0;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (notes[mid].onset < minOnset) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo; i < notes.length; i++) {
          const n = notes[i];
          if (n.deactivated) continue;
          if (n.onset > now + 0.01) break;
          if (n.onset <= now && n.offset >= now) {
            const eff = Math.max(21, Math.min(108, n.pitch + transpose));
            const enabled = n.hand === "L" ? st.lhEnabled : st.rhEnabled;
            if (enabled) activeHands.set(eff, n.hand);
          }
        }
      }

      for (const k of PIANO_GEOMETRY) {
        const el = keyElsRef.current.get(k.pitch);
        if (!el) continue;

        let nextMode = "";
        if (liveSet.has(k.pitch)) nextMode = "live";
        else if (waitSet.has(k.pitch)) nextMode = "wait";
        else if (activeHands.has(k.pitch)) nextMode = activeHands.get(k.pitch) === "L" ? "lh" : "rh";
        else if (theorySet.has(k.pitch)) nextMode = "rh";

        if (prevState.get(k.pitch) !== nextMode) {
          prevState.set(k.pitch, nextMode);
          el.dataset.state = nextMode;
        }
      }

      if (chordBadgeRef.current) {
        const pitchesForChord =
          st.livePressedPitches.length > 0 ? st.livePressedPitches : Array.from(activeHands.keys());
        const chord = detectChordName(pitchesForChord) ?? "—";
        if (chord !== lastChordText) {
          lastChordText = chord;
          chordBadgeRef.current.textContent = chord;
        }
      }

      if (pedalFillRef.current) {
        let cc64 = st.liveSustainValue;
        if (song && song.pedals.length > 0) {
          let lo = 0;
          let hi = song.pedals.length - 1;
          let songCc64 = 0;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (song.pedals[mid].time <= now) {
              songCc64 = song.pedals[mid].cc64;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          cc64 = Math.max(cc64, songCc64);
        }
        const pct = Math.round(cc64 * 100);
        if (pct !== lastPedalPct) {
          lastPedalPct = pct;
          pedalFillRef.current.style.width = `${pct}%`;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [readout]);

  const handleKeyDown = (pitch: number, durationSec?: number) => {
    void pianoEngine.ensurePianoLoaded();
    pianoEngine.playLiveNote(pitch, 92, durationSec);
    pianoEngine.notifyUserKey("on", pitch, 92);
    useStudioStore.getState().setLiveKey("on", pitch);
  };

  const handleKeyUp = (pitch: number) => {
    pianoEngine.stopLiveNote(pitch);
    pianoEngine.notifyUserKey("off", pitch);
    useStudioStore.getState().setLiveKey("off", pitch);
  };

  const hitTestPitch = (clientX: number, clientY: number): { pitch: number | null; nx: number; ny: number } => {
    const el = keyboardRef.current;
    if (!el) return { pitch: null, nx: 0, ny: 0 };
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { pitch: null, nx: 0, ny: 0 };
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return { pitch: null, nx, ny };

    if (clientY - rect.top <= BLACK_KEY_HEIGHT) {
      for (let i = 0; i < blackKeys.length; i++) {
        const k = blackKeys[i];
        if (nx >= k.x && nx <= k.x + k.w) {
          return { pitch: k.pitch, nx, ny };
        }
      }
    }
    for (let i = 0; i < whiteKeys.length; i++) {
      const k = whiteKeys[i];
      if (nx >= k.x && nx <= k.x + k.w) {
        return { pitch: k.pitch, nx, ny };
      }
    }
    return { pitch: null, nx, ny };
  };

  const handleKeyboardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const { pitch, nx } = hitTestPitch(e.clientX, e.clientY);
    if (pitch === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    swipePointerIdRef.current = e.pointerId;
    activeSwipePitchRef.current = pitch;
    lastSwipeNxRef.current = nx;
    handleKeyDown(pitch);
  };

  const handleKeyboardPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (swipePointerIdRef.current !== e.pointerId) return;
    const { pitch: nextPitch, nx, ny } = hitTestPitch(e.clientX, e.clientY);
    const prevPitch = activeSwipePitchRef.current;
    const prevNx = lastSwipeNxRef.current;

    if (nextPitch === null) {
      if (prevPitch !== null) {
        handleKeyUp(prevPitch);
        activeSwipePitchRef.current = null;
      }
      lastSwipeNxRef.current = nx;
      return;
    }

    if (nextPitch === prevPitch) {
      lastSwipeNxRef.current = nx;
      return;
    }

    // Interpolate every key crossed during fast left->right or right->left mouse glissando
    if (prevPitch !== null && prevNx !== null) {
      const goingRight = nx >= prevNx;
      const minX = Math.min(prevNx, nx);
      const maxX = Math.max(prevNx, nx);
      const onWhiteKeys = ny * (keyboardRef.current?.offsetHeight ?? 0) > BLACK_KEY_HEIGHT;
      const pool = onWhiteKeys ? whiteKeys : PIANO_GEOMETRY;
      const crossed = pool
        .filter((k) => {
          const cx = k.x + k.w * 0.5;
          return k.pitch !== prevPitch && k.pitch !== nextPitch && cx >= minX && cx <= maxX;
        })
        .sort((a, b) => (goingRight ? a.x - b.x : b.x - a.x));

      handleKeyUp(prevPitch);

      // Play any intermediate keys skipped between pointer events with slight natural stagger for silky glissandos
      const ctx = masterClock.ensureContext();
      crossed.forEach((k, idx) => {
        const at = ctx.currentTime + idx * 0.008;
        void pianoEngine.ensurePianoLoaded();
        pianoEngine.playLiveNote(k.pitch, 88, 0.45, at);
        pianoEngine.notifyUserKey("on", k.pitch, 88);
        useStudioStore.getState().setLiveKey("on", k.pitch);
        window.setTimeout(() => {
          useStudioStore.getState().setLiveKey("off", k.pitch);
          pianoEngine.notifyUserKey("off", k.pitch);
        }, 70 + idx * 8);
      });
    } else if (prevPitch !== null) {
      handleKeyUp(prevPitch);
    }

    activeSwipePitchRef.current = nextPitch;
    lastSwipeNxRef.current = nx;
    handleKeyDown(nextPitch);
  };

  const handleKeyboardPointerRelease = (e: React.PointerEvent<HTMLDivElement>) => {
    if (swipePointerIdRef.current !== e.pointerId) return;
    if (activeSwipePitchRef.current !== null) {
      handleKeyUp(activeSwipePitchRef.current);
      activeSwipePitchRef.current = null;
    }
    swipePointerIdRef.current = null;
    lastSwipeNxRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div className="no-print stage-inset relative z-10 shrink-0 w-full bg-[var(--stage-bg)] select-none">
      <div className="relative" style={{ paddingTop: KEYS_HEIGHT }}>
      <div
        ref={keyboardRef}
        onPointerDown={handleKeyboardPointerDown}
        onPointerMove={handleKeyboardPointerMove}
        onPointerUp={handleKeyboardPointerRelease}
        onPointerCancel={handleKeyboardPointerRelease}
        onLostPointerCapture={handleKeyboardPointerRelease}
        className="absolute inset-0 touch-none overflow-hidden bg-[#c9c4b8]"
      >
        {whiteKeys.map((k) => {
          const isC = k.pitch % 12 === 0;
          const inScale = scalePcs.has(k.pitch % 12);
          const outOfRange = hasCompactRange && (k.pitch < rangeLow || k.pitch > rangeHigh);
          return (
            <button
              key={k.pitch}
              type="button"
              ref={(el) => {
                if (el) keyElsRef.current.set(k.pitch, el);
                else keyElsRef.current.delete(k.pitch);
              }}
              data-state=""
              style={{ left: `${k.x * 100}%`, width: `${k.w * 100}%` }}
              className={`group absolute top-0 bottom-0 border-r border-[#b9b4a8]/80 bg-gradient-to-b from-[#f6f3ec] via-[#f1ede3] to-[#e4dfd3] hover:from-[#fbf9f5] hover:to-[#ede8dd] transition-[background,box-shadow,transform,opacity] duration-75 cursor-pointer
                ${outOfRange ? "opacity-45" : ""}
                data-[state=rh]:translate-y-[1.5px] data-[state=rh]:bg-none data-[state=rh]:bg-[var(--color-rh)] data-[state=rh]:shadow-[0_-6px_20px_var(--color-rh-bright),inset_0_2px_8px_rgba(255,255,255,0.55)]
                data-[state=lh]:translate-y-[1.5px] data-[state=lh]:bg-none data-[state=lh]:bg-[var(--color-lh)] data-[state=lh]:shadow-[0_-6px_20px_var(--color-lh-bright),inset_0_2px_8px_rgba(255,255,255,0.55)]
                data-[state=live]:translate-y-[1.5px] data-[state=live]:from-[#8bf5be] data-[state=live]:via-[#47cc8c] data-[state=live]:to-[#2b8e5e] data-[state=live]:shadow-[0_-6px_20px_rgba(92,235,164,0.72),inset_0_2px_8px_rgba(255,255,255,0.65)]
                data-[state=wait]:translate-y-[1.5px] data-[state=wait]:from-[#7beab2] data-[state=wait]:via-[#42bd82] data-[state=wait]:to-[#2b8257] data-[state=wait]:shadow-[0_-4px_14px_rgba(72,184,132,0.55)]`}
              title={midiToName(k.pitch, noteNaming)}
            >
              {inScale && (
                <span className="pointer-events-none absolute top-[78px] left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-[var(--color-rh)]" />
              )}
              {isC && (
                <span className="pointer-events-none absolute top-[92px] left-1/2 -translate-x-1/2 mono-num text-[10px] font-semibold text-[#7c786f] group-data-[state=rh]:text-[#111114] group-data-[state=lh]:text-[#111114]">
                  {midiToName(k.pitch, noteNaming)}
                </span>
              )}
            </button>
          );
        })}

        {blackKeys.map((k) => {
          const inScale = scalePcs.has(k.pitch % 12);
          const outOfRange = hasCompactRange && (k.pitch < rangeLow || k.pitch > rangeHigh);
          return (
            <button
              key={k.pitch}
              type="button"
              ref={(el) => {
                if (el) keyElsRef.current.set(k.pitch, el);
                else keyElsRef.current.delete(k.pitch);
              }}
              data-state=""
              style={{ left: `${k.x * 100}%`, width: `${k.w * 100}%`, height: BLACK_KEY_HEIGHT }}
              className={`absolute top-0 z-10 rounded-b-[4px] border-x border-b border-black bg-[#16161a] bg-gradient-to-b from-[#2b2b31] via-[#1a1a1f] to-[#0e0e12] shadow-[0_3px_6px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.14)] hover:from-[#34343c] transition-[background,box-shadow,transform,opacity] duration-75 cursor-pointer
                ${outOfRange ? "opacity-55" : ""}
                data-[state=rh]:translate-y-[1.5px] data-[state=rh]:bg-none data-[state=rh]:bg-[var(--color-rh-dim)] data-[state=rh]:shadow-[0_-4px_16px_var(--color-rh-bright),0_2px_6px_rgba(0,0,0,0.6),inset_0_1px_6px_rgba(255,255,255,0.45)]
                data-[state=lh]:translate-y-[1.5px] data-[state=lh]:bg-none data-[state=lh]:bg-[var(--color-lh-dim)] data-[state=lh]:shadow-[0_-4px_16px_var(--color-lh-bright),0_2px_6px_rgba(0,0,0,0.6),inset_0_1px_6px_rgba(255,255,255,0.45)]
                data-[state=live]:translate-y-[1.5px] data-[state=live]:from-[#7bf0b4] data-[state=live]:via-[#3ec282] data-[state=live]:to-[#247a50] data-[state=live]:shadow-[0_-4px_16px_rgba(92,235,164,0.75),0_2px_6px_rgba(0,0,0,0.6),inset_0_1px_6px_rgba(255,255,255,0.55)]
                data-[state=wait]:translate-y-[1.5px] data-[state=wait]:from-[#68e0a4] data-[state=wait]:to-[#2b8257] data-[state=wait]:shadow-[0_-3px_12px_rgba(72,184,132,0.6)]`}
              title={midiToName(k.pitch, noteNaming)}
            >
              {inScale && (
                <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-[var(--color-rh-bright)]" />
              )}
            </button>
          );
        })}
      </div>

      {/* Shadow where the keys meet the fallboard */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-2 bg-gradient-to-b from-black/45 to-transparent" />

      <div className="relative z-20 px-2.5 pb-2.5 pointer-events-none">
        <div className="pointer-events-auto">{dock}</div>
      </div>
      </div>

      {readout &&
        createPortal(
          <div className="flex items-center gap-2">
            <Glass variant="clear" radius={18} bezel={12} strength={16} className="flex items-center gap-3 h-9 px-3.5 text-[13px]">
              <span className="flex items-baseline gap-2">
                <span className="text-[var(--color-text-secondary)]">Chord</span>
                <span ref={chordBadgeRef} className="font-semibold text-[14px] w-[84px] truncate">
                  {"\u2014"}
                </span>
              </span>
              <span className="flex items-center gap-2" title="Sustain pedal">
                <span className="text-[var(--color-text-secondary)]">Pedal</span>
                <span className="w-16 h-[5px] rounded-full bg-[var(--fill-strong)] overflow-hidden">
                  <span
                    ref={pedalFillRef}
                    className="block h-full bg-[var(--color-text-primary)] rounded-full transition-[width] duration-75"
                    style={{ width: "0%" }}
                  />
                </span>
              </span>
            </Glass>

            {playAlong.hits + playAlong.misses > 0 && (
              <Glass variant="clear" radius={18} bezel={12} strength={16} className="pointer-events-auto">
                <button
                  type="button"
                  onClick={resetPlayAlong}
                  className="flex items-center gap-2 h-9 px-3.5 mono-num text-[14px] font-semibold text-[var(--tone-good)] cursor-pointer"
                  title="Your accuracy so far. Click to reset."
                >
                  {playAlong.accuracyPct.toFixed(0)}%
                  {playAlong.streak >= 3 && (
                    <span className="flex items-center gap-0.5 text-[var(--color-lh-bright)]">
                      <Flame className="w-3.5 h-3.5" />
                      {playAlong.streak}
                    </span>
                  )}
                </button>
              </Glass>
            )}

            {learningRangeStage !== "idle" && (
              <Glass radius={18} bezel={12} strength={16} className="pointer-events-auto flex items-center gap-2.5 h-9 px-3.5 text-[13px] font-medium">
                {learningRangeStage === "low"
                  ? "Press the lowest key on your MIDI keyboard"
                  : "Now press the highest key on your MIDI keyboard"}
                <button
                  type="button"
                  onClick={cancelLearnKeyboardRange}
                  className="text-[var(--color-rh-bright)] hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              </Glass>
            )}
          </div>,
          readout
        )}
    </div>
  );
};
