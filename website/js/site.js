// Shared by both pages.
export const REPO = "https://github.com/MorsusDev/resona-studio";

export function copyButtons() {
  for (const b of document.querySelectorAll("[data-copy]")) {
    const label = b.textContent;
    b.addEventListener("click", async () => {
      const text = b.dataset.copy || b.closest(".code").querySelector("pre:not([hidden])").textContent;
      try { await navigator.clipboard.writeText(text.trim()); b.textContent = "Copied"; } catch { b.textContent = "Press Ctrl+C"; }
      setTimeout(() => (b.textContent = label), 1600);
    });
  }
}

/** Keeps the top bar readable: it matches the section under it, and hides while reading down. */
export function navShade() {
  const nav = document.querySelector(".nav");
  const areas = [...document.querySelectorAll("main > section, footer")];
  const run = () => {
    const y = nav.offsetHeight / 2;
    const area = areas.find((a) => { const r = a.getBoundingClientRect(); return r.top <= y && r.bottom > y; });
    const bg = area ? getComputedStyle(area.querySelector(".story-stage") ?? area).backgroundColor : "";
    const [r, , , alpha = 1] = (bg.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number);
    if (alpha) nav.style.setProperty("--bar", bg);
    else nav.style.removeProperty("--bar");
    nav.classList.toggle("on-paper", alpha > 0 && r > 128);
    nav.classList.toggle("is-moved", scrollY > 40);
  };
  // sections keep changing color for a moment after scrolling stops or a look is picked
  let until = 0;
  let raf = 0;
  const loop = (now) => { run(); raf = now < until ? requestAnimationFrame(loop) : 0; };
  const wake = () => { until = performance.now() + 1100; if (!raf) raf = requestAnimationFrame(loop); };
  let last = scrollY;
  addEventListener("scroll", () => {
    if (Math.abs(scrollY - last) > 6) { nav.classList.toggle("is-away", scrollY > last && scrollY > 120); last = scrollY; }
    wake();
  }, { passive: true });
  addEventListener("change", wake);
  addEventListener("resize", wake);
  wake();
}
