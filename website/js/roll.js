// Falling notes on a canvas, lined up with a Keyboard.
import * as sound from "./sound.js";

export const COLORS = { L: ["#ebb06d", "#b87a38"], R: ["#8dbbe6", "#4f82b4"], U: ["#f7f4ec", "#bdb8ab"] };
export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

export function fit(canvas) {
  const r = canvas.getBoundingClientRect();
  const d = Math.min(2, devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * d));
  const h = Math.max(1, Math.round(r.height * d));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const c = canvas.getContext("2d");
  c.setTransform(d, 0, 0, d, 0, 0);
  return [c, r.width, r.height];
}

/** Runs draw(seconds since last frame) only while the element is on screen. */
export function whileVisible(el, draw) {
  let raf = 0;
  let last = 0;
  const tick = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    draw(dt);
    raf = requestAnimationFrame(tick);
  };
  new IntersectionObserver(([e]) => {
    cancelAnimationFrame(raf);
    if (e.isIntersecting) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }).observe(el);
}

export class Roll {
  constructor({ canvas, keyboard, notes, end, seconds = 3.2 }) {
    Object.assign(this, { canvas, keyboard, notes, end, seconds });
    this.t = -seconds * 0.55;
    this.hit = new Set();
    this.on = new Map();
    this.sparks = [];
    this.mine = [];
    this.audible = false;
    this.running = true;
  }

  userDown(p) { this.mine.push({ p, from: performance.now(), to: null }); this.burst(p, "U"); }
  userUp(p) { const n = this.mine.findLast((m) => m.p === p && m.to === null); if (n) n.to = performance.now(); }

  burst(p, who) {
    if (calm) return;
    const g = this.keyboard.geom(p);
    if (!g) return;
    for (let i = 0; i < 9; i++) this.sparks.push({ x: g.x + g.w * Math.random(), y: 0, vx: (Math.random() - 0.5) * 50, vy: 50 + Math.random() * 130, life: 1, who });
  }

  restart() { for (const p of this.on.values()) this.keyboard.release(p); this.on.clear(); this.hit.clear(); this.t = -0.9; }

  step(dt) {
    if (this.running) this.t += dt;
    this.notes.forEach((n, i) => {
      if (!this.hit.has(i) && this.t >= n[0] - 0.03 && this.t < n[0] + n[1]) {
        this.hit.add(i);
        this.on.set(i, n[2]);
        this.keyboard.press(n[2], n[4]);
        this.burst(n[2], n[4]);
        if (this.audible) sound.note(n[2], n[3], n[0] - this.t, n[1] + 0.25);
      }
      if (this.on.has(i) && this.t >= n[0] + n[1] - 0.04) { this.keyboard.release(n[2]); this.on.delete(i); }
    });
    if (this.t > this.end + 1.4) { this.restart(); this.t = -this.seconds * 0.55; }
    this.draw(dt);
  }

  draw(dt) {
    const [c, W, H] = fit(this.canvas);
    c.clearRect(0, 0, W, H);
    const pps = H / this.seconds;
    const bar = (g, top, bottom, who, lit) => {
      const x = g.x * W + 1;
      const w = Math.max(3, g.w * W - 2);
      const y = Math.max(-20, top);
      const h = Math.min(H + 20, bottom) - y;
      if (h <= 0) return;
      const r = Math.min(7, w / 2, h / 2);
      if (lit) { c.shadowColor = COLORS[who][0]; c.shadowBlur = 26; }
      const grad = c.createLinearGradient(x, 0, x + w, 0);
      grad.addColorStop(0, COLORS[who][1]);
      grad.addColorStop(0.35, COLORS[who][0]);
      grad.addColorStop(1, COLORS[who][1]);
      c.fillStyle = grad;
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
      c.shadowBlur = 0;
    };
    this.notes.forEach((n, i) => {
      const g = this.keyboard.geom(n[2]);
      if (!g) return;
      const bottom = H - (n[0] - this.t) * pps;
      const top = bottom - n[1] * pps + 3;
      if (bottom < 0 || top > H) return;
      c.globalAlpha = g.black ? 0.86 : 1;
      bar(g, top, Math.min(bottom, H), n[4], this.on.has(i));
    });
    c.globalAlpha = 1;
    // what the visitor plays rises from the keys
    const now = performance.now();
    this.mine = this.mine.filter((m) => m.to === null || (now - m.to) / 1000 < this.seconds);
    for (const m of this.mine) {
      const g = this.keyboard.geom(m.p);
      if (!g) continue;
      const bottom = m.to ? H - ((now - m.to) / 1000) * pps : H;
      c.globalAlpha = 0.9 * Math.max(0, Math.min(1, bottom / H + 0.15));
      bar(g, H - ((now - m.from) / 1000) * pps, bottom, "U", m.to === null);
    }
    c.globalAlpha = 1;
    // sparks and a glow where a note meets its key
    for (const [i, p] of this.on) {
      const g = this.keyboard.geom(p);
      if (!g) continue;
      const x = (g.x + g.w / 2) * W;
      const gr = c.createRadialGradient(x, H, 0, x, H, 46);
      gr.addColorStop(0, "rgba(255,250,238,.85)");
      gr.addColorStop(0.3, `${COLORS[this.notes[i][4]][0]}66`);
      gr.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = gr;
      c.fillRect(x - 46, H - 46, 92, 46);
    }
    this.sparks = this.sparks.filter((s) => (s.life -= dt * 1.5) > 0);
    for (const s of this.sparks) {
      s.y += s.vy * dt;
      s.vy *= 1 - dt * 1.8;
      c.globalAlpha = s.life;
      c.fillStyle = COLORS[s.who][0];
      c.beginPath();
      c.arc(s.x * W + s.vx * (1 - s.life), H - s.y, 1.5, 0, 7);
      c.fill();
    }
    c.globalAlpha = 1;
  }
}
