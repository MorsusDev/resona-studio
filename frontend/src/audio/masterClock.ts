/**
 * Hardware-locked WebAudio Master Clock.
 * Single source of truth for 60fps Piano Roll, Verovio Sheet Music cursor,
 * lookahead MIDI synthesis, and original audio playback — zero React state ticks.
 */

export type ClockLatencyHint = "interactive" | "balanced";

class MasterAudioClock {
  private ctx: AudioContext | null = null;
  private latencyHint: ClockLatencyHint = "interactive";
  private isPlaying = false;
  private speed = 1.0;
  private anchorAudioTime = 0;
  private anchorSongTime = 0;
  private duration = 0;
  private loopEnabled = false;
  private loopStart = 0;
  private loopEnd = 0;
  private onLoopWrap: (() => void) | null = null;
  private onEnded: (() => void) | null = null;

  setPreferredLatencyHint(hint: ClockLatencyHint): void {
    this.latencyHint = hint;
  }

  getPreferredLatencyHint(): ClockLatencyHint {
    return this.latencyHint;
  }

  getAudioLatencyBreakdown(): { baseMs: number; outputMs: number; totalMs: number } {
    if (!this.ctx) {
      return { baseMs: 0, outputMs: 0, totalMs: 0 };
    }
    const baseMs = Math.round((this.ctx.baseLatency ?? 0) * 10000) / 10;
    const outputMs = Math.round(((this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0) * 10000) / 10;
    return {
      baseMs,
      outputMs,
      totalMs: Math.round((baseMs + outputMs) * 10) / 10,
    };
  }

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC({ latencyHint: this.latencyHint });
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  getContext(): AudioContext | null {
    return this.ctx;
  }

  setCallbacks(onLoopWrap: () => void, onEnded: () => void): void {
    this.onLoopWrap = onLoopWrap;
    this.onEnded = onEnded;
  }

  setDuration(dur: number): void {
    this.duration = Math.max(0, dur);
  }

  setLoop(enabled: boolean, start: number, end: number): void {
    this.loopEnabled = enabled;
    this.loopStart = Math.max(0, start);
    this.loopEnd = Math.max(this.loopStart + 0.5, end);
  }

  setSpeed(newSpeed: number): void {
    const clamped = Math.max(0.25, Math.min(1.5, newSpeed));
    if (this.isPlaying && this.ctx) {
      this.anchorSongTime = this.getTime();
      this.anchorAudioTime = this.ctx.currentTime;
    }
    this.speed = clamped;
  }

  getSpeed(): number {
    return this.speed;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  getTime(): number {
    if (!this.isPlaying || !this.ctx) {
      return this.anchorSongTime;
    }
    const elapsed = (this.ctx.currentTime - this.anchorAudioTime) * this.speed;
    let t = this.anchorSongTime + elapsed;

    if (this.loopEnabled && this.loopEnd > this.loopStart + 0.2 && t >= this.loopEnd) {
      t = this.loopStart;
      this.anchorSongTime = this.loopStart;
      this.anchorAudioTime = this.ctx.currentTime;
      this.onLoopWrap?.();
    } else if (this.duration > 0 && t >= this.duration + 0.25) {
      this.anchorSongTime = this.duration;
      this.isPlaying = false;
      this.onEnded?.();
      return this.duration;
    }
    return Math.max(0, t);
  }

  play(): void {
    const ctx = this.ensureContext();
    if (this.duration > 0 && this.anchorSongTime >= this.duration - 0.05) {
      this.anchorSongTime = this.loopEnabled ? this.loopStart : 0;
    }
    this.anchorAudioTime = ctx.currentTime;
    this.isPlaying = true;
  }

  pause(): void {
    if (!this.isPlaying) return;
    if (this.ctx) {
      const elapsed = (this.ctx.currentTime - this.anchorAudioTime) * this.speed;
      const raw = this.anchorSongTime + elapsed;
      this.anchorSongTime = Math.max(0, this.duration > 0 ? Math.min(this.duration, raw) : raw);
    }
    this.isPlaying = false;
  }

  seek(songSec: number): void {
    const clamped = Math.max(0, this.duration > 0 ? Math.min(this.duration, songSec) : songSec);
    this.anchorSongTime = clamped;
    if (this.ctx) {
      this.anchorAudioTime = this.ctx.currentTime;
    }
  }
}

export const masterClock = new MasterAudioClock();
