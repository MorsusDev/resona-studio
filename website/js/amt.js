import { AMT } from "./music.js";
import { fit, whileVisible, calm } from "./roll.js";
import { copyButtons, navShade } from "./site.js";

/* A real clip, its spectrogram, and the notes the model returned */
const fig = document.querySelector(".listen");
const canvas = fig.querySelector("canvas");
const audio = fig.querySelector("audio");
const play = fig.querySelector(".listen-play");
const slider = fig.querySelector("input");
const count = fig.querySelector(".listen-count");
const spec = new Image();
spec.src = "assets/spectrogram.webp";
const { end, lo, hi, notes, pedal } = AMT;
let t = 0;
let held = false;

function draw() {
  const [c, W, H] = fit(canvas);
  c.clearRect(0, 0, W, H);
  // phones show a moving window instead of squeezing 24 seconds into the screen
  const view = W < 700 ? 9 : end;
  const from = Math.max(0, Math.min(end - view, t - view * 0.55));
  const X = (s) => ((s - from) / view) * W;
  const PH = H - 34;
  const Y = (p) => PH - ((p - lo) / (hi - lo)) * PH;
  const head = X(t);
  if (spec.complete && spec.naturalWidth) {
    const sw = (view / end) * spec.naturalWidth;
    const sx = (from / end) * spec.naturalWidth;
    c.globalAlpha = 0.3;
    c.drawImage(spec, sx, 0, sw, spec.naturalHeight, 0, 0, W, PH);
    c.save();
    c.beginPath();
    c.rect(0, 0, head, PH);
    c.clip();
    c.globalAlpha = 0.5;
    c.drawImage(spec, sx, 0, sw, spec.naturalHeight, 0, 0, W, PH);
    c.restore();
    c.globalAlpha = 1;
  }
  const rh = Math.max(4, PH / (hi - lo));
  let found = 0;
  for (const [s, d, p, v] of notes) {
    if (s > t) continue;
    found++;
    const x = X(s);
    const w = Math.max(3, (Math.min(t, s + d) - s) * (W / view));
    if (x + w < 0) continue;
    const live = t < s + d;
    const fresh = Math.max(0, 1 - (t - s) * 2.5);
    c.globalAlpha = 0.55 + (v / 127) * 0.45;
    c.fillStyle = live ? "#a9cdf0" : "#6fa3d6";
    if (live && fresh > 0) { c.shadowColor = "#a9cdf0"; c.shadowBlur = 20 * fresh; }
    c.beginPath();
    c.roundRect(x, Y(p) - rh / 2 - fresh * 2, w, rh + fresh * 4, 2);
    c.fill();
    c.shadowBlur = 0;
  }
  c.globalAlpha = 1;
  if (pedal) {
    c.fillStyle = "#d8964e";
    c.beginPath();
    c.moveTo(0, H);
    pedal.forEach((v, i) => { const s = (i / (pedal.length - 1)) * end; if (s <= t) c.lineTo(X(s), H - v * 20); });
    c.lineTo(head, H);
    c.fill();
  }
  c.fillStyle = "#f4f1e9";
  c.fillRect(head - 0.75, 0, 1.5, H);
  count.textContent = `${found} ${found === 1 ? "note" : "notes"}`;
  if (!held) slider.value = t;
}

whileVisible(fig, (dt) => {
  if (!audio.paused) t = audio.currentTime;
  else if (!held && !calm && !fig.dataset.stopped) { t += dt; if (t > end + 1.5) t = 0; }
  t = Math.min(end, t);
  draw();
  if (audio.paused && t >= end && !held && !fig.dataset.stopped && !calm) { fig.dataset.stopped = ""; setTimeout(() => { t = 0; delete fig.dataset.stopped; }, 2500); }
});
if (calm) t = end;
play.addEventListener("click", () => {
  if (audio.paused) { audio.currentTime = t >= end - 0.5 ? 0 : t; audio.play(); } else { audio.pause(); fig.dataset.stopped = ""; }
});
audio.addEventListener("play", () => (play.textContent = "Pause"));
audio.addEventListener("pause", () => (play.textContent = "Listen"));
slider.addEventListener("input", () => { held = true; t = Number(slider.value); if (!audio.paused) audio.currentTime = t; });
slider.addEventListener("change", () => { held = false; fig.dataset.stopped = ""; });
new IntersectionObserver(([e]) => { if (!e.isIntersecting) audio.pause(); }).observe(fig);

/* Speed race: bars grow at their true relative speed, 40 times faster than real life */
const race = document.querySelector(".race");
const run = () => {
  for (const b of race.querySelectorAll(".race-bar i")) {
    const s = Number(b.dataset.s);
    b.getAnimations().forEach((a) => a.cancel());
    if (!calm) b.animate([{ width: 0 }, { width: `${(s / 180) * 100}%` }], { duration: (s / 40) * 1000, easing: "linear" });
  }
};
new IntersectionObserver(([e], o) => { if (e.isIntersecting) { run(); o.disconnect(); } }, { threshold: 0.5 }).observe(race);
document.querySelector(".race-again").addEventListener("click", run);

/* Code tabs */
for (const box of document.querySelectorAll(".code")) {
  const tabs = [...box.querySelectorAll("[role=tab]")];
  const show = (i) => tabs.forEach((t, k) => { t.setAttribute("aria-selected", k === i); t.tabIndex = k === i ? 0 : -1; document.getElementById(t.getAttribute("aria-controls")).hidden = k !== i; });
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => show(i));
    t.addEventListener("keydown", (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const n = (i + d + tabs.length) % tabs.length; show(n); tabs[n].focus(); } });
  });
}
copyButtons();
navShade();
