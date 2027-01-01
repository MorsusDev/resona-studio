import { BACH } from "./music.js";
import { Keyboard, computerKeys } from "./piano.js";
import { Roll, whileVisible, calm } from "./roll.js";
import { morph } from "./morph.js";
import { waitMode } from "./wait.js";
import { copyButtons, navShade, REPO } from "./site.js";
import * as sound from "./sound.js";

/* First screen */
const hero = document.querySelector(".hero");
const letGo = new Map();
let roll;
const small = matchMedia("(max-width: 760px)");
const range = () => (small.matches ? { lo: 48, hi: 84 } : { lo: 36, hi: 96 });
const kb = new Keyboard(hero.querySelector(".kb"), {
  ...range(),
  onDown(p) { sound.unlock(); letGo.set(p, sound.note(p, 76)); roll.userDown(p); },
  onUp(p) { letGo.get(p)?.(); letGo.delete(p); roll.userUp(p); },
});
roll = new Roll({ canvas: hero.querySelector("canvas"), keyboard: kb, notes: BACH, end: 37.8 });
small.addEventListener("change", () => { const { lo, hi } = range(); kb.build(lo, hi); });
whileVisible(hero, (dt) => roll.step(calm && !roll.audible ? 0 : dt));
if (calm) { roll.t = 2; }

// one quiet run up the keys when the page opens
if (!calm) {
  [...kb.keys.keys()].forEach((p, i) => {
    setTimeout(() => kb.press(p, p < 60 ? "L" : "R"), 250 + i * 16);
    setTimeout(() => kb.release(p), 400 + i * 16);
  });
}

const soundBtn = hero.querySelector(".hero-sound");
soundBtn.addEventListener("click", async () => {
  if (roll.audible) { roll.audible = false; soundBtn.textContent = "Play with sound"; soundBtn.setAttribute("aria-pressed", "false"); return; }
  soundBtn.textContent = "Loading the piano";
  await sound.unlock();
  roll.restart();
  roll.audible = true;
  soundBtn.textContent = "Mute";
  soundBtn.setAttribute("aria-pressed", "true");
});
new IntersectionObserver(([e]) => { if (!e.isIntersecting && roll.audible) soundBtn.click(); }).observe(hero);

/* Recording to sheet music, then Wait Mode */
morph(document.querySelector(".story"));
const waitRoot = document.querySelector(".wait-stage");
const waitKb = waitMode(waitRoot);
computerKeys(() => {
  const r = waitRoot.getBoundingClientRect();
  if (r.top < innerHeight * 0.7 && r.bottom > innerHeight * 0.3) return waitKb;
  return hero.getBoundingClientRect().bottom > innerHeight * 0.3 ? kb : null;
});

/* Looks */
const looks = document.querySelector(".looks");
const view = looks.querySelector(".looks-view");
let top = view.querySelector("img");
for (const input of looks.querySelectorAll("input")) {
  input.addEventListener("change", async () => {
    const img = new Image();
    img.alt = `Resona Studio in the ${input.dataset.name} look`;
    img.srcset = `assets/look_${input.value}-s.webp 1008w, assets/look_${input.value}.webp 2016w`;
    img.sizes = top.sizes;
    img.src = `assets/look_${input.value}.webp`;
    await img.decode().catch(() => {});
    if (!input.checked) return;
    looks.style.setProperty("--look", input.dataset.bg);
    const from = input.closest("label").getBoundingClientRect();
    const box = view.getBoundingClientRect();
    const at = `${from.left + from.width / 2 - box.left}px ${from.top - box.top}px`;
    const old = top;
    top = img;
    view.append(img);
    const far = Math.hypot(box.width, box.height) * 1.2;
    const a = img.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${far}px at ${at})` }], { duration: calm ? 1 : 900, easing: "cubic-bezier(.3,.7,.2,1)" });
    a.finished.then(() => old.remove()).catch(() => {});
  });
}

/* One octave of features */
for (const row of document.querySelectorAll(".octave li")) {
  const play = () => { if (sound.ready()) sound.note(Number(row.dataset.note), 46, 0, 0.5); };
  row.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") play(); });
  row.addEventListener("click", () => { sound.unlock().then(play); });
}

/* Downloads: put the visitor's system first and link straight to the newest files */
const os = /android|iphone|ipad/i.test(navigator.userAgent) ? "" : /win/i.test(navigator.userAgent) ? "windows" : /mac/i.test(navigator.userAgent) ? "mac" : /linux/i.test(navigator.userAgent) ? "linux" : "";
const mine = document.querySelector(`[data-os="${os}"]`);
if (mine) {
  mine.classList.add("is-mine");
  mine.parentElement.prepend(mine);
  const b = document.querySelector(".hero-get");
  b.textContent = `Download for ${mine.querySelector("h3").textContent}`;
}
fetch(`https://api.github.com/repos/${REPO.split("com/")[1]}/releases/latest`)
  .then((r) => (r.ok ? r.json() : null))
  .then((rel) => {
    if (!rel) return;
    for (const a of document.querySelectorAll("[data-file]")) {
      const f = rel.assets.find((x) => x.name.endsWith(a.dataset.file));
      if (f) a.href = f.browser_download_url;
    }
    document.querySelector(".get-version").textContent = `Version ${rel.tag_name.replace("v", "")}`;
  })
  .catch(() => {});

copyButtons();
navShade();
