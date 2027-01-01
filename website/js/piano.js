// A keyboard you can click, slide across, and light up from code.
const BLACK = new Set([1, 3, 6, 8, 10]);
export const isBlack = (p) => BLACK.has(p % 12);

// C4 upwards on a computer keyboard, the same layout most music software uses
export const COMPUTER_KEYS = { a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66, g: 67, y: 68, h: 69, u: 70, j: 71, k: 72, o: 73, l: 74, p: 75, ";": 76 };

export class Keyboard {
  constructor(el, { lo, hi, onDown, onUp, label }) {
    this.el = el;
    this.handlers = { onDown, onUp };
    this.keys = new Map();
    this.held = new Map();
    this.lit = new Map();
    this.build(lo, hi, label);
    this.listen();
  }

  build(lo, hi, label) {
    this.lo = lo;
    this.hi = hi;
    this.el.replaceChildren();
    this.keys.clear();
    let whites = 0;
    for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites++;
    const w = 1 / whites;
    let i = 0;
    for (let p = lo; p <= hi; p++) {
      const k = document.createElement("div");
      const black = isBlack(p);
      const width = black ? w * 0.58 : w;
      // black keys sit slightly off centre, like on a real keyboard
      const nudge = { 1: -0.08, 3: 0.08, 6: -0.1, 8: 0, 10: 0.1 }[p % 12] ?? 0;
      const x = black ? i * w - width / 2 + nudge * w : i * w;
      k.className = black ? "bk" : "wk";
      k.style.left = `${x * 100}%`;
      k.style.width = `${width * 100}%`;
      k.dataset.p = p;
      if (label?.(p)) {
        const s = document.createElement("span");
        s.textContent = label(p);
        k.append(s);
      }
      this.el.append(k);
      this.keys.set(p, { el: k, x, w: width, black });
      if (!black) i++;
    }
  }

  geom(p) { return this.keys.get(p); }

  /** who: "L" or "R" for the piece, "U" for the visitor */
  press(p, who) {
    const k = this.keys.get(p);
    if (!k) return;
    this.lit.set(p, (this.lit.get(p) ?? 0) + 1);
    k.el.dataset.on = who;
  }

  release(p) {
    const k = this.keys.get(p);
    if (!k) return;
    const n = (this.lit.get(p) ?? 1) - 1;
    this.lit.set(p, Math.max(0, n));
    if (n <= 0) delete k.el.dataset.on;
  }

  down(p, source) {
    if (this.held.has(source)) this.up(source);
    if (!this.keys.has(p)) return;
    this.held.set(source, p);
    this.press(p, "U");
    this.handlers.onDown?.(p);
  }

  up(source) {
    const p = this.held.get(source);
    if (p === undefined) return;
    this.held.delete(source);
    this.release(p);
    this.handlers.onUp?.(p);
  }

  listen() {
    const at = (e) => {
      const k = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-p]");
      return k && this.el.contains(k) ? Number(k.dataset.p) : null;
    };
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      const p = at(e);
      if (p === null) return;
      e.target.releasePointerCapture?.(e.pointerId);
      this.down(p, e.pointerId);
    });
    window.addEventListener("pointermove", (e) => {
      if (!this.held.has(e.pointerId)) return;
      const p = at(e);
      if (p === null) this.up(e.pointerId);
      else if (p !== this.held.get(e.pointerId)) this.down(p, e.pointerId);
    });
    for (const t of ["pointerup", "pointercancel"]) window.addEventListener(t, (e) => this.up(e.pointerId));
  }
}

/** Sends computer-keyboard notes to whichever keyboard is on screen. */
export function computerKeys(getTarget) {
  const usable = (e) => !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  window.addEventListener("keydown", (e) => {
    const p = COMPUTER_KEYS[e.key.toLowerCase()];
    if (p === undefined || e.repeat || !usable(e)) return;
    getTarget()?.down(p, `key${p}`);
  });
  window.addEventListener("keyup", (e) => {
    const p = COMPUTER_KEYS[e.key.toLowerCase()];
    if (p !== undefined) getTarget()?.up(`key${p}`);
  });
}
