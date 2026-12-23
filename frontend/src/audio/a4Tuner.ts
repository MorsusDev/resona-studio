/**
 * Acoustic Piano A4 Pitch Calibration Tuner:
 * Captures ~3 seconds of microphone audio while the pianist strikes A4 (or A3/A5),
 * runs normalized autocorrelation pitch detection, folds the detected A into octave 4,
 * and returns the piano's true A4 reference Hz + cents offset from 440 Hz.
 */

export interface A4CalibrationResult {
  a4Hz: number;
  cents: number;
  samplesUsed: number;
}

function detectFundamentalHz(buf: Float32Array, sampleRate: number): number | null {
  // RMS silence gate
  let rms = 0;
  for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / buf.length);
  if (rms < 0.012) return null;

  // Search lag range covering A3 (~205 Hz) through A5 (~920 Hz)
  const minLag = Math.max(20, Math.floor(sampleRate / 930));
  const maxLag = Math.min(Math.floor(buf.length / 2) - 2, Math.ceil(sampleRate / 195));
  if (maxLag <= minLag) return null;

  const n = buf.length - maxLag;
  let bestLag = -1;
  let bestCorr = 0;
  const corrs = new Float32Array(maxLag + 1);

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    let e0 = 0;
    let e1 = 0;
    for (let i = 0; i < n; i++) {
      const a = buf[i];
      const b = buf[i + lag];
      dot += a * b;
      e0 += a * a;
      e1 += b * b;
    }
    const norm = Math.sqrt(e0 * e1) + 1e-9;
    const c = dot / norm;
    corrs[lag] = c;
    if (c > bestCorr) {
      bestCorr = c;
      bestLag = lag;
    }
  }

  if (bestLag <= minLag || bestLag >= maxLag || bestCorr < 0.72) return null;

  // Parabolic interpolation around peak lag for sub-cent precision
  const y0 = corrs[bestLag - 1];
  const y1 = corrs[bestLag];
  const y2 = corrs[bestLag + 1];
  const denom = y0 - 2 * y1 + y2;
  const delta = Math.abs(denom) > 1e-9 ? 0.5 * ((y0 - y2) / denom) : 0;
  const refinedLag = bestLag + Math.max(-0.5, Math.min(0.5, delta));
  return sampleRate / refinedLag;
}

export async function calibrateA4FromMicrophone(
  durationMs = 2800,
  onProgress?: (pct: number, liveHz: number | null) => void
): Promise<A4CalibrationResult> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  if (ctx.state === "suspended") await ctx.resume().catch(() => {});

  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;
  src.connect(analyser);

  const timeBuf = new Float32Array(analyser.fftSize);
  const readings: number[] = [];
  const startedAt = performance.now();

  try {
    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
        const elapsed = performance.now() - startedAt;
        const pct = Math.min(100, Math.round((elapsed / durationMs) * 100));
        analyser.getFloatTimeDomainData(timeBuf);
        const hz = detectFundamentalHz(timeBuf, ctx.sampleRate);
        let foldedA4: number | null = null;
        if (hz !== null) {
          // Fold detected pitch by octaves toward 440 Hz and accept if within ±85 cents of A
          let f = hz;
          while (f < 311.13) f *= 2;
          while (f > 622.25) f /= 2;
          const centsFromA4 = 1200 * Math.log2(f / 440);
          if (Math.abs(centsFromA4) <= 85) {
            foldedA4 = f;
            readings.push(f);
          }
        }
        onProgress?.(pct, foldedA4);
        if (elapsed >= durationMs) {
          window.clearInterval(timer);
          resolve();
        }
      }, 65);
    });
  } finally {
    try {
      src.disconnect();
    } catch {
      // ignore
    }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => {});
  }

  if (readings.length < 3) {
    throw new Error("Could not hear a steady A4 note. Play middle A (A4) clearly and hold it for 3 seconds.");
  }

  readings.sort((a, b) => a - b);
  const medianHz = readings[Math.floor(readings.length / 2)];
  const cents = Math.max(-60, Math.min(60, Math.round(1200 * Math.log2(medianHz / 440))));
  const clampedHz = Math.round(440 * Math.pow(2, cents / 1200) * 10) / 10;

  return {
    a4Hz: clampedHz,
    cents,
    samplesUsed: readings.length,
  };
}
