/**
 * Real-Time Acoustic Microphone Score Follower Client.
 *
 * Captures raw mono acoustic piano mic audio, downsamples cleanly to 16 kHz Int16 PCM,
 * and streams chunks over `WS /ws/follow/{songId}` to the backend CQT/FFT-Chroma OLTW engine.
 */

import { api } from "../api/client";
import type { FollowUpdate } from "../midi/scoreFollower";

export interface MicFollowStartOptions {
  transpose: number;
  startSec: number;
  a4Hz?: number;
  onUpdate: (u: FollowUpdate) => void;
  onError: (msg: string) => void;
}

const TARGET_SR = 16000;

class MicFollowerClient {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private active = false;

  async start(songId: string, opts: MicFollowStartOptions): Promise<boolean> {
    this.stop();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      this.stream = stream;

      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC({ latencyHint: "interactive" });
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      this.ctx = ctx;

      const wsUrl = api.followWsUrl(songId, {
        sr: TARGET_SR,
        transpose: opts.transpose,
        start: opts.startSec,
        a4Hz: opts.a4Hz,
      });
      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      this.active = true;

      ws.onmessage = (ev) => {
        if (!this.active || typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as Partial<FollowUpdate> & { error?: string };
          if (msg.error) {
            opts.onError(msg.error);
            this.stop();
            return;
          }
          if (typeof msg.time_sec === "number" && typeof msg.measure === "number") {
            opts.onUpdate({
              time_sec: msg.time_sec,
              measure: msg.measure,
              confidence: typeof msg.confidence === "number" ? msg.confidence : 0,
            });
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        if (this.active) {
          opts.onError("Could not connect to acoustic score follower.");
          this.stop();
        }
      };

      ws.onclose = () => {
        if (this.active) {
          this.stop();
        }
      };

      // Downsample mic input into 16 kHz Int16 mono PCM frames (~64-90ms each)
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const ratio = ctx.sampleRate / TARGET_SR;
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      proc.onaudioprocess = (ev) => {
        if (!this.active || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        const input = ev.inputBuffer.getChannelData(0);
        const outLen = Math.max(1, Math.floor(input.length / ratio));
        const pcm16 = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const pos = i * ratio;
          const idx = Math.floor(pos);
          const frac = pos - idx;
          const s0 = input[idx] ?? 0;
          const s1 = input[Math.min(input.length - 1, idx + 1)] ?? s0;
          const v = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
          pcm16[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
        }
        this.ws.send(pcm16.buffer);
      };

      src.connect(proc);
      proc.connect(silentGain);
      silentGain.connect(ctx.destination);
      this.source = src;
      this.processor = proc;
      return true;
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone access was denied. Allow mic access in your browser to use Mic Follow."
          : err instanceof Error
          ? err.message
          : "Could not start acoustic microphone follower.";
      opts.onError(msg);
      this.stop();
      return false;
    }
  }

  seek(sec: number): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "seek", time_sec: sec }));
    }
  }

  stop(): void {
    this.active = false;
    if (this.processor) {
      this.processor.onaudioprocess = null;
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

export const micFollowerClient = new MicFollowerClient();
