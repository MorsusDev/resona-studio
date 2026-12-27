"""Rubato-Aware Beat & Downbeat Tracking for Resona Studio.

Dual-engine design:
1. Audio tracks -> `CPJKU/beat_this` (`File2Beats(dbn=False)`, MIT) trained on expressive classical
   piano rubato (ASAP) + diverse modern genres.
2. MIDI-only tracks (or Beat This! fallback) -> `pm2s-beat.onnx` + `pm2s-timesig.onnx` from
   `bulpara/piano-to-score-onnx` (reusing the exact 531-dim performance encoder from `hand_model.py`).

Produces a sanitized, strictly monotonic `beat_grid` whose measure boundaries anchor to real
downbeats while guaranteeing every MusicXML measure has exact valid beat counts.
"""

from __future__ import annotations

import gc
import logging
import math
import statistics
import threading
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from app.core.config import MODELS_DIR, ensure_data_dirs
from app.features.engrave.hand_model import _encode_note_sequence

logger = logging.getLogger(__name__)

_PM2S_REPO = "bulpara/piano-to-score-onnx"
_ONNX_LOCK = threading.Lock()
_BEAT_SESSION = None
_TIMESIG_SESSION = None
_TRIED_BEAT_ONNX = False


def _ensure_pm2s_file(filename: str) -> Optional[Path]:
    ensure_data_dirs()
    local_path = MODELS_DIR / filename
    if local_path.exists() and local_path.stat().st_size > 200_000:
        return local_path
    try:
        from huggingface_hub import hf_hub_download

        downloaded = hf_hub_download(repo_id=_PM2S_REPO, filename=filename, local_dir=str(MODELS_DIR))
        p = Path(downloaded)
        if p.exists():
            return p
    except Exception as exc:
        logger.warning("Could not fetch %s: %s", filename, exc)
    return None


def _get_pm2s_beat_sessions():
    global _BEAT_SESSION, _TIMESIG_SESSION, _TRIED_BEAT_ONNX
    if _BEAT_SESSION is not None:
        return _BEAT_SESSION, _TIMESIG_SESSION
    with _ONNX_LOCK:
        if _BEAT_SESSION is not None or _TRIED_BEAT_ONNX:
            return _BEAT_SESSION, _TIMESIG_SESSION
        _TRIED_BEAT_ONNX = True
        try:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 4
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

            beat_p = _ensure_pm2s_file("pm2s-beat.onnx")
            if beat_p is not None:
                _BEAT_SESSION = ort.InferenceSession(str(beat_p), sess_options=opts, providers=["CPUExecutionProvider"])
            ts_p = _ensure_pm2s_file("pm2s-timesig.onnx")
            if ts_p is not None:
                _TIMESIG_SESSION = ort.InferenceSession(str(ts_p), sess_options=opts, providers=["CPUExecutionProvider"])
        except Exception as exc:
            logger.warning("Failed to load PM2S beat ONNX sessions: %s", exc)
        return _BEAT_SESSION, _TIMESIG_SESSION


def track_audio_beats(
    audio_path: Path,
    device: Optional[str] = None,
    checkpoint: str = "final0",
) -> Optional[Tuple[List[float], List[float]]]:
    """Run `CPJKU/beat_this` (`dbn=False` for expressive rubato) on an audio file.

    Returns `(beats, downbeats)` in seconds, or `None` if `beat_this` is unavailable.
    Releases GPU cache cleanly afterwards to keep 6 GB GPUs healthy.
    """
    try:
        import torch
        from beat_this.inference import File2Beats  # type: ignore
    except Exception:
        return None

    eff_dev = device or ("cuda" if torch.cuda.is_available() else "cpu")
    if eff_dev == "cuda" and not torch.cuda.is_available():
        eff_dev = "cpu"

    tracker = None
    try:
        tracker = File2Beats(checkpoint_path=checkpoint, device=eff_dev, dbn=False)
        beats_arr, downbeats_arr = tracker(str(audio_path))
        beats = [float(x) for x in beats_arr]
        downbeats = [float(x) for x in downbeats_arr]
        return beats, downbeats
    except Exception as exc:
        logger.warning("Beat This! failed on %s (%s): %s", audio_path.name, eff_dev, exc)
        return None
    finally:
        if tracker is not None:
            del tracker
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass


def track_midi_beats_pm2s(notes: Sequence[Dict]) -> Optional[Tuple[List[float], List[float], Optional[str]]]:
    """Predict beat/downbeat timestamps and meter hint from raw performance MIDI using PM2S ONNX."""
    if len(notes) < 8:
        return None
    beat_sess, ts_sess = _get_pm2s_beat_sessions()
    if beat_sess is None:
        return None

    order = sorted(range(len(notes)), key=lambda i: (float(notes[i]["onset"]), int(notes[i]["pitch"])))
    pitches = np.array([int(notes[i]["pitch"]) for i in order], dtype=np.int64)
    onsets = np.array([float(notes[i]["onset"]) for i in order], dtype=np.float64)
    durations = np.array([max(0.01, float(notes[i]["offset"]) - float(notes[i]["onset"])) for i in order], dtype=np.float32)
    velocities = np.array([float(notes[i].get("velocity", 80)) for i in order], dtype=np.float32)

    n = len(order)
    beat_probs = np.zeros(n, dtype=np.float32)
    db_probs = np.zeros(n, dtype=np.float32)
    ts_vals: List[float] = []

    chunk_size = 1600
    overlap = 200
    weights = np.zeros(n, dtype=np.float32)
    start = 0
    while start < n:
        end = min(n, start + chunk_size)
        feat = _encode_note_sequence(pitches[start:end], onsets[start:end], durations[start:end], velocities[start:end])
        b_out, d_out = beat_sess.run(None, {"feat": feat})
        b_seg = b_out[0]
        d_seg = d_out[0]
        w = np.ones(end - start, dtype=np.float32)
        if start > 0:
            ramp = min(overlap, len(w))
            w[:ramp] = np.linspace(0.1, 1.0, ramp, dtype=np.float32)
        if end < n:
            ramp = min(overlap, len(w))
            w[-ramp:] = np.linspace(1.0, 0.1, ramp, dtype=np.float32)
        beat_probs[start:end] += b_seg * w
        db_probs[start:end] += d_seg * w
        weights[start:end] += w

        if ts_sess is not None:
            ts_out = ts_sess.run(None, {"feat": feat})[0]
            ts_vals.append(float(np.mean(ts_out)))
        if end == n:
            break
        start = end - overlap

    beat_probs /= np.maximum(weights, 1e-6)
    db_probs /= np.maximum(weights, 1e-6)

    # Collapse chord notes within 70ms and extract peak beats & downbeats
    beats: List[float] = []
    downbeats: List[float] = []
    for i in range(n):
        t = float(onsets[i])
        if beat_probs[i] >= 0.45:
            if not beats or t - beats[-1] >= 0.22:
                beats.append(t)
        if db_probs[i] >= 0.35:
            if not downbeats or t - downbeats[-1] >= 0.55:
                downbeats.append(t)

    # PM2S timesig head outputs P(triple meter / 3-beat grouping) vs duple/quadruple
    ts_hint: Optional[str] = None
    if ts_vals:
        avg_ts = float(np.mean(ts_vals))
        if avg_ts >= 0.62:
            ts_hint = "3/4"
        elif avg_ts <= 0.38:
            ts_hint = "4/4"

    return beats, downbeats, ts_hint


def _dedup_times(times: Sequence[float], min_gap: float) -> List[float]:
    clean: List[float] = []
    for t in sorted(float(x) for x in times if x >= 0.0):
        if not clean or (t - clean[-1]) >= min_gap:
            clean.append(t)
    return clean


def _infer_meter_from_beats(
    beats: Sequence[float],
    downbeats: Sequence[float],
    requested_time_sig: Optional[str],
    pm2s_hint: Optional[str] = None,
) -> Tuple[str, int, int]:
    """Return `(time_signature, beats_num, beat_type)`.

    Respects explicit user time signatures (`"3/4"`, `"4/4"`, `"6/8"`, `"2/4"`).
    When `requested_time_sig` is `"auto"` or None, infers from downbeat beat-counts + PM2S hint.
    """
    if requested_time_sig and requested_time_sig.lower() != "auto" and "/" in requested_time_sig:
        try:
            num, den = [int(x) for x in requested_time_sig.split("/", 1)]
            if num in (2, 3, 4, 6) and den in (4, 8):
                return f"{num}/{den}", num, den
        except Exception:
            pass

    # Auto-detect from beat count between consecutive downbeats
    counts: List[int] = []
    for i in range(len(downbeats) - 1):
        d0, d1 = downbeats[i], downbeats[i + 1]
        if d1 - d0 < 0.45:
            continue
        cnt = sum(1 for b in beats if (d0 - 0.06) <= b < (d1 - 0.06))
        if cnt in (2, 3, 4, 6):
            counts.append(cnt)

    if counts:
        top_cnt, top_freq = Counter(counts).most_common(1)[0]
        if top_freq >= max(3, int(len(counts) * 0.35)):
            if top_cnt == 3:
                return "3/4", 3, 4
            if top_cnt == 6:
                return "6/8", 6, 8
            if top_cnt == 2:
                return "2/4", 2, 4
            return "4/4", 4, 4

    if pm2s_hint == "3/4":
        return "3/4", 3, 4
    return "4/4", 4, 4


def build_rubato_beat_grid(
    raw_beats: Sequence[float],
    raw_downbeats: Sequence[float],
    duration_sec: float,
    *,
    requested_time_sig: Optional[str] = "4/4",
    fallback_bpm: float = 110.0,
    source: str = "beat_this",
    pm2s_hint: Optional[str] = None,
    first_note_sec: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Sanitize raw beats/downbeats into a strictly monotonic, MusicXML-safe rubato `beat_grid`.

    Guarantees:
    - Measure 1 starts cleanly at `0.0s` (with an intro/anacrusis measure if downbeat 1 > 0.35s).
    - Every measure has an exact, valid number of musical beats matching `time_signature`.
    - Outlier micro-bars (<50% median) are merged and missed downbeats (>175% median) are subdivided.
    - Inner beat positions follow detected rubato beats when aligned within ±28%, else smoothly interpolate.
    """
    beats = _dedup_times(raw_beats, min_gap=0.18)
    downbeats = _dedup_times(raw_downbeats, min_gap=0.45)

    if len(beats) < 4 and len(downbeats) < 3:
        return None

    time_sig, beats_num, beat_type = _infer_meter_from_beats(beats, downbeats, requested_time_sig, pm2s_hint)
    # Number of beat slots per bar (quarter notes for X/4; dotted-quarter/8th for 6/8)
    bar_beats = beats_num if beat_type == 4 else (beats_num // 2 if beats_num == 6 else beats_num)
    quarters_per_bar = beats_num * (4.0 / beat_type)

    # If downbeats are too sparse (< 3), synthesize downbeats every `bar_beats` beats
    if len(downbeats) < 3 and len(beats) >= bar_beats * 2:
        downbeats = [beats[i] for i in range(0, len(beats), bar_beats)]

    if len(downbeats) < 2:
        return None

    # Compute typical bar duration from downbeat intervals
    bar_durs = [downbeats[i + 1] - downbeats[i] for i in range(len(downbeats) - 1) if 0.45 <= (downbeats[i + 1] - downbeats[i]) <= 8.0]
    if not bar_durs:
        return None
    median_bar_dur = float(statistics.median(bar_durs))

    # Sanity-check against musical tempo range [35..220 QPM]
    implied_qpm = (quarters_per_bar * 60.0) / max(0.35, median_bar_dur)
    if implied_qpm < 34.0:
        median_bar_dur *= 0.5
    elif implied_qpm > 225.0:
        median_bar_dur *= 2.0

    # Sanitize downbeat anchor sequence: reject too-short glitches, subdivide missed downbeats
    anchors: List[float] = [downbeats[0]]
    for d in downbeats[1:]:
        gap = d - anchors[-1]
        if gap < 0.52 * median_bar_dur:
            continue  # Spurious double downbeat
        if gap > 1.72 * median_bar_dur:
            # Missed downbeat(s): interpolate smoothly across the gap
            n_sub = max(2, min(8, int(round(gap / median_bar_dur))))
            for s in range(1, n_sub):
                anchors.append(anchors[-1] + (gap / n_sub))
        anchors.append(d)

    # Anchor Bar 1 cleanly: never prepend a bogus empty 240-BPM bar for leading recording silence
    if anchors[0] <= 0.38:
        if first_note_sec is None or first_note_sec <= 0.20:
            anchors[0] = 0.0
    elif first_note_sec is not None and first_note_sec >= anchors[0] - 0.14:
        # Pure leading silence before the first real downbeat -> start Bar 1 at the actual downbeat
        pass
    else:
        # Genuine pickup/anacrusis notes exist before anchors[0]
        lead = anchors[0]
        n_lead = max(1, min(4, int(round(lead / median_bar_dur))))
        lead_anchors = [lead * (k / n_lead) for k in range(n_lead)]
        anchors = lead_anchors + anchors

    # Extend cleanly to cover `duration_sec`
    end_target = max(duration_sec, anchors[-1] + 0.25)
    tail_bar = median_bar_dur
    if len(anchors) >= 3:
        tail_bar = float(statistics.median([anchors[-1] - anchors[-2], anchors[-2] - anchors[-3], median_bar_dur]))
    tail_bar = max(0.45, min(6.0, tail_bar))
    while anchors[-1] < end_target:
        anchors.append(anchors[-1] + tail_bar)

    # Build measure metadata and full monotonic beat-time array (length = n_measures * bar_beats + 1)
    measures: List[Dict[str, Any]] = []
    beat_times: List[float] = []
    measure_bpms: List[float] = []

    b_ptr = 0
    n_raw_beats = len(beats)
    n_measures = len(anchors) - 1

    for m_idx in range(n_measures):
        m_start = float(anchors[m_idx])
        m_end = float(anchors[m_idx + 1])
        m_dur = max(0.30, m_end - m_start)
        m_bpm = max(30.0, min(240.0, (quarters_per_bar * 60.0) / m_dur))
        measure_bpms.append(m_bpm)

        measures.append(
            {
                "number": m_idx + 1,
                "start_sec": round(m_start, 4),
                "end_sec": round(m_end, 4),
                "bpm": round(m_bpm, 2),
            }
        )

        # Collect raw beats inside this bar for fine inner-beat rubato alignment
        while b_ptr < n_raw_beats and beats[b_ptr] < m_start - 0.05:
            b_ptr += 1
        inner_raw: List[float] = []
        k = b_ptr
        while k < n_raw_beats and beats[k] < m_end - 0.05:
            inner_raw.append(beats[k])
            k += 1

        beat_times.append(round(m_start, 4))
        for b_slot in range(1, bar_beats):
            expected = m_start + m_dur * (b_slot / bar_beats)
            tol = (m_dur / bar_beats) * 0.28
            best_t = expected
            best_err = tol
            for rb in inner_raw:
                err = abs(rb - expected)
                if err < best_err:
                    best_err = err
                    best_t = rb
            # Enforce strict monotonicity
            prev_t = beat_times[-1]
            best_t = max(prev_t + 0.05, min(m_end - 0.05 * (bar_beats - b_slot), best_t))
            beat_times.append(round(best_t, 4))

    beat_times.append(round(float(anchors[-1]), 4))
    median_bpm = round(float(statistics.median(measure_bpms)) if measure_bpms else fallback_bpm, 1)

    return {
        "source": source,
        "time_signature": time_sig,
        "bar_beats": bar_beats,
        "median_bpm": median_bpm,
        "beats": beat_times,
        "downbeats": [round(float(a), 4) for a in anchors],
        "measures": measures,
    }


def detect_rubato_beat_grid(
    notes: Sequence[Dict],
    *,
    audio_path: Optional[Path] = None,
    device: Optional[str] = None,
    requested_time_sig: Optional[str] = "4/4",
    fallback_bpm: float = 110.0,
) -> Optional[Dict[str, Any]]:
    """High-level entry point: tracks rubato beats via Beat This! (audio) or PM2S ONNX (MIDI)."""
    duration_sec = max((float(n["offset"]) for n in notes), default=4.0)
    first_note_sec = min((float(n["onset"]) for n in notes), default=0.0) if notes else None

    # Gather PM2S meter hint quickly on CPU (<25ms) if meter is auto
    pm2s_res = None
    if audio_path is None or (requested_time_sig and requested_time_sig.lower() == "auto"):
        pm2s_res = track_midi_beats_pm2s(notes)

    if audio_path is not None and Path(audio_path).exists():
        audio_res = track_audio_beats(Path(audio_path), device=device)
        if audio_res is not None:
            beats, downbeats = audio_res
            grid = build_rubato_beat_grid(
                beats,
                downbeats,
                duration_sec,
                requested_time_sig=requested_time_sig,
                fallback_bpm=fallback_bpm,
                source="beat_this",
                pm2s_hint=pm2s_res[2] if pm2s_res else None,
                first_note_sec=first_note_sec,
            )
            if grid is not None:
                return grid

    # When Beat This! isn't installed or didn't produce a grid, prefer our deep-bass DP rubato
    # tracker (rubato-immune 3/4 vs 4/4 detection that handles sparse waltzes like Gymnopédie cleanly),
    # falling back to PM2S ONNX only if DP cannot lock.
    try:
        from app.features.engrave.notation import detect_meter_and_tempo, track_midi_beats_dp
        from app.features.engrave.service import estimate_bpm

        raw_bpm = estimate_bpm(notes)
        _, det_num, det_den, _, ref_bpm = detect_meter_and_tempo(
            notes, raw_bpm, requested_time_sig=requested_time_sig
        )
        dp_grid = track_midi_beats_dp(notes, ref_bpm, det_num, det_den, only_if_rubato=False)
        if dp_grid is not None:
            return dp_grid
    except Exception as exc:
        logger.debug("DP rubato beat tracker fallback skipped: %s", exc)

    if pm2s_res is None:
        pm2s_res = track_midi_beats_pm2s(notes)
    if pm2s_res is not None:
        beats, downbeats, ts_hint = pm2s_res
        return build_rubato_beat_grid(
            beats,
            downbeats,
            duration_sec,
            requested_time_sig=requested_time_sig,
            fallback_bpm=fallback_bpm,
            source="pm2s_midi",
            pm2s_hint=ts_hint,
            first_note_sec=first_note_sec,
        )
    return None


def build_tapped_beat_grid(
    tap_times: Sequence[float],
    notes: Sequence[Dict],
    duration_sec: float,
    *,
    requested_time_sig: str = "4/4",
    snap_to_onsets: bool = True,
    fallback_bpm: float = 110.0,
) -> Optional[Dict[str, Any]]:
    """Build a non-destructive rubato beat grid from user beat taps, optionally snapping each tap
    to the strongest nearby note onset (±85 ms) without altering any note or audio timestamps."""
    clean_taps = _dedup_times(tap_times, min_gap=0.16)
    if len(clean_taps) < 4:
        return None

    # Snap each tapped beat to weighted nearby note onsets for crisp barline alignment
    snapped: List[float] = []
    if snap_to_onsets and notes:
        onset_weights: List[Tuple[float, float]] = []
        for n in notes:
            t = float(n.get("onset", 0.0))
            w = 0.5 + (float(n.get("velocity", 80)) / 127.0)
            onset_weights.append((t, w))
        onset_weights.sort(key=lambda x: x[0])

        for tap in clean_taps:
            best_t = tap
            best_score = -1.0
            for nt, nw in onset_weights:
                if nt < tap - 0.085:
                    continue
                if nt > tap + 0.085:
                    break
                dist = abs(nt - tap)
                score = nw * (1.0 - dist / 0.095)
                if score > best_score:
                    best_score = score
                    best_t = nt
            if not snapped or best_t - snapped[-1] >= 0.14:
                snapped.append(best_t)
    else:
        snapped = list(clean_taps)

    if len(snapped) < 4:
        return None

    _, beats_num, beat_type = _infer_meter_from_beats(snapped, [], requested_time_sig)
    bar_beats = beats_num if beat_type == 4 else (beats_num // 2 if beats_num == 6 else beats_num)
    downbeats = [snapped[i] for i in range(0, len(snapped), max(1, bar_beats))]

    return build_rubato_beat_grid(
        snapped,
        downbeats,
        max(duration_sec, snapped[-1] + 0.5),
        requested_time_sig=requested_time_sig,
        fallback_bpm=fallback_bpm,
        source="user_tap",
    )
