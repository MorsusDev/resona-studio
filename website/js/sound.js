// Real piano samples (Salamander Grand Piano V3, Alexander Holm, CC BY 3.0), loaded on first use.
const ROOTS = Array.from({ length: 14 }, (_, i) => 24 + i * 6);
const buffers = new Map();
const pending = new Map();
let ctx = null;
let out = null;

const rootFor = (p) => ROOTS.reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a));

function load(root) {
  if (!pending.has(root)) {
    pending.set(
      root,
      fetch(new URL(`../audio/n${root}.mp3`, import.meta.url))
        .then((r) => r.arrayBuffer())
        .then((b) => ctx.decodeAudioData(b))
        .then((buf) => {
          // skip the silence that mp3 adds in front
          const d = buf.getChannelData(0);
          let i = 0;
          while (i < d.length && Math.abs(d[i]) < 0.004) i++;
          buffers.set(root, { buf, lead: Math.max(0, i / buf.sampleRate - 0.002) });
        })
        .catch(() => pending.delete(root))
    );
  }
  return pending.get(root);
}

/** Call from a click or key press: browsers only allow sound after one. */
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return Promise.resolve();
    ctx = new AC({ latencyHint: "interactive" });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    out = ctx.createGain();
    out.gain.value = 0.85;
    out.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume();
  return Promise.all(ROOTS.map(load));
}

export const ready = () => Boolean(ctx) && ctx.state === "running";

/** Plays a note and returns a function that lets it go. */
export function note(pitch, velocity = 70, delay = 0, length = null) {
  if (!ctx) return () => {};
  const g = ctx.createGain();
  g.connect(out);
  let src = null;
  let released = false;
  const begin = () => {
    const s = buffers.get(rootFor(pitch));
    if (!s || released) return;
    const t = ctx.currentTime + Math.max(0, delay);
    src = ctx.createBufferSource();
    src.buffer = s.buf;
    src.playbackRate.value = 2 ** ((pitch - rootFor(pitch)) / 12);
    g.gain.setValueAtTime((velocity / 100) ** 1.6, t);
    src.connect(g);
    src.start(t, s.lead);
    if (length) {
      g.gain.setTargetAtTime(0, t + length, 0.16);
      src.stop(t + length + 1.2);
    }
  };
  if (buffers.has(rootFor(pitch))) begin();
  else load(rootFor(pitch)).then(begin);
  return () => {
    released = true;
    if (!src) return;
    const t = ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setTargetAtTime(0, t, 0.14);
    try { src.stop(t + 1.2); } catch { /* already stopped */ }
  };
}
