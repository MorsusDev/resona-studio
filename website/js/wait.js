// Wait Mode, in small: the music stops at every note until the visitor plays it.
import { ELISE } from "./music.js";
import { Keyboard, COMPUTER_KEYS } from "./piano.js";
import { COLORS, fit, whileVisible } from "./roll.js";
import * as sound from "./sound.js";

export function waitMode(root) {
  const canvas = root.querySelector("canvas");
  const status = root.querySelector(".wait-status");
  const again = root.querySelector(".wait-again");
  const midi = document.querySelector(".wait-midi");
  const right = ELISE.filter((n) => n[4] === "R");
  const left = ELISE.filter((n) => n[4] === "L");
  const letters = Object.fromEntries(Object.entries(COMPUTER_KEYS).map(([k, p]) => [p, k.toUpperCase()]));
  const SECONDS = 2.1;
  let t, next, wrong, glow, leftDone;
  const letGo = new Map();

  const kb = new Keyboard(root.querySelector(".kb"), {
    lo: 57, hi: 77,
    label: (p) => letters[p],
    onDown(p) {
      sound.unlock();
      letGo.set(p, sound.note(p, 74));
      judge(p);
    },
    onUp(p) { letGo.get(p)?.(); letGo.delete(p); },
  });

  function hint() {
    kb.el.querySelector("[data-next]")?.removeAttribute("data-next");
    if (next < right.length) kb.geom(right[next][2]).el.dataset.next = "";
  }

  function reset() {
    t = -0.9; next = 0; wrong = 0; glow = 0; leftDone = new Set();
    again.hidden = true;
    status.textContent = "Play the lit key.";
    hint();
  }

  function judge(p) {
    if (next >= right.length) return;
    const n = right[next];
    if (p !== n[2]) {
      wrong++;
      const el = kb.geom(p).el;
      el.dataset.bad = "";
      setTimeout(() => el.removeAttribute("data-bad"), 260);
      status.textContent = "Not that one. The music waits.";
      return;
    }
    if (n[0] - t > 0.6) return;
    t = Math.max(t, n[0]);
    next++;
    glow = 1;
    status.textContent = next < 5 ? "Yes. Keep going." : next === 9 ? "You know this one." : status.textContent === "Not that one. The music waits." ? "There it is." : status.textContent;
    hint();
    if (next === right.length) {
      status.textContent = wrong === 0 ? `That was Für Elise. ${right.length} notes, no mistakes.` : `That was Für Elise. ${right.length} notes, ${wrong} wrong ${wrong === 1 ? "key" : "keys"}.`;
      again.hidden = false;
    }
  }

  again.addEventListener("click", reset);

  if (navigator.requestMIDIAccess) {
    midi.hidden = false;
    midi.addEventListener("click", async () => {
      try {
        const access = await navigator.requestMIDIAccess();
        const hook = () => {
          const inputs = [...access.inputs.values()];
          for (const inp of inputs) inp.onmidimessage = ({ data: [s, p, v] }) => {
            if ((s & 0xf0) === 0x90 && v > 0) kb.down(p, `midi${p}`);
            else if ((s & 0xf0) === 0x80 || (s & 0xf0) === 0x90) kb.up(`midi${p}`);
          };
          midi.textContent = inputs.length ? `Connected: ${inputs[0].name}` : "No keyboard found. Plug one in.";
        };
        access.onstatechange = hook;
        sound.unlock();
        hook();
      } catch {
        midi.textContent = "Your browser blocked MIDI access.";
      }
    });
  }

  reset();
  whileVisible(root, (dt) => {
    const stopAt = next < right.length ? right[next][0] : Infinity;
    t = Math.min(stopAt, t + dt);
    left.forEach((n, i) => {
      if (!leftDone.has(i) && t >= n[0] - 0.01 && next > 0) { leftDone.add(i); if (sound.ready()) sound.note(n[2], 52, 0, 0.6); }
    });
    glow = Math.max(0, glow - dt * 3);
    const [c, W, H] = fit(canvas);
    c.clearRect(0, 0, W, H);
    const pps = H / SECONDS;
    right.forEach((n, i) => {
      const g = kb.geom(n[2]);
      const bottom = Math.min(H, H - (n[0] - t) * pps);
      const top = H - (n[0] + n[1] - t) * pps + 4;
      if (top > H || bottom < 0) return;
      const x = g.x * W + 2;
      const w = g.w * W - 4;
      const waiting = i === next && t >= n[0] - 0.001;
      c.globalAlpha = i < next ? 0.35 : 1;
      if (waiting) { c.shadowColor = COLORS.R[0]; c.shadowBlur = 18 + 10 * Math.sin(performance.now() / 260); }
      const grad = c.createLinearGradient(x, 0, x + w, 0);
      grad.addColorStop(0, COLORS.R[1]); grad.addColorStop(0.35, COLORS.R[0]); grad.addColorStop(1, COLORS.R[1]);
      c.fillStyle = grad;
      c.beginPath();
      c.roundRect(x, top, w, Math.max(4, bottom - top), Math.min(8, w / 2));
      c.fill();
      c.shadowBlur = 0;
    });
    c.globalAlpha = 1;
    if (glow > 0) {
      const gr = c.createLinearGradient(0, H - 70, 0, H);
      gr.addColorStop(0, "rgba(141,187,230,0)");
      gr.addColorStop(1, `rgba(141,187,230,${0.4 * glow})`);
      c.fillStyle = gr;
      c.fillRect(0, H - 70, W, 70);
    }
  });
  return kb;
}
