"""Lazy singleton Resona-AMT V1.0 engine & waveform analyzer."""

from __future__ import annotations

import gc
import threading
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np

try:
    import torch
except ImportError:  # pragma: no cover - optional for MIDI/MusicXML-only setups
    torch = None  # type: ignore[assignment]

from app.core.config import find_default_checkpoint

_lock = threading.Lock()
_transcribers: Dict[str, object] = {}


def _get_torch():
    global torch
    if torch is None:
        try:
            import importlib
            importlib.invalidate_caches()
            import torch as _torch

            torch = _torch
        except ImportError:
            return None
    return torch


def _cuda_available() -> bool:
    t = _get_torch()
    return bool(t is not None and t.cuda.is_available())


def get_hardware_info() -> Dict[str, object]:
    t = _get_torch()
    has_cuda = bool(t is not None and t.cuda.is_available())
    gpu_name = t.cuda.get_device_name(0) if (has_cuda and t is not None) else None
    ckpt = find_default_checkpoint()
    return {
        "cuda_available": has_cuda,
        "gpu_name": gpu_name,
        "default_device": "cuda" if has_cuda else "cpu",
        "checkpoint_local": str(ckpt) if ckpt else None,
        "model_version": "Resona-AMT V1.0 (9.7M)",
    }


def get_transcriber(device: Optional[str] = None):
    """Return a cached `ResonaTranscriber` for the requested device ('cuda' or 'cpu')."""
    from resona_amt import ResonaTranscriber

    eff_dev = device or ("cuda" if _cuda_available() else "cpu")
    if eff_dev == "cuda" and not _cuda_available():
        eff_dev = "cpu"

    with _lock:
        if eff_dev not in _transcribers:
            ckpt = find_default_checkpoint()
            _transcribers[eff_dev] = ResonaTranscriber(
                checkpoint=ckpt,
                device=eff_dev,
            )
        return _transcribers[eff_dev]


def release_gpu_transcriber() -> None:
    """Release cached CUDA transcriber so heavy pre-stages (e.g. stem separation) get full 6 GB VRAM."""
    with _lock:
        removed = _transcribers.pop("cuda", None)
    if removed is not None:
        del removed
    gc.collect()
    if _cuda_available() and torch is not None:
        torch.cuda.empty_cache()


def compute_waveform_peaks(audio_path: Path, num_bars: int = 240) -> List[float]:
    """Compute normalized RMS/peak envelope bars `[0.0 .. 1.0]` for the timeline scrubber."""
    try:
        from resona_amt.infer import load_audio_mono

        wav = load_audio_mono(audio_path, target_sr=16000)
    except ImportError:
        import soundfile as sf

        data, _sr = sf.read(str(audio_path), always_2d=True)
        wav = np.mean(data, axis=1).astype(np.float32)

    if len(wav) == 0:
        return [0.0] * num_bars
    chunk = max(1, len(wav) // num_bars)
    trimmed = wav[: chunk * num_bars]
    frames = trimmed.reshape(num_bars, chunk)
    peaks = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    mx = float(np.max(peaks)) or 1.0
    return [round(float(min(1.0, p / mx)), 3) for p in peaks]
