"""Configuration & path resolution for Resona Studio backend."""

from __future__ import annotations

import os
from pathlib import Path

STUDIO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("RESONA_STUDIO_DATA_DIR", Path.home() / ".resona-studio"))
AUDIO_DIR = DATA_DIR / "audio"
SCORES_DIR = DATA_DIR / "scores"
SOUNDFONTS_DIR = DATA_DIR / "soundfonts"
MODELS_DIR = DATA_DIR / "models"
DB_PATH = DATA_DIR / "library.sqlite3"


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    SCORES_DIR.mkdir(parents=True, exist_ok=True)
    SOUNDFONTS_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)


def find_default_checkpoint() -> Path | None:
    """Locate local Resona-AMT V1.0 checkpoint if available (falls back to HF Hub)."""
    env_ckpt = os.environ.get("RESONA_AMT_CHECKPOINT")
    if env_ckpt and Path(env_ckpt).exists():
        return Path(env_ckpt)

    candidates = [
        STUDIO_ROOT.parent / "resona-amt" / "checkpoints" / "resona_amt_v1.0.safetensors",
        STUDIO_ROOT.parent.parent / "resona-amt" / "checkpoints" / "resona_amt_v1.0.safetensors",
        DATA_DIR / "checkpoints" / "resona_amt_v1.0.safetensors",
    ]
    for p in candidates:
        if p.exists() and p.with_suffix(".json").exists():
            return p
    return None
