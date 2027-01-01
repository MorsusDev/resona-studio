// Scroll story: one waveform splits into notes, and the notes land on a staff.
// The waveform is made of thin slices. Each slice belongs to a note that is sounding at that moment,
// so the same pieces make up the recording, the piano roll and, at the end, the noteheads.
import { SATIE } from "./music.js";
import { fit, calm } from "./roll.js";
import * as sound from "./sound.js";

const HAND = { L: [216, 150, 78], R: [111, 163, 214] };
const PAPER = [244, 241, 233];
const DARK = [12, 13, 16];
const INK = [23, 23, 26];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = (a) => `rgb(${a.join(" ")})`;
const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const span = (p, a, b) => clamp((p - a) / (b - a));

export async function morph(section) {
  const canvas = section.querySelector("canvas");
  const stage = section.querySelector(".story-stage");
  const fig = section.querySelector(".story-figure");
  const score = section.querySelector(".score");
  const caps = [...section.querySelectorAll(".story-cap")];
  const play = section.querySelector(".story-play");
  score.innerHTML = await (await fetch(new URL("../assets/score.svg", import.meta.url))).text();

  const TOTAL = Math.max(...SATIE.map((n) => n[0] + n[1]));
  const COLS = 190;
  const pitches = [...new Set(SATIE.map((n) => n[2]))].sort((a, b) => b - a);
  const top = pitches[0];
  const range = top - pitches.at(-1);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const slices = [];
  for (let c = 0; c < COLS; c++) {
    const t = ((c + 0.5) / COLS) * TOTAL;
    const live = SATIE.map((n, i) => ({ n, i })).filter(({ n }) => t >= n[0] - 0.02 && t < n[0] + n[1]);
    const loud = live.map(({ n }) => (n[3] / 72) * Math.exp(-(t - n[0]) * 0.95));
    const sum = loud.reduce((a, b) => a + b, 0);
    const height = Math.min(1, sum * 0.5) * (0.62 + rnd() * 0.38) + 0.025;
    let y = -height / 2;
    live.forEach(({ n, i }, k) => {
      const h = (height * loud[k]) / sum;
      slices.push({ c, i, y, h, hand: n[4], delay: rnd() * 0.25 });
      y += h;
    });
  }

  let heads = [];
  const measure = () => {
    const box = fig.getBoundingClientRect();
    heads = SATIE.map((n) => {
      const r = score.querySelector(`#${n[5]} .notehead`).getBoundingClientRect();
      return { x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2, w: r.width, h: r.height };
    });
  };
  measure();
  new ResizeObserver(measure).observe(fig);
  document.fonts?.ready.then(measure);

  let p = -1;
  let follow = null; // while the bars play, the score slides with the music
  const target = () => clamp(-section.getBoundingClientRect().top / (section.offsetHeight - innerHeight));

  function draw() {
    const split = span(p, 0.1, 0.42);
    const write = span(p, 0.56, 0.84);
    const bg = ease(span(p, 0.56, 0.74));
    stage.style.backgroundColor = css(mix(DARK, PAPER, bg));
    stage.style.color = css(mix(PAPER, INK, bg));
    const active = p < 0.27 ? 0 : p < 0.66 ? 1 : 2;
    caps.forEach((el, i) => el.classList.toggle("is-on", i === active));
    // on phones the figure is wider than the screen, so it slides along
    const over = Math.max(0, fig.offsetWidth - stage.clientWidth + 32);
    const slide = follow === null ? ease(span(p, 0.1, 0.95)) : follow;
    fig.style.transform = `translateX(${-over * slide}px)`;
    score.style.clipPath = `inset(-20% ${100 - ease(span(p, 0.6, 0.86)) * 100}% -20% -4%)`;
    score.classList.toggle("is-done", write >= 1);
    play.classList.toggle("is-on", p > 0.86);

    const [c, W, H] = fit(canvas);
    c.clearRect(0, 0, W, H);
    if (write >= 1) return;
    const colW = W / COLS;
    const row = (pitch) => H * 0.06 + ((top - pitch) / range) * H * 0.84;
    const rowH = Math.max(8, H * 0.027);

    if (write === 0) {
      for (const s of slices) {
        const k = ease(clamp((split - s.delay) / 0.75));
        const x = s.c * colW;
        const w = colW * (0.52 + 0.52 * k);
        const ya = H / 2 + s.y * H * 0.8;
        const ha = Math.max(1, s.h * H * 0.8);
        const yb = row(SATIE[s.i][2]) - rowH / 2;
        c.fillStyle = css(mix(PAPER, HAND[s.hand], clamp(k * 1.4)));
        c.fillRect(x, ya + (yb - ya) * k, w, ha + (rowH - ha) * k);
      }
      return;
    }
    SATIE.forEach((n, i) => {
      const k = ease(clamp((write - (n[0] / TOTAL) * 0.35) / 0.65));
      const h = heads[i];
      const w0 = (n[1] / TOTAL) * W;
      const cx0 = (n[0] / TOTAL) * W + w0 / 2;
      const cx = cx0 + (h.x - cx0) * k;
      const cy = row(n[2]) + (h.y - row(n[2])) * k;
      const w = w0 + (h.w - w0) * k;
      const hh = rowH + (h.h * 0.86 - rowH) * k;
      c.save();
      c.translate(cx, cy);
      c.rotate(-0.38 * k);
      c.fillStyle = css(mix(HAND[n[4]], INK, clamp(k * 1.6 - 0.6)));
      c.globalAlpha = 1 - span(k, 0.9, 1);
      c.beginPath();
      c.roundRect(-w / 2, -hh / 2, w, hh, 2 + (hh / 2 - 2) * k);
      c.fill();
      c.restore();
    });
  }

  let raf = 0;
  const loop = () => {
    const t = target();
    const next = calm || p < 0 ? t : p + (t - p) * 0.14;
    if (Math.abs(next - p) > 0.0002) { p = next; draw(); }
    raf = requestAnimationFrame(loop);
  };
  new IntersectionObserver(([e]) => {
    cancelAnimationFrame(raf);
    if (e.isIntersecting) raf = requestAnimationFrame(loop);
  }).observe(section);
  addEventListener("resize", () => { measure(); draw(); });

  let timers = [];
  const stop = () => {
    timers.forEach(clearTimeout);
    timers = [];
    follow = null;
    fig.classList.remove("is-playing");
    draw();
    score.querySelectorAll("[data-live]").forEach((e) => e.removeAttribute("data-live"));
    play.textContent = "Hear these four bars";
  };
  play.addEventListener("click", async () => {
    if (timers.length) return stop();
    play.textContent = "Stop";
    timers = [0];
    await sound.unlock();
    if (!timers.length) return;
    fig.classList.add("is-playing");
    for (const n of SATIE) {
      const g = score.querySelector(`#${n[5]}`);
      timers.push(setTimeout(() => { sound.note(n[2], n[3], 0, n[1] + 0.3); g.dataset.live = n[4]; follow = clamp((n[0] / TOTAL - 0.15) / 0.6); draw(); }, n[0] * 1000));
      timers.push(setTimeout(() => g.removeAttribute("data-live"), (n[0] + n[1]) * 1000));
    }
    timers.push(setTimeout(stop, TOTAL * 1000 + 400));
  });
}
