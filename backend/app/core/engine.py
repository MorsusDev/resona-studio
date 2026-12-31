"""Lazy singleton Resona-AMT V1.0 engine & waveform analyzer."""

from __future__ import annotations

import gc
import logging
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional

import numpy as np

try:
    import torch
except ImportError:  # pragma: no cover - optional for MIDI/MusicXML-only setups
    torch = None  # type: ignore[assignment]

from app.core.config import find_default_checkpoint

logger = logging.getLogger(__name__)

# Unload cached model weights and hand GPU memory back after this long without a transcription
IDLE_RELEASE_SEC = 300.0

_lock = threading.Lock()
_transcribers: Dict[str, object] = {}
_active_sessions = 0
_idle_timer: Optional[threading.Timer] = None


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
    # ROCm builds of PyTorch expose AMD GPUs through the same `torch.cuda` API and "cuda" device name
    is_rocm = bool(has_cuda and getattr(t.version, "hip", None))
    ckpt = find_default_checkpoint()
    return {
        "cuda_available": has_cuda,
        "gpu_name": gpu_name,
        "gpu_backend": ("rocm" if is_rocm else "cuda") if has_cuda else None,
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


def _empty_gpu_cache() -> None:
    gc.collect()
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()


def _release_if_idle() -> None:
    global _idle_timer
    with _lock:
        if _active_sessions > 0:
            return
        _idle_timer = None
        _transcribers.clear()
    _empty_gpu_cache()


@contextmanager
def transcriber_session() -> Iterator[None]:
    """Keep cached transcribers alive during a job, then free them after `IDLE_RELEASE_SEC` idle."""
    global _active_sessions, _idle_timer
    with _lock:
        _active_sessions += 1
        if _idle_timer is not None:
            _idle_timer.cancel()
            _idle_timer = None
    try:
        yield
    finally:
        with _lock:
            _active_sessions -= 1
            last_out = _active_sessions == 0
            if last_out:
                _idle_timer = threading.Timer(IDLE_RELEASE_SEC, _release_if_idle)
                _idle_timer.daemon = True
                _idle_timer.start()
        if last_out:
            _empty_gpu_cache()


def _is_out_of_memory(exc: BaseException) -> bool:
    return isinstance(exc, RuntimeError) and "out of memory" in str(exc).lower()


def _set_low_memory_attention(enabled: bool) -> None:
    """Toggle chunked attention (needs `resona-amt` 1.0.1+; older installs just use smaller batches)."""
    try:
        from resona_amt.model import set_low_memory_attention
    except ImportError:
        return
    set_low_memory_attention(enabled)


def transcribe_with_fallback(
    transcriber: Any,
    audio_path: Path,
    *,
    on_retry: Optional[Callable[[str], None]] = None,
    **kwargs: Any,
) -> tuple[Any, Any]:
    """Transcribe on the GPU, stepping down to a smaller batch and then CPU when memory runs out.

    Returns `(result, transcriber)`, where `transcriber` is the one that actually produced the result.
    """
    on_cpu = getattr(transcriber.device, "type", str(transcriber.device)) == "cpu"
    attempts = [2] if on_cpu else [2, 1]
    for batch_size in attempts:
        low_memory = batch_size == 1
        if low_memory:
            _set_low_memory_attention(True)
        try:
            return transcriber.transcribe(audio_path, batch_size=batch_size, **kwargs), transcriber
        except RuntimeError as exc:
            if on_cpu or not _is_out_of_memory(exc):
                raise
            logger.warning("GPU ran out of memory at batch_size=%d: %s", batch_size, exc)
        finally:
            if low_memory:
                _set_low_memory_attention(False)
        # Outside the `except` block, so the traceback no longer pins the failed batch's tensors
        _empty_gpu_cache()
        if on_retry and batch_size == 2:
            on_retry("GPU memory is tight, retrying with a smaller batch...")

    if on_retry:
        on_retry("Not enough GPU memory, continuing on CPU (slower)...")
    del transcriber
    release_gpu_transcriber()
    cpu_transcriber = get_transcriber(device="cpu")
    return cpu_transcriber.transcribe(audio_path, batch_size=1, **kwargs), cpu_transcriber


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
