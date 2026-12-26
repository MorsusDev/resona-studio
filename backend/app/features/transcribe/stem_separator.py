"""Full-Mix Piano Stem Isolation powered by `audio-separator`.

Designed for 6 GB laptop GPUs (e.g., RTX 3050 6GB):
- Supports SOTA 6-stem `BS-Roformer-SW.ckpt` and fast MIT `htdemucs_6s.yaml`.
- Releases cached Resona-AMT CUDA weights before loading the separator, runs with
  `batch_size=1` + FP16 autocast on CUDA, and aggressively frees VRAM in `finally`
  before Resona-AMT runs on the isolated piano stem.
"""

from __future__ import annotations

import gc
import logging
import os
import shutil
from pathlib import Path
from typing import Callable, Dict, Optional

import soundfile as sf

try:
    import torch
except ImportError:  # pragma: no cover - optional for MIDI/MusicXML-only setups
    torch = None  # type: ignore[assignment]

from app.core.config import MODELS_DIR, ensure_data_dirs
from app.core.engine import release_gpu_transcriber
from app.core.plugins import ensure_ffmpeg_on_path, ffmpeg_friendly_message

STEM_MODELS: Dict[str, Dict[str, str]] = {
    "bs_roformer_sw": {
        "filename": "BS-Roformer-SW.ckpt",
        "label": "BS-RoFormer SW (Best)",
    },
    "htdemucs_6s": {
        "filename": "htdemucs_6s.yaml",
        "label": "HTDemucs 6s (Fast)",
    },
}


def normalize_stem_model(model_key: Optional[str]) -> str:
    key = (model_key or "").strip().lower()
    return key if key in STEM_MODELS else "bs_roformer_sw"


def get_stem_model_label(model_key: Optional[str]) -> str:
    return STEM_MODELS[normalize_stem_model(model_key)]["label"]


def isolate_piano_stem(
    input_audio: Path,
    output_path: Path,
    *,
    model_key: str = "bs_roformer_sw",
    device: str = "cuda",
    on_progress: Optional[Callable[[str], None]] = None,
) -> Path:
    """Isolate the piano stem from a full-mix audio file and save it to `output_path` (FLAC)."""
    try:
        import audioread  # noqa: F401
        from audio_separator.separator import Separator
    except ImportError as exc:
        raise RuntimeError(
            "Full-Mix Piano Isolation add-on is not installed. "
            "Open the AI tab -> Local Add-Ons and click 'Install' on Full-Mix Piano Isolation first."
        ) from exc

    ensure_data_dirs()
    stems_model_dir = MODELS_DIR / "stems"
    stems_model_dir.mkdir(parents=True, exist_ok=True)

    norm_key = normalize_stem_model(model_key)
    preset = STEM_MODELS[norm_key]
    model_filename = preset["filename"]
    model_label = preset["label"]

    # Ensure literal `ffmpeg` / `ffmpeg.exe` is on PATH (shims versioned imageio-ffmpeg binaries)
    if not ensure_ffmpeg_on_path():
        raise RuntimeError(
            f"FFmpeg is required for Full-Mix Piano Isolation. {ffmpeg_friendly_message()}"
        )

    # Strict 6 GB VRAM sequential rule: unload Resona-AMT from CUDA before loading separator
    release_gpu_transcriber()

    use_cuda = (device != "cpu") and bool(torch is not None and torch.cuda.is_available())
    tmp_dir = output_path.parent / f".sep_{output_path.stem}"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    separator = None
    try:
        model_cached = (stems_model_dir / model_filename).exists()
        if on_progress:
            on_progress(
                f"Loading {model_label} model..."
                if model_cached
                else f"Downloading {model_label} model (first run only)..."
            )

        # Work around upstream `audio-separator` soundfile bug: `common_separator.py`
        # forwards the input file's subtype (e.g. `MPEG_LAYER_III` for MP3, `VORBIS`
        # for OGG, `FLOAT` for 32-bit WAV) straight into `sf.write("*.flac", subtype=...)`,
        # which raises `ValueError: Invalid combination of format, subtype and endian`.
        sep_input = input_audio
        try:
            in_info = sf.info(str(input_audio))
            needs_pcm_normalize = in_info.subtype not in ("PCM_16", "PCM_24")
        except Exception:
            needs_pcm_normalize = True

        pcm_wav: Optional[Path] = None
        if needs_pcm_normalize:
            data, sr = sf.read(str(input_audio), always_2d=True, dtype="float32")
            pcm_wav = tmp_dir / "_sep_input_pcm16.wav"
            sf.write(str(pcm_wav), data, sr, format="WAV", subtype="PCM_16")
            sep_input = pcm_wav

        separator = Separator(
            log_level=logging.WARNING,
            model_file_dir=str(stems_model_dir),
            output_dir=str(tmp_dir),
            output_format="FLAC",
            output_single_stem="piano",
            use_soundfile=True,
            use_autocast=use_cuda,
            mdxc_params={
                "segment_size": 256,
                "override_model_segment_size": False,
                "batch_size": 1,
                "overlap": 2,
                "pitch_shift": 0,
            },
            demucs_params={
                "segment_size": "Default",
                "shifts": 1,
                "overlap": 0.25,
                "segments_enabled": True,
            },
        )

        # Honor explicit CPU device selection even on CUDA machines
        if not use_cuda and torch is not None and hasattr(separator, "torch_device"):
            separator.torch_device = torch.device("cpu")

        separator.load_model(model_filename=model_filename)

        if on_progress:
            dev_tag = "GPU" if use_cuda else "CPU"
            on_progress(f"Isolating piano stem ({model_label} on {dev_tag})...")

        raw_outputs = separator.separate(str(sep_input))
        if not raw_outputs:
            raise RuntimeError("Stem separation completed without producing a piano stem file.")

        resolved_paths = [
            Path(p) if Path(p).is_absolute() else (tmp_dir / p)
            for p in raw_outputs
        ]
        resolved_paths = [p for p in resolved_paths if p.exists()]
        if not resolved_paths:
            resolved_paths = [p for p in sorted(tmp_dir.glob("*")) if p != pcm_wav]
        if not resolved_paths:
            raise RuntimeError("Isolated piano stem file was not found on disk.")

        piano_src = next(
            (p for p in resolved_paths if "piano" in p.name.lower()),
            resolved_paths[0],
        )
        output_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(piano_src), str(output_path))
        return output_path
    finally:
        if separator is not None:
            if hasattr(separator, "model_instance"):
                separator.model_instance = None
            del separator
        shutil.rmtree(tmp_dir, ignore_errors=True)
        gc.collect()
        if torch is not None and torch.cuda.is_available():
            torch.cuda.empty_cache()
