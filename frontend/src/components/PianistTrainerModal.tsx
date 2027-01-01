/**
 * Musicianship Practice Modals (Sight-Reading & Ear Training):
 * - Sight-Reading Studio: Endless Grade 1–5 procedural Grand Staff -> live Verovio engraving + Listen + Load into Workstation
 * - Ear Trainer: Intervals, Chord Qualities & Progressions played on active Piano Tone + live USB MIDI / button answers
 */

import React, { useEffect, useRef, useState } from "react";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { Award, Check, Ear, Eye, Flame, Play, RefreshCw, ShieldAlert, Sparkles, Square, Timer, Volume2, X } from "lucide-react";
import { api, type SightReadingHistoryResponse } from "../api/client";
import { masterClock } from "../audio/masterClock";
import { pianoEngine } from "../audio/pianoEngine";
import {
  CIRCLE_OF_FIFTHS,
  computeSasrRating,
  generateEarQuestion,
  generateSasrExcerpt,
  generateSightReadingExercise,
  SASR_TIERS,
  type EarDrillMode,
  type EarQuestion,
  type GeneratedExercise,
  type SasrTierSpec,
} from "../midi/pianistTrainers";
import { useStudioStore } from "../store/studioStore";
import { StudioSelect } from "./ui/StudioControls";

let trainerVrvPromise: Promise<VerovioToolkit> | null = null;
function getTrainerVerovio(): Promise<VerovioToolkit> {
  if (!trainerVrvPromise) {
    trainerVrvPromise = createVerovioModule().then((mod) => new VerovioToolkit(mod));
  }
  return trainerVrvPromise;
}

export const PianistTrainerModal: React.FC = () => {
  const activeModal = useStudioStore((s) => s.trainerModal);
  const setTrainerModal = useStudioStore((s) => s.setTrainerModal);
  const loadGeneratedExercise = useStudioStore((s) => s.loadGeneratedExercise);
  const scoreFont = useStudioStore((s) => s.scoreFont);
  const livePressedPitches = useStudioStore((s) => s.livePressedPitches);

  // --- Sight-Reading state ---
  const [srSubMode, setSrSubMode] = useState<"free" | "sasr">("free");
  const [srLevel, setSrLevel] = useState<1 | 2 | 3 | 4 | 5>(2);
  const [srKeyPc, setSrKeyPc] = useState<number>(0);
  const [srTimeSig, setSrTimeSig] = useState<"4/4" | "3/4" | "2/4">("4/4");
  const [srBars, setSrBars] = useState<4 | 8>(4);
  const [srBpm, setSrBpm] = useState<number>(76);
  const [srExercise, setSrExercise] = useState<GeneratedExercise | null>(null);
  const [srPlaying, setSrPlaying] = useState(false);
  const srStageRef = useRef<HTMLDivElement>(null);
  const srTimersRef = useRef<number[]>([]);

  // --- SASR-Style Computer-Adaptive Sight-Reading Benchmark state ---
  const [sasrPhase, setSasrPhase] = useState<"idle" | "scanning" | "performing" | "result" | "finished">("idle");
  const [sasrTier, setSasrTier] = useState<number>(1);
  const [sasrSpec, setSasrSpec] = useState<SasrTierSpec>(SASR_TIERS[0]);
  const [sasrExercise, setSasrExercise] = useState<GeneratedExercise | null>(null);
  const [sasrScanSec, setSasrScanSec] = useState<number>(20);
  const [sasrStrikes, setSasrStrikes] = useState<number>(0);
  const [sasrPassed, setSasrPassed] = useState<number>(0);
  const [sasrMaxTier, setSasrMaxTier] = useState<number>(1);
  const [sasrAccList, setSasrAccList] = useState<number[]>([]);
  const [sasrLastAcc, setSasrLastAcc] = useState<number | null>(null);
  const [sasrLastPassed, setSasrLastPassed] = useState<boolean>(false);
  const [sasrFinalScore, setSasrFinalScore] = useState<number | null>(null);
  const [sasrProgressPct, setSasrProgressPct] = useState<number>(0);
  const [sasrHistory, setSasrHistory] = useState<SightReadingHistoryResponse | null>(null);
  const sasrStageRef = useRef<HTMLDivElement>(null);
  const sasrStartMsRef = useRef<number>(0);
  const sasrMatchedIdsRef = useRef<Set<string>>(new Set());
  const sasrExtraCountRef = useRef<number>(0);
  const sasrPrevKeysRef = useRef<Set<number>>(new Set());
  const sasrIntervalRef = useRef<number | null>(null);

  // --- Ear Trainer state ---
  const [earMode, setEarMode] = useState<EarDrillMode>("intervals");
  const [earQ, setEarQ] = useState<EarQuestion | null>(null);
  const [earSelected, setEarSelected] = useState<string | null>(null);
  const [earCorrect, setEarCorrect] = useState(0);
  const [earTotal, setEarTotal] = useState(0);
  const [earStreak, setEarStreak] = useState(0);

  const stopPreviewPlayback = () => {
    srTimersRef.current.forEach((id) => window.clearTimeout(id));
    srTimersRef.current = [];
    if (sasrIntervalRef.current !== null) {
      window.clearInterval(sasrIntervalRef.current);
      sasrIntervalRef.current = null;
    }
    pianoEngine.stopFreeMetronome();
    pianoEngine.stopAllPianoVoices();
    setSrPlaying(false);
  };

  useEffect(() => {
    if (!activeModal) {
      stopPreviewPlayback();
      return;
    }
    if (activeModal === "sight_reading") {
      void api.getSightReadingHistory().then(setSasrHistory).catch(() => {});
      if (!srExercise) {
        setSrExercise(
          generateSightReadingExercise({
            level: srLevel,
            keyPc: srKeyPc,
            timeSig: srTimeSig,
            bars: srBars,
            bpm: srBpm,
          })
        );
      }
    }
    if (activeModal === "ear_trainer" && !earQ) {
      const q = generateEarQuestion(earMode);
      setEarQ(q);
      setEarSelected(null);
      playEarQuestion(q);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrainerModal(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeModal]);

  // Render Sight-Reading MusicXML in Verovio (both Free Generator & SASR Benchmark)
  useEffect(() => {
    const activeEx = srSubMode === "sasr" ? sasrExercise : srExercise;
    const stageEl = srSubMode === "sasr" ? sasrStageRef.current : srStageRef.current;
    if (activeModal !== "sight_reading" || !activeEx || !stageEl) return;
    let cancelled = false;
    const render = async () => {
      const vrv = await getTrainerVerovio();
      if (cancelled || !stageEl) return;
      vrv.setOptions({
        font: scoreFont,
        scale: 44,
        pageWidth: 2150,
        pageHeight: 1400,
        pageMarginTop: 22,
        pageMarginBottom: 22,
        pageMarginLeft: 24,
        pageMarginRight: 24,
        header: "none",
        footer: "none",
        breaks: "auto",
        adjustPageHeight: true,
        svgViewBox: true,
      });
      if (vrv.loadData(activeEx.musicxml)) {
        vrv.redoLayout({});
        const nPages = vrv.getPageCount();
        const html: string[] = [];
        for (let p = 1; p <= nPages; p++) {
          html.push(`<div class="vrv-page mb-3 last:mb-0">${vrv.renderToSVG(p)}</div>`);
        }
        if (!cancelled && stageEl) stageEl.innerHTML = html.join("");
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [activeModal, srSubMode, srExercise, sasrExercise, scoreFont]);

  // --- SASR Assessment Lifecycle ---
  const launchSasrExcerpt = (tierNum: number) => {
    stopPreviewPlayback();
    const { spec, exercise } = generateSasrExcerpt(tierNum);
    setSasrTier(spec.tier);
    setSasrSpec(spec);
    setSasrExercise(exercise);
    setSasrScanSec(20);
    setSasrProgressPct(0);
    setSasrLastAcc(null);
    setSasrPhase("scanning");
  };

  const startNewSasrAssessment = () => {
    setSasrStrikes(0);
    setSasrPassed(0);
    setSasrMaxTier(1);
    setSasrAccList([]);
    setSasrFinalScore(null);
    launchSasrExcerpt(1);
  };

  const finalizeSasrAssessment = (maxT: number, accs: number[], passedCnt: number) => {
    stopPreviewPlayback();
    const avgAcc = accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : 0;
    const rating = computeSasrRating(maxT, avgAcc, passedCnt);
    setSasrFinalScore(rating);
    setSasrPhase("finished");
    void api
      .logSightReadingScore({
        score: rating,
        max_tier: maxT,
        excerpts_passed: passedCnt,
        avg_accuracy_pct: Math.round(avgAcc * 10) / 10,
      })
      .then(() => api.getSightReadingHistory().then(setSasrHistory))
      .catch(() => {});
  };

  const beginSasrPerformance = () => {
    if (!sasrExercise) return;
    stopPreviewPlayback();
    void pianoEngine.ensurePianoLoaded();
    const beatsPerBar = sasrSpec.timeSigs[0] === "3/4" ? 3 : sasrSpec.timeSigs[0] === "2/4" ? 2 : 4;
    const beatSec = 60 / sasrExercise.bpm;
    const countInMs = Math.round(beatsPerBar * beatSec * 1000);

    sasrMatchedIdsRef.current = new Set();
    sasrExtraCountRef.current = 0;
    sasrPrevKeysRef.current = new Set();
    sasrStartMsRef.current = performance.now() + countInMs;
    setSasrProgressPct(0);
    setSasrPhase("performing");

    // Strict non-pausing metronome ("never stop" rule)
    pianoEngine.startFreeMetronome(sasrExercise.bpm, beatsPerBar, 1, 0, () => {});
    const totalMs = Math.round(sasrExercise.durationSec * 1000);

    sasrIntervalRef.current = window.setInterval(() => {
      const elapsed = performance.now() - sasrStartMsRef.current;
      if (elapsed < 0) {
        setSasrProgressPct(0);
        return;
      }
      const pct = Math.min(100, Math.round((elapsed / Math.max(500, totalMs)) * 100));
      setSasrProgressPct(pct);
      if (elapsed >= totalMs + 350) {
        stopPreviewPlayback();
        const hits = sasrMatchedIdsRef.current.size;
        const total = Math.max(1, sasrExercise.notes.length);
        const penalty = sasrExtraCountRef.current * 0.35;
        const acc = Math.max(0, Math.min(100, Math.round((hits / (total + penalty)) * 1000) / 10));
        const passed = acc >= 80;
        const nextAccList = [...sasrAccList, acc];
        setSasrAccList(nextAccList);
        setSasrLastAcc(acc);
        setSasrLastPassed(passed);

        if (passed) {
          const nextPassed = sasrPassed + 1;
          const nextMaxTier = Math.max(sasrMaxTier, sasrTier);
          setSasrPassed(nextPassed);
          setSasrMaxTier(nextMaxTier);
          setSasrPhase("result");
        } else {
          const nextStrikes = sasrStrikes + 1;
          setSasrStrikes(nextStrikes);
          if (nextStrikes >= 3) {
            finalizeSasrAssessment(sasrMaxTier, nextAccList, sasrPassed);
          } else {
            setSasrPhase("result");
          }
        }
      }
    }, 50);
  };

  // 20-second silent scan countdown timer
  useEffect(() => {
    if (activeModal !== "sight_reading" || srSubMode !== "sasr" || sasrPhase !== "scanning") return;
    const id = window.setInterval(() => {
      setSasrScanSec((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          beginSasrPerformance();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeModal, srSubMode, sasrPhase, sasrExercise]);

  // Real-time strict-clock MIDI grading during SASR performance
  useEffect(() => {
    if (activeModal !== "sight_reading" || srSubMode !== "sasr" || sasrPhase !== "performing" || !sasrExercise) {
      return;
    }
    const prev = sasrPrevKeysRef.current;
    const cur = new Set(livePressedPitches);
    const nowRelSec = (performance.now() - sasrStartMsRef.current) / 1000;
    const tol = 0.28; // generous 280ms sight-reading window around strict beat

    cur.forEach((p) => {
      if (prev.has(p)) return;
      if (nowRelSec < -0.3) return;
      // Match nearest unscored note of same pitch within window
      let bestId: string | null = null;
      let bestErr = tol;
      for (const n of sasrExercise.notes) {
        if (sasrMatchedIdsRef.current.has(n.id)) continue;
        if (n.pitch !== p) continue;
        const err = Math.abs(n.onset - nowRelSec);
        if (err <= bestErr) {
          bestErr = err;
          bestId = n.id;
        }
      }
      if (bestId) {
        sasrMatchedIdsRef.current.add(bestId);
      } else {
        sasrExtraCountRef.current += 1;
      }
    });
    sasrPrevKeysRef.current = cur;
  }, [livePressedPitches, activeModal, srSubMode, sasrPhase, sasrExercise]);

  const regenerateSightReading = (
    next?: Partial<{ level: 1 | 2 | 3 | 4 | 5; keyPc: number; timeSig: "4/4" | "3/4" | "2/4"; bars: 4 | 8; bpm: number }>
  ) => {
    stopPreviewPlayback();
    const lv = next?.level ?? srLevel;
    const kp = next?.keyPc ?? srKeyPc;
    const ts = next?.timeSig ?? srTimeSig;
    const br = next?.bars ?? srBars;
    const bp = next?.bpm ?? srBpm;
    setSrExercise(generateSightReadingExercise({ level: lv, keyPc: kp, timeSig: ts, bars: br, bpm: bp }));
  };

  const toggleListenSightReading = () => {
    if (!srExercise) return;
    if (srPlaying) {
      stopPreviewPlayback();
      return;
    }
    setSrPlaying(true);
    void pianoEngine.ensurePianoLoaded().then(() => {
      srExercise.notes.forEach((n) => {
        const id = window.setTimeout(() => {
          pianoEngine.playLiveNote(n.pitch, n.velocity, Math.max(0.12, n.offset - n.onset));
        }, Math.round(n.onset * 1000));
        srTimersRef.current.push(id);
      });
      const endId = window.setTimeout(() => setSrPlaying(false), Math.round(srExercise.durationSec * 1000));
      srTimersRef.current.push(endId);
    });
  };

  const playEarQuestion = (q: EarQuestion) => {
    stopPreviewPlayback();
    void pianoEngine.ensurePianoLoaded().then(() => {
      const gapMs = q.mode === "intervals" ? 620 : q.mode === "chords" ? 0 : 780;
      q.playbackSteps.forEach((stepPitches, idx) => {
        const id = window.setTimeout(() => {
          pianoEngine.playChordPreview(stepPitches, q.mode === "chords" ? 18 : 12, 0.95);
        }, idx * gapMs);
        srTimersRef.current.push(id);
      });
    });
  };

  const nextEarQuestion = (modeOverride?: EarDrillMode) => {
    const m = modeOverride ?? earMode;
    const q = generateEarQuestion(m);
    setEarQ(q);
    setEarSelected(null);
    playEarQuestion(q);
  };

  const submitEarAnswer = (choiceId: string) => {
    if (!earQ || earSelected !== null) return;
    setEarSelected(choiceId);
    setEarTotal((t) => t + 1);
    if (choiceId === earQ.answerId) {
      setEarCorrect((c) => c + 1);
      setEarStreak((s) => s + 1);
    } else {
      setEarStreak(0);
    }
  };

  // Allow answering Interval Ear Trainer by playing the target pitch on USB MIDI / on-screen piano!
  useEffect(() => {
    if (activeModal !== "ear_trainer" || !earQ || earSelected !== null) return;
    if (earQ.mode === "intervals" && earQ.expectedPitchClassSet?.length === 1 && livePressedPitches.length > 0) {
      const lastPc = ((livePressedPitches[livePressedPitches.length - 1] % 12) + 12) % 12;
      if (lastPc === earQ.expectedPitchClassSet[0]) {
        submitEarAnswer(earQ.answerId);
      }
    }
  }, [livePressedPitches, activeModal, earQ, earSelected]);

  if (!activeModal) return null;

  return (
    <div
      onClick={() => setTrainerModal(null)}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/68 backdrop-blur-[3px] p-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="surface-popover w-[940px] max-w-[94vw] max-h-[88vh] rounded-xl flex flex-col overflow-hidden"
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between px-5 h-[56px] border-b border-[var(--color-border-hairline)] shrink-0">
          <div className="flex items-center gap-3">
            <div className="surface-recessed flex p-[3px] rounded-full">
              <button
                onClick={() => {
                  setTrainerModal("sight_reading");
                  if (!srExercise) regenerateSightReading();
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13.5px] font-medium cursor-pointer transition-colors ${
                  activeModal === "sight_reading"
                    ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                    : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                }`}
              >
                <Eye className="w-4 h-4" />
                Sight-Reading
              </button>
              <button
                onClick={() => {
                  setTrainerModal("ear_trainer");
                  if (!earQ) nextEarQuestion();
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13.5px] font-medium cursor-pointer transition-colors ${
                  activeModal === "ear_trainer"
                    ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                    : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                }`}
              >
                <Ear className="w-4 h-4" />
                Ear Trainer
              </button>
            </div>
          </div>

          <button
            onClick={() => setTrainerModal(null)}
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* BODY 1: SIGHT-READING STUDIO (FREE GENERATOR + SASR ADAPTIVE BENCHMARK) */}
        {activeModal === "sight_reading" && (
          <div className="flex flex-col flex-1 min-h-0 p-5 gap-4 overflow-y-auto">
            {/* Sub-Mode Switch: Free Practice vs SASR Adaptive Benchmark */}
            <div className="flex items-center justify-between gap-3">
              <div className="surface-recessed flex p-[2px] rounded-full">
                <button
                  type="button"
                  onClick={() => {
                    stopPreviewPlayback();
                    setSrSubMode("free");
                  }}
                  className={`px-3 py-1 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors ${
                    srSubMode === "free" ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]" : "text-[var(--color-text-muted)]"
                  }`}
                >
                  Free Generator
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopPreviewPlayback();
                    setSrSubMode("sasr");
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors ${
                    srSubMode === "sasr" ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold" : "text-[var(--color-text-muted)]"
                  }`}
                >
                  <Award className="w-3.5 h-3.5" />
                  SASR Benchmark
                </button>
              </div>

              {sasrHistory?.best_score && (
                <div className="flex items-center gap-3 mono-num text-[12.5px] text-[var(--color-text-secondary)]">
                  <span>
                    Best SASR: <strong className="text-[var(--tone-good)]">{sasrHistory.best_score}</strong>
                  </span>
                  {sasrHistory.latest_score && (
                    <span>
                      Latest: <strong className="text-[var(--color-text-primary)]">{sasrHistory.latest_score}</strong>
                    </span>
                  )}
                </div>
              )}
            </div>

            {srSubMode === "free" ? (
              <>
            {/* Compact Generator Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="surface-recessed flex p-[2px] rounded-full">
                  {([1, 2, 3, 4, 5] as const).map((lv) => (
                    <button
                      key={lv}
                      onClick={() => {
                        setSrLevel(lv);
                        regenerateSightReading({ level: lv });
                      }}
                      className={`px-2.5 py-1 rounded-full mono-num text-[13px] cursor-pointer ${
                        srLevel === lv ? "key key-ivory key-sm bg-[var(--accent)] text-[var(--accent-ink)] font-semibold" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      G{lv}
                    </button>
                  ))}
                </div>

                <StudioSelect
                  value={String(srKeyPc)}
                  className="w-[116px]"
                  options={CIRCLE_OF_FIFTHS.map((k) => ({
                    value: String(k.pc),
                    label: `${k.majorLabel} Major`,
                  }))}
                  onChange={(v) => {
                    const pc = Number(v);
                    setSrKeyPc(pc);
                    regenerateSightReading({ keyPc: pc });
                  }}
                />

                <StudioSelect<"4/4" | "3/4" | "2/4">
                  value={srTimeSig}
                  mono
                  className="w-[78px]"
                  options={[
                    { value: "4/4", label: "4/4" },
                    { value: "3/4", label: "3/4" },
                    { value: "2/4", label: "2/4" },
                  ]}
                  onChange={(v) => {
                    setSrTimeSig(v);
                    regenerateSightReading({ timeSig: v });
                  }}
                />

                <div className="surface-recessed flex p-[2px] rounded-full">
                  {([4, 8] as const).map((b) => (
                    <button
                      key={b}
                      onClick={() => {
                        setSrBars(b);
                        regenerateSightReading({ bars: b });
                      }}
                      className={`px-2.5 py-1 rounded-full mono-num text-[13px] cursor-pointer ${
                        srBars === b ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)] font-medium" : "text-[var(--color-text-muted)]"
                      }`}
                    >
                      {b} bars
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => regenerateSightReading()}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[13.5px] font-medium text-[var(--color-text-primary)] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  New Score
                </button>
                <button
                  onClick={toggleListenSightReading}
                  className="key surface-raised inline-flex items-center gap-1.5 h-[34px] px-3 rounded-md hover:bg-[var(--fill-hover)] text-[13.5px] font-medium text-[var(--color-text-primary)] cursor-pointer"
                >
                  {srPlaying ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  {srPlaying ? "Stop" : "Listen"}
                </button>
                <button
                  onClick={() => {
                    if (!srExercise) return;
                    stopPreviewPlayback();
                    loadGeneratedExercise(srExercise);
                    setTrainerModal(null);
                  }}
                  className="inline-flex items-center gap-1.5 h-[34px] px-3.5 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13.5px] font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Practice in Studio
                </button>
              </div>
            </div>

            {/* Archival Ivory Engraved Sight-Reading Sheet */}
            <div className="rounded-lg bg-[var(--color-paper-ivory)] p-5 min-h-[290px] overflow-auto border border-black/15">
              <div className="flex items-center justify-between text-[12.5px] text-[#5c5952] mb-2">
                <span className="font-medium">{srExercise?.title}</span>
                <span className="mono-num">♩ = {srBpm}</span>
              </div>
              <div ref={srStageRef} className="verovio-stage" />
            </div>

            <div className="flex items-center justify-between text-[12.5px] text-[var(--color-text-muted)]">
              <span>
                Click <strong>Practice in Studio</strong> to load this fresh exercise into the Falling Roll with Wait Mode & live MIDI grading.
              </span>
              <div className="flex items-center gap-2">
                <span>Tempo</span>
                <input
                  type="number"
                  min={45}
                  max={150}
                  value={srBpm}
                  onChange={(e) => {
                    const v = Math.max(45, Math.min(150, Number(e.target.value) || 76));
                    setSrBpm(v);
                    regenerateSightReading({ bpm: v });
                  }}
                  className="w-[62px] h-[28px] px-2 rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)] mono-num text-[13px] text-[var(--color-text-primary)] outline-none"
                />
              </div>
            </div>
              </>
            ) : (
              /* SASR-STYLE COMPUTER-ADAPTIVE SIGHT-READING ASSESSMENT */
              <div className="flex flex-col gap-4">
                {sasrPhase === "idle" && (
                  <div className="surface-recessed rounded-lg p-6 flex flex-col items-center text-center gap-4">
                    <Award className="w-9 h-9 text-[var(--color-lh-bright)]" />
                    <div className="space-y-1 max-w-[560px]">
                      <h3 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
                        Adaptive Sight-Reading Benchmark (SASR-Style)
                      </h3>
                      <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                        You get a <strong>20-second silent scan</strong> for each fresh excerpt, then a strict
                        non-pausing metronome. Score ≥80% to climb tiers (Prep → Conservatory); 3 strikes ends the test
                        and logs your 100–1900 Sight-Reading Rating.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={startNewSasrAssessment}
                      className="inline-flex items-center gap-2 h-[40px] px-5 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[14px] font-semibold cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      Start Assessment
                    </button>

                    {/* Longitudinal SASR Score History Chart */}
                    {sasrHistory && sasrHistory.history.length > 0 && (
                      <div className="w-full max-w-[560px] pt-3 border-t border-[var(--color-border-hairline)] space-y-2">
                        <div className="flex items-center justify-between text-[12px] text-[var(--color-text-muted)] mono-num">
                          <span>Longitudinal Rating ({sasrHistory.attempt_count} runs)</span>
                          <span>Best {sasrHistory.best_score} / 1900</span>
                        </div>
                        <svg viewBox="0 0 420 76" className="w-full h-[76px] rounded-sm bg-[var(--fill)] border border-[var(--color-border-hairline)]">
                          {(() => {
                            const pts = sasrHistory.history;
                            const minS = Math.max(100, Math.min(...pts.map((p) => p.score)) - 100);
                            const maxS = Math.min(1900, Math.max(...pts.map((p) => p.score)) + 100);
                            const span = Math.max(150, maxS - minS);
                            const coords = pts.map((p, idx) => {
                              const x = pts.length === 1 ? 210 : 18 + (idx / (pts.length - 1)) * 384;
                              const y = 64 - ((p.score - minS) / span) * 50;
                              return { x, y, score: p.score };
                            });
                            const poly = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
                            return (
                              <>
                                {coords.length > 1 && (
                                  <polyline
                                    fill="none"
                                    stroke="#48b884"
                                    strokeWidth="2"
                                    points={poly}
                                  />
                                )}
                                {coords.map((c, i) => (
                                  <circle key={i} cx={c.x} cy={c.y} r="3.5" fill="#eceae4" />
                                ))}
                              </>
                            );
                          })()}
                        </svg>
                      </div>
                    )}
                  </div>
                )}

                {(sasrPhase === "scanning" || sasrPhase === "performing" || sasrPhase === "result") && sasrExercise && (
                  <>
                    {/* Live Benchmark HUD */}
                    <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg surface-recessed">
                      <div className="flex items-center gap-3 mono-num text-[13px]">
                        <span className="font-semibold text-[var(--color-text-primary)]">{sasrSpec.label}</span>
                        <span className="text-[var(--color-text-muted)]">♩ = {sasrExercise.bpm}</span>
                        <span className="text-[var(--tone-good)]">Passed: {sasrPassed}</span>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1" title="3 strikes ends assessment">
                          {[0, 1, 2].map((idx) => (
                            <ShieldAlert
                              key={idx}
                              className={`w-4 h-4 ${
                                idx < sasrStrikes ? "text-[var(--tone-bad)]" : "text-[var(--fill-strong)]"
                              }`}
                            />
                          ))}
                        </div>

                        {sasrPhase === "scanning" && (
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 mono-num text-[13px] font-semibold text-[var(--color-lh-bright)]">
                              <Timer className="w-3.5 h-3.5" />
                              Scan: {sasrScanSec}s
                            </span>
                            <button
                              type="button"
                              onClick={beginSasrPerformance}
                              className="h-[28px] px-2.5 rounded-sm key key-ivory key-sm bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
                            >
                              Start Now
                            </button>
                          </div>
                        )}

                        {sasrPhase === "performing" && (
                          <span className="inline-flex items-center gap-1.5 mono-num text-[12.5px] font-semibold text-[var(--tone-good)]">
                            <span className="w-2 h-2 rounded-full bg-[var(--color-midi-hit)] animate-pulse" />
                            Playing · {sasrProgressPct}%
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => finalizeSasrAssessment(sasrMaxTier, sasrAccList, sasrPassed)}
                          className="key key-sm surface-raised h-[28px] px-2.5 rounded-sm text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
                        >
                          End Test
                        </button>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full h-1.5 rounded-full bg-[var(--fill-hover)] overflow-hidden">
                      <div
                        className={`h-full transition-all duration-100 ${
                          sasrPhase === "scanning" ? "bg-[var(--color-lh)]" : "bg-[var(--color-midi-hit)]"
                        }`}
                        style={{
                          width: `${sasrPhase === "scanning" ? (sasrScanSec / 20) * 100 : sasrProgressPct}%`,
                        }}
                      />
                    </div>

                    {/* Archival Ivory Engraved Excerpt */}
                    <div className="rounded-lg bg-[var(--color-paper-ivory)] p-5 min-h-[260px] overflow-auto border border-black/15">
                      <div className="flex items-center justify-between text-[12.5px] text-[#5c5952] mb-2">
                        <span className="font-medium">{sasrExercise.title}</span>
                        <span className="mono-num">
                          {sasrPhase === "scanning"
                            ? "Silent scan — check key, meter & patterns"
                            : "Strict tempo — play on your MIDI keyboard"}
                        </span>
                      </div>
                      <div ref={sasrStageRef} className="verovio-stage" />
                    </div>

                    {/* Inter-Excerpt Result Banner */}
                    {sasrPhase === "result" && sasrLastAcc !== null && (
                      <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[var(--fill)] border border-[var(--color-border-strong)]">
                        <div className="text-[13.5px]">
                          <strong className={sasrLastPassed ? "text-[var(--tone-good)]" : "text-[var(--tone-bad)]"}>
                            {sasrLastPassed ? "Passed!" : "Strike recorded"} ({sasrLastAcc.toFixed(1)}%)
                          </strong>
                          <span className="text-[var(--color-text-secondary)] ml-2">
                            {sasrLastPassed
                              ? `Advancing to Tier ${Math.min(15, sasrTier + (sasrLastAcc >= 95 ? 2 : 1))}`
                              : `${3 - sasrStrikes} strike${3 - sasrStrikes === 1 ? "" : "s"} remaining`}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const nextTier = sasrLastPassed
                              ? Math.min(15, sasrTier + (sasrLastAcc >= 95 ? 2 : 1))
                              : Math.max(1, sasrTier - 1);
                            launchSasrExcerpt(nextTier);
                          }}
                          className="h-[34px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13px] font-semibold cursor-pointer"
                        >
                          Next Excerpt →
                        </button>
                      </div>
                    )}
                  </>
                )}

                {sasrPhase === "finished" && sasrFinalScore !== null && (
                  <div className="surface-recessed rounded-lg p-6 flex flex-col items-center text-center gap-3">
                    <span className="text-[12px] text-[var(--color-text-muted)]">
                      Assessment Complete
                    </span>
                    <div className="mono-num text-[42px] font-bold text-[var(--tone-good)] leading-none">
                      {sasrFinalScore}
                    </div>
                    <p className="text-[13px] text-[var(--color-text-secondary)] mono-num">
                      Max Tier {sasrMaxTier} · {sasrPassed} Excerpts Passed · Avg{" "}
                      {sasrAccList.length
                        ? (sasrAccList.reduce((a, b) => a + b, 0) / sasrAccList.length).toFixed(1)
                        : "0.0"}
                      %
                    </p>
                    <button
                      type="button"
                      onClick={startNewSasrAssessment}
                      className="mt-2 inline-flex items-center gap-2 h-[36px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[13.5px] font-semibold cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Take Again
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* BODY 2: INTERACTIVE EAR TRAINER */}
        {activeModal === "ear_trainer" && earQ && (
          <div className="flex flex-col flex-1 min-h-0 p-5 gap-5 overflow-y-auto">
            <div className="flex items-center justify-between gap-3">
              <div className="surface-recessed flex p-[3px] rounded-full">
                {(
                  [
                    { id: "intervals", label: "Intervals" },
                    { id: "chords", label: "Chord Qualities" },
                    { id: "progressions", label: "Progressions" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      setEarMode(m.id);
                      nextEarQuestion(m.id);
                    }}
                    className={`px-3 py-1.5 rounded-full text-[13.5px] font-medium cursor-pointer transition-colors ${
                      earMode === m.id
                        ? "key key-sm bg-[var(--fill-strong)] text-[var(--color-text-primary)]"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-4 mono-num text-[13.5px]">
                <span className="text-[var(--color-text-secondary)]">
                  Score:{" "}
                  <strong className="text-[var(--color-text-primary)]">
                    {earCorrect}/{earTotal}
                  </strong>
                  {earTotal > 0 ? ` (${Math.round((earCorrect / earTotal) * 100)}%)` : ""}
                </span>
                <span className="flex items-center gap-1 text-[var(--color-lh-bright)] font-semibold">
                  <Flame className="w-4 h-4" />
                  {earStreak}
                </span>
              </div>
            </div>

            {/* Prompt & Replay Card */}
            <div className="surface-recessed rounded-lg p-6 flex flex-col items-center justify-center gap-3 text-center">
              <p className="text-[15px] font-medium text-[var(--color-text-primary)]">{earQ.promptLabel}</p>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => playEarQuestion(earQ)}
                  className="inline-flex items-center gap-2 h-[38px] px-4 rounded-md key key-ivory bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] text-[14px] font-semibold cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  Replay Sound
                </button>
                {earSelected !== null && (
                  <button
                    onClick={() => nextEarQuestion()}
                    className="key surface-raised inline-flex items-center gap-1.5 h-[38px] px-4 rounded-md hover:bg-[var(--fill-hover)] text-[14px] font-medium text-[var(--color-text-primary)] cursor-pointer"
                  >
                    Next Question →
                  </button>
                )}
              </div>
              {earQ.mode === "intervals" && earSelected === null && (
                <p className="text-[12px] text-[var(--color-text-muted)]">
                  Tip: Click an answer below or play the upper note on your connected MIDI piano.
                </p>
              )}
              {earSelected !== null && (
                <p
                  className={`text-[13.5px] font-medium ${
                    earSelected === earQ.answerId ? "text-[var(--tone-good)]" : "text-[var(--tone-bad)]"
                  }`}
                >
                  {earSelected === earQ.answerId
                    ? `Correct — ${earQ.answerLabel}!`
                    : `Not quite — that was ${earQ.answerLabel}.`}
                </p>
              )}
            </div>

            {/* Answer Choice Grid */}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              {earQ.choices.map((c) => {
                const isAnswer = c.id === earQ.answerId;
                const isPicked = c.id === earSelected;
                let cls =
                  "surface-raised text-[var(--color-text-primary)] hover:bg-[var(--fill-hover)]";
                if (earSelected !== null) {
                  if (isAnswer) cls = "bg-[var(--color-midi-hit)]/20 border border-[var(--color-midi-hit)]/70 text-[var(--tone-good)]";
                  else if (isPicked) cls = "bg-[var(--color-midi-miss)]/20 border border-[var(--color-midi-miss)]/70 text-[var(--tone-bad)]";
                  else cls = "surface-recessed text-[var(--color-text-muted)] opacity-55";
                }
                return (
                  <button
                    key={c.id}
                    onClick={() => submitEarAnswer(c.id)}
                    className={`flex items-center justify-center gap-1.5 h-[42px] px-3 rounded-md text-[13.5px] font-medium cursor-pointer transition-colors ${cls}`}
                  >
                    {earSelected !== null && isAnswer && <Check className="w-4 h-4 shrink-0" />}
                    <span className="truncate">{c.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
