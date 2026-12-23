"""Real-Time Acoustic Piano Score Follower (Zero-FluidSynth CQT/FFT-Chroma OLTW).

Tracks a live pianist playing freely with rubato on an acoustic piano over WebSocket:
- Builds a dense 12-bin harmonic chroma reference directly from the piece's notes (works on
  transcribed audio, MIDI, MusicXML, and OMR-scanned PDFs with zero FluidSynth dependency).
- Runs banded Online Time Warping (Dixon / Arzt OLTW-inspired) on live 16 kHz mono PCM frames,
  with silence energy gating and smooth rubato tracking (0.3x - 2.2x speed).
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

import numpy as np


def _build_fft_to_chroma_matrix(sample_rate: int, n_fft: int, a4_hz: float = 440.0) -> np.ndarray:
    """Create a (12, n_fft//2 + 1) triangular log-frequency projection matrix (60 Hz - 3800 Hz).

    Supports calibrated `a4_hz` (e.g., 432-446 Hz) for slightly flat acoustic uprights.
    """
    n_bins = n_fft // 2 + 1
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sample_rate)
    mat = np.zeros((12, n_bins), dtype=np.float32)
    ref_a4 = max(410.0, min(470.0, float(a4_hz)))

    for b in range(1, n_bins):
        f = float(freqs[b])
        if f < 55.0 or f > 4200.0:
            continue
        midi_f = 69.0 + 12.0 * math.log2(f / ref_a4)
        nearest = round(midi_f)
        dist = abs(midi_f - nearest)
        if dist < 0.55:
            # Smooth Hann weight around exact semitone center + mild perceptual emphasis on mid register
            w = 0.5 * (1.0 + math.cos(math.pi * dist / 0.55))
            reg_w = 1.0 if 48 <= nearest <= 84 else 0.72
            mat[nearest % 12, b] += w * reg_w

    row_sums = np.maximum(mat.sum(axis=1, keepdims=True), 1e-6)
    return mat / row_sums


def build_reference_chroma(
    notes: List[Dict[str, Any]],
    duration_sec: float,
    *,
    hop_sec: float = 0.05,
    transpose: int = 0,
) -> np.ndarray:
    """Synthesize a clean (T, 12) L2-normalized harmonic chroma reference directly from score notes."""
    n_frames = max(4, int(math.ceil(max(duration_sec, 1.0) / hop_sec)) + 2)
    chroma = np.zeros((n_frames, 12), dtype=np.float32)

    # Piano harmonic overtone projection onto 12 pitch classes: fundamental, octave, 5th, 2nd oct, maj 3rd
    harmonics = ((0, 1.00), (7, 0.32), (4, 0.14))

    for n in notes:
        pitch = int(n.get("pitch", 60)) + int(transpose)
        onset = float(n.get("onset", 0.0))
        offset = max(onset + 0.08, float(n.get("offset", onset + 0.25)))
        vel = max(0.15, min(1.0, float(n.get("velocity", 80)) / 127.0))

        i0 = max(0, int(onset / hop_sec))
        i1 = min(n_frames - 1, int(math.ceil(offset / hop_sec)))
        if i0 >= n_frames:
            continue

        base_pc = pitch % 12
        for i in range(i0, i1 + 1):
            dt = max(0.0, i * hop_sec - onset)
            # Crisp piano attack + natural exponential decay so onsets stand out sharply
            env = vel * (0.32 + 0.68 * math.exp(-dt * 2.4))
            for pc_off, h_w in harmonics:
                chroma[i, (base_pc + pc_off) % 12] += env * h_w

    norms = np.linalg.norm(chroma, axis=1, keepdims=True)
    valid = norms[:, 0] > 1e-5
    chroma[valid] /= norms[valid]
    return chroma


class AcousticScoreFollower:
    """Stateful Online Time Warping (OLTW) acoustic piano score follower."""

    def __init__(
        self,
        notes: List[Dict[str, Any]],
        measures: List[Dict[str, Any]],
        duration_sec: float,
        *,
        sample_rate: int = 16000,
        hop_sec: float = 0.05,
        transpose: int = 0,
        start_sec: float = 0.0,
        a4_hz: float = 440.0,
    ) -> None:
        self.sample_rate = sample_rate
        self.hop_sec = hop_sec
        self.n_fft = 4096
        self.hop_samples = max(256, int(round(sample_rate * hop_sec)))
        self.measures = measures or [{"number": 1, "start_sec": 0.0, "end_sec": max(1.0, duration_sec)}]
        self.duration_sec = max(1.0, float(duration_sec))
        self.a4_hz = max(410.0, min(470.0, float(a4_hz)))

        self.ref_chroma = build_reference_chroma(notes, self.duration_sec, hop_sec=hop_sec, transpose=transpose)
        self.n_ref = len(self.ref_chroma)
        self.fft_to_chroma = _build_fft_to_chroma_matrix(sample_rate, self.n_fft, a4_hz=self.a4_hz)
        self.window = np.hanning(self.n_fft).astype(np.float32)

        self.pcm_ring = np.zeros(self.n_fft, dtype=np.float32)
        self.pending = np.zeros(0, dtype=np.float32)

        # Banded OLTW cost vector over reference frames
        self.cursor_idx = self._sec_to_idx(start_sec)
        self.dp_cost = np.full(self.n_ref, 1e9, dtype=np.float64)
        self._init_dp_around(self.cursor_idx)
        self.last_confidence = 0.0

    def _sec_to_idx(self, sec: float) -> int:
        return max(0, min(self.n_ref - 1, int(round(max(0.0, sec) / self.hop_sec))))

    def _init_dp_around(self, center: int) -> None:
        self.dp_cost.fill(1e9)
        lo = max(0, center - 8)
        hi = min(self.n_ref, center + 16)
        for j in range(lo, hi):
            self.dp_cost[j] = abs(j - center) * 0.04

    def seek(self, sec: float) -> Dict[str, Any]:
        self.cursor_idx = self._sec_to_idx(sec)
        self._init_dp_around(self.cursor_idx)
        return self.current_state()

    def _measure_for_time(self, t: float) -> int:
        for m in self.measures:
            if float(m["start_sec"]) <= t < float(m["end_sec"]):
                return int(m["number"])
        return int(self.measures[-1]["number"]) if t >= float(self.measures[-1]["start_sec"]) else int(self.measures[0]["number"])

    def current_state(self) -> Dict[str, Any]:
        t = min(self.duration_sec, round(self.cursor_idx * self.hop_sec, 3))
        return {
            "time_sec": t,
            "measure": self._measure_for_time(t),
            "confidence": round(float(self.last_confidence), 3),
        }

    def _step_chroma(self, frame_pcm: np.ndarray) -> None:
        rms = float(np.sqrt(np.mean(frame_pcm * frame_pcm) + 1e-12))
        if rms < 0.0045:
            # Room silence / pianist paused — hold cursor steady
            self.last_confidence = 0.0
            return

        spec = np.abs(np.fft.rfft(frame_pcm * self.window))
        live_c = self.fft_to_chroma @ spec
        norm = float(np.linalg.norm(live_c))
        if norm < 1e-6:
            self.last_confidence = 0.0
            return
        live_c /= norm

        # Search window around current cursor (allows slight back-correction and up to ~2s forward rubato jump)
        lo = max(0, self.cursor_idx - 10)
        hi = min(self.n_ref, self.cursor_idx + 42)
        if lo >= hi:
            return

        ref_slice = self.ref_chroma[lo:hi]
        sims = ref_slice @ live_c  # cosine similarity in [0, 1]
        local_dists = 1.0 - np.clip(sims, 0.0, 1.0)

        prev = self.dp_cost
        next_cost = np.full(self.n_ref, 1e9, dtype=np.float64)

        for idx in range(lo, hi):
            d = float(local_dists[idx - lo])
            # OLTW local path transitions: stay (slower rubato), +1 (normal), +2 (faster rubato), +3 (mild catch-up)
            c0 = prev[idx] + d * 1.12 + 0.015
            c1 = (prev[idx - 1] + d * 0.96) if idx >= 1 else 1e9
            c2 = (prev[idx - 2] + d * 1.08 + 0.02) if idx >= 2 else 1e9
            c3 = (prev[idx - 3] + d * 1.25 + 0.06) if idx >= 3 else 1e9
            next_cost[idx] = min(c0, c1, c2, c3)

        # Normalize costs to prevent numerical drift over long pieces
        win_slice = next_cost[lo:hi]
        best_rel = int(np.argmin(win_slice))
        best_val = float(win_slice[best_rel])
        if best_val < 1e8:
            next_cost[lo:hi] -= best_val
            self.dp_cost = next_cost
            best_idx = lo + best_rel
            sim_at_best = float(sims[best_rel])
            # Smoothly advance cursor when similarity is credible
            if sim_at_best >= 0.34:
                self.cursor_idx = best_idx
                self.last_confidence = min(1.0, max(0.0, (sim_at_best - 0.25) / 0.65))
            else:
                self.last_confidence = max(0.0, sim_at_best * 0.4)

    def feed_pcm_int16(self, pcm_bytes: bytes) -> Optional[Dict[str, Any]]:
        """Process incoming 16-bit signed little-endian mono PCM chunk and return updated cursor state."""
        if not pcm_bytes:
            return None
        samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        if len(samples) == 0:
            return None

        self.pending = np.concatenate([self.pending, samples])
        updated = False
        while len(self.pending) >= self.hop_samples:
            hop = self.pending[: self.hop_samples]
            self.pending = self.pending[self.hop_samples :]
            self.pcm_ring = np.roll(self.pcm_ring, -self.hop_samples)
            self.pcm_ring[-self.hop_samples :] = hop
            self._step_chroma(self.pcm_ring)
            updated = True

        return self.current_state() if updated else None
