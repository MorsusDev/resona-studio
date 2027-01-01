/**
 * Liquid Glass lens maths.
 *
 * Builds an SVG displacement map for a rounded rectangle whose rim bends light like a convex
 * glass edge (Snell's law, n = 1.5). Chromium / WebView2 is the only engine that accepts an SVG
 * filter inside `backdrop-filter`; WKWebView and WebKitGTK keep the plain frosted blur.
 */

import { useEffect, useId, type RefObject } from "react";

const SVG_NS = "http://www.w3.org/2000/svg";
const REFRACTIVE_INDEX = 1.5;
const LUT_SIZE = 128;

export const supportsLens: boolean =
  typeof navigator !== "undefined" &&
  /Chrome\/|Edg\//.test(navigator.userAgent) &&
  typeof CSS !== "undefined" &&
  CSS.supports("backdrop-filter", "url(#a) blur(1px)");

/** Inward shift (0..1) by distance from the rim (0 = rim, 1 = where the glass turns flat). */
const RIM_PROFILE: Float32Array = (() => {
  const height = (t: number) => Math.pow(1 - Math.pow(1 - t, 4), 0.25);
  const lut = new Float32Array(LUT_SIZE);
  let max = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = (i + 0.5) / LUT_SIZE;
    const d = 0.001;
    const slope = (height(Math.min(1, t + d)) - height(Math.max(0, t - d))) / (2 * d);
    const incidence = Math.atan(slope);
    const refracted = Math.asin(Math.sin(incidence) / REFRACTIVE_INDEX);
    lut[i] = Math.tan(incidence - refracted) * (0.35 + height(t));
    max = Math.max(max, lut[i]);
  }
  return lut.map((v) => v / max);
})();

function buildDisplacementMap(w: number, h: number, radius: number, bezel: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(w, h);
  const px = img.data;
  const r = Math.min(radius, w / 2, h / 2);
  const hw = w / 2 - r;
  const hh = h / 2 - r;

  for (let y = 0; y < h; y++) {
    const cy = y + 0.5 - h / 2;
    const qy = Math.abs(cy) - hh;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = 128;
      px[i + 1] = 128;
      px[i + 2] = 128;
      px[i + 3] = 255;

      const cx = x + 0.5 - w / 2;
      const qx = Math.abs(cx) - hw;
      // Signed distance to the rounded rectangle, and the outward normal at the closest rim point
      let depth: number;
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1;
        depth = r - len;
        nx = (qx / len) * Math.sign(cx);
        ny = (qy / len) * Math.sign(cy);
      } else if (qx > qy) {
        depth = r - qx;
        nx = Math.sign(cx);
      } else {
        depth = r - qy;
        ny = Math.sign(cy);
      }
      if (depth <= 0 || depth >= bezel) continue;
      const mag = RIM_PROFILE[Math.min(LUT_SIZE - 1, Math.floor((depth / bezel) * LUT_SIZE))];
      // A convex rim pulls in light from further inside the pane
      px[i] = Math.round(128 - nx * mag * 127);
      px[i + 1] = Math.round(128 - ny * mag * 127);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

let defsRoot: SVGSVGElement | null = null;
function getDefsRoot(): SVGSVGElement {
  if (!defsRoot || !defsRoot.isConnected) {
    defsRoot = document.createElementNS(SVG_NS, "svg");
    defsRoot.setAttribute("aria-hidden", "true");
    defsRoot.setAttribute("class", "no-print");
    defsRoot.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
    document.body.appendChild(defsRoot);
  }
  return defsRoot;
}

interface LensOptions {
  enabled: boolean;
  radius: number;
  /** Width of the curved rim in px */
  bezel: number;
  /** Strongest bend in px */
  strength: number;
}

/** Keeps a lens filter sized to `ref` and exposes it to CSS as `--lens`. */
export function useLens(ref: RefObject<HTMLElement | null>, { enabled, radius, bezel, strength }: LensOptions): void {
  const id = `lens${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || !supportsLens) return;

    const filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", id);
    filter.setAttribute("color-interpolation-filters", "sRGB");
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("x", "0");
    filter.setAttribute("y", "0");
    const image = document.createElementNS(SVG_NS, "feImage");
    image.setAttribute("result", "map");
    image.setAttribute("x", "0");
    image.setAttribute("y", "0");
    image.setAttribute("preserveAspectRatio", "none");
    const displace = document.createElementNS(SVG_NS, "feDisplacementMap");
    displace.setAttribute("in", "SourceGraphic");
    displace.setAttribute("in2", "map");
    displace.setAttribute("xChannelSelector", "R");
    displace.setAttribute("yChannelSelector", "G");
    displace.setAttribute("scale", String(strength * 2));
    filter.append(image, displace);
    getDefsRoot().appendChild(filter);

    let lastKey = "";
    let timer = 0;
    const update = () => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      const key = `${w}x${h}`;
      if (w < 4 || h < 4 || key === lastKey) return;
      lastKey = key;
      for (const node of [filter, image]) {
        node.setAttribute("width", String(w));
        node.setAttribute("height", String(h));
      }
      image.setAttribute("href", buildDisplacementMap(w, h, radius, bezel));
      el.style.setProperty("--lens", `url(#${id})`);
    };
    update();
    // Rebuilding the map is the costly part, so wait for a resize to settle
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 90);
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      filter.remove();
      el.style.removeProperty("--lens");
    };
  }, [ref, id, enabled, radius, bezel, strength]);
}

// ---------------------------------------------------------------------------
// Clear <-> tinted preference (same idea as the iOS 27 / macOS 27 slider)
// ---------------------------------------------------------------------------

const TINT_STORAGE_KEY = "resona_glass_tint_v1";
export const DEFAULT_GLASS_TINT = 50;

/** Value saved before glass became part of the appearance settings */
export function loadGlassTint(): number {
  try {
    const raw = window.localStorage.getItem(TINT_STORAGE_KEY);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : DEFAULT_GLASS_TINT;
  } catch {
    return DEFAULT_GLASS_TINT;
  }
}

export function applyGlassTint(value: number): void {
  document.documentElement.style.setProperty("--glass-tint", String(value / 100));
}
