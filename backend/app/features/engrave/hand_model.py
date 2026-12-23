"""PM2S Neural Hand-Part Predictor (ONNX Runtime, CPU <30ms).

Uses `RNNHandPartModel` from PM2S (Liu et al., ISMIR 2022; code MIT, ONNX weights
from `bulpara/piano-to-score-onnx`, CC BY 4.0) trained directly on unquantized
expressive piano performance MIDI.

Verified polarity: output `p_left in [0, 1]` is `P(Left Hand | note)`;
`P(Right Hand | note) = 1.0 - p_left`.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Dict, List, Optional, Sequence

import numpy as np

from app.core.config import MODELS_DIR, ensure_data_dirs

logger = logging.getLogger(__name__)

_PM2S_REPO = "bulpara/piano-to-score-onnx"
_PM2S_FILENAME = "pm2s-hand.onnx"

_LOCK = threading.Lock()
_SESSION = None
_TRIED_LOAD = False


def get_pm2s_hand_path() -> Optional[Path]:
    """Return local cached path to `pm2s-hand.onnx`, downloading once if available."""
    ensure_data_dirs()
    local_path = MODELS_DIR / _PM2S_FILENAME
    if local_path.exists() and local_path.stat().st_size > 1_000_000:
        return local_path
    try:
        from huggingface_hub import hf_hub_download

        downloaded = hf_hub_download(
            repo_id=_PM2S_REPO,
            filename=_PM2S_FILENAME,
            local_dir=str(MODELS_DIR),
        )
        p = Path(downloaded)
        if p.exists():
            return p
    except Exception as exc:
        logger.warning("Could not fetch pm2s-hand.onnx (falling back to Viterbi DP): %s", exc)
    return None


def _get_session():
    global _SESSION, _TRIED_LOAD
    if _SESSION is not None:
        return _SESSION
    with _LOCK:
        if _SESSION is not None or _TRIED_LOAD:
            return _SESSION
        _TRIED_LOAD = True
        model_path = get_pm2s_hand_path()
        if model_path is None:
            return None
        try:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 4
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            _SESSION = ort.InferenceSession(
                str(model_path),
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
            logger.info("Loaded PM2S neural hand model: %s", model_path)
        except Exception as exc:
            logger.warning("Failed to initialize pm2s-hand.onnx: %s", exc)
            _SESSION = None
        return _SESSION


def _encode_note_sequence(pitches: np.ndarray, onsets: np.ndarray, durations: np.ndarray, velocities: np.ndarray) -> np.ndarray:
    """Exact 531-dim feature encoding matching `cheriell/PM2S` `encode_note_sequence`."""
    n = len(pitches)
    feat = np.zeros((1, n, 531), dtype=np.float32)

    p_clamped = np.clip(pitches.astype(np.int64), 0, 127)
    shifts = np.zeros(n, dtype=np.float64)
    if n > 1:
        shifts[1:] = np.clip(onsets[1:] - onsets[:-1], 0.0, 4.0)
    shift_bins = np.clip(np.round(shifts / 0.01).astype(np.int64), 0, 400)

    idx = np.arange(n)
    feat[0, idx, p_clamped] = 1.0
    feat[0, idx, 128 + shift_bins] = 1.0
    feat[0, idx, 529] = np.maximum(0.01, durations).astype(np.float32)
    feat[0, idx, 530] = np.clip(velocities.astype(np.float32), 0.0, 127.0) / 127.0
    return feat


def predict_left_hand_probs(notes: Sequence[Dict]) -> Optional[List[float]]:
    """Return `P(Left Hand)` in `[0, 1]` for every note in `notes`, preserving input order.

    Returns `None` if ONNX Runtime or `pm2s-hand.onnx` is unavailable.
    """
    if not notes:
        return []
    sess = _get_session()
    if sess is None:
        return None

    # PM2S expects notes sorted by (onset, pitch)
    order = sorted(range(len(notes)), key=lambda i: (float(notes[i]["onset"]), int(notes[i]["pitch"])))
    pitches = np.array([int(notes[i]["pitch"]) for i in order], dtype=np.int64)
    onsets = np.array([float(notes[i]["onset"]) for i in order], dtype=np.float64)
    durations = np.array([max(0.01, float(notes[i]["offset"]) - float(notes[i]["onset"])) for i in order], dtype=np.float32)
    velocities = np.array([float(notes[i].get("velocity", 80)) for i in order], dtype=np.float32)

    n = len(order)
    probs_sorted = np.zeros(n, dtype=np.float32)

    # Run in overlapping chunks for very long concert works (>2000 notes)
    chunk_size = 1600
    overlap = 200
    if n <= chunk_size:
        feat = _encode_note_sequence(pitches, onsets, durations, velocities)
        probs_sorted = sess.run(None, {"feat": feat})[0][0, :, 0]
    else:
        weights = np.zeros(n, dtype=np.float32)
        start = 0
        while start < n:
            end = min(n, start + chunk_size)
            feat = _encode_note_sequence(
                pitches[start:end],
                onsets[start:end],
                durations[start:end],
                velocities[start:end],
            )
            out = sess.run(None, {"feat": feat})[0][0, :, 0]
            # Taper overlap edges smoothly
            w = np.ones(end - start, dtype=np.float32)
            if start > 0:
                ramp = min(overlap, len(w))
                w[:ramp] = np.linspace(0.1, 1.0, ramp, dtype=np.float32)
            if end < n:
                ramp = min(overlap, len(w))
                w[-ramp:] = np.linspace(1.0, 0.1, ramp, dtype=np.float32)
            probs_sorted[start:end] += out * w
            weights[start:end] += w
            if end == n:
                break
            start = end - overlap
        probs_sorted /= np.maximum(weights, 1e-6)

    result = [0.5] * n
    for sorted_pos, orig_idx in enumerate(order):
        result[orig_idx] = float(np.clip(probs_sorted[sorted_pos], 1e-4, 1.0 - 1e-4))
    return result
