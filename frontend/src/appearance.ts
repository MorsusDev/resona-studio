/**
 * Appearance settings: theme, accent, paper, falling-note background, glass and effects.
 * Colours live in styles/tokens.css and are switched with data attributes on <html>.
 * Hand colours are part of the pianist settings (midi/midiSettings.ts) because the LED strip uses them too.
 */

import { applyGlassTint, DEFAULT_GLASS_TINT, loadGlassTint } from "./components/ui/liquidGlass";
import type { HandPaletteId } from "./midi/midiSettings";

export type ThemeMode = "dark" | "light" | "system";
export type AccentId = "ivory" | "blue" | "amber" | "green" | "rose" | "violet";
export type PaperId = "ivory" | "white" | "sepia" | "grey" | "dark";
export type StageId = "graphite" | "black" | "navy" | "plum" | "forest";
export type RollFxPreset = "minimal" | "studio" | "cinema";

export interface Appearance {
  mode: ThemeMode;
  accent: AccentId;
  paper: PaperId;
  stage: StageId;
  /** 0 = clear, 100 = tinted */
  glass: number;
  fx: RollFxPreset;
}

export const DEFAULT_APPEARANCE: Appearance = {
  mode: "dark",
  accent: "ivory",
  paper: "ivory",
  stage: "graphite",
  glass: DEFAULT_GLASS_TINT,
  fx: "cinema",
};

interface Swatch<T> {
  id: T;
  label: string;
  /** Must match the value in tokens.css */
  css: string;
}

export const ACCENTS: ReadonlyArray<Swatch<AccentId>> = [
  { id: "ivory", label: "Ivory", css: "#eceae4" },
  { id: "blue", label: "Blue", css: "#82b4ee" },
  { id: "amber", label: "Amber", css: "#ecb060" },
  { id: "green", label: "Green", css: "#6fcf9e" },
  { id: "rose", label: "Rose", css: "#ee94ab" },
  { id: "violet", label: "Violet", css: "#b6a0f2" },
];

export const PAPERS: ReadonlyArray<Swatch<PaperId>> = [
  { id: "ivory", label: "Ivory", css: "#f6f3ec" },
  { id: "white", label: "White", css: "#ffffff" },
  { id: "sepia", label: "Sepia", css: "#f1e4ca" },
  { id: "grey", label: "Grey", css: "#dfdedb" },
  { id: "dark", label: "Dark", css: "#151518" },
];

export const STAGES: ReadonlyArray<Swatch<StageId>> = [
  { id: "graphite", label: "Graphite", css: "#0d0e12" },
  { id: "black", label: "Black", css: "#000000" },
  { id: "navy", label: "Navy", css: "#0a1326" },
  { id: "plum", label: "Plum", css: "#190d1e" },
  { id: "forest", label: "Forest", css: "#0a1811" },
];

export const stageCss = (id: StageId): string => (STAGES.find((s) => s.id === id) ?? STAGES[0]).css;

export interface AppearancePreset {
  id: string;
  label: string;
  hands: HandPaletteId;
  look: Appearance;
}

export const PRESETS: ReadonlyArray<AppearancePreset> = [
  { id: "studio", label: "Studio", hands: "classic", look: DEFAULT_APPEARANCE },
  {
    id: "daylight",
    label: "Daylight",
    hands: "classic",
    look: { mode: "light", accent: "ivory", paper: "ivory", stage: "graphite", glass: 50, fx: "cinema" },
  },
  {
    id: "midnight",
    label: "Midnight",
    hands: "ice_coral",
    look: { mode: "dark", accent: "blue", paper: "dark", stage: "navy", glass: 50, fx: "cinema" },
  },
  {
    id: "rosewood",
    label: "Rosewood",
    hands: "rose_brass",
    look: { mode: "dark", accent: "rose", paper: "sepia", stage: "plum", glass: 50, fx: "cinema" },
  },
  {
    id: "conservatory",
    label: "Conservatory",
    hands: "emerald_amber",
    look: { mode: "light", accent: "green", paper: "white", stage: "forest", glass: 50, fx: "studio" },
  },
  {
    id: "contrast",
    label: "High contrast",
    hands: "colorblind_blue_orange",
    look: { mode: "dark", accent: "ivory", paper: "white", stage: "black", glass: 100, fx: "minimal" },
  },
];

const STORAGE_KEY = "resona_appearance_v1";

export function loadAppearance(): Appearance {
  const look = { ...DEFAULT_APPEARANCE, glass: loadGlassTint() };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return look;
    const saved = JSON.parse(raw) as Partial<Appearance>;
    const known = <T,>(list: ReadonlyArray<{ id: T }>, id: unknown, fallback: T): T =>
      list.find((x) => x.id === id)?.id ?? fallback;
    return {
      mode: saved.mode === "light" || saved.mode === "system" ? saved.mode : "dark",
      accent: known(ACCENTS, saved.accent, look.accent),
      paper: known(PAPERS, saved.paper, look.paper),
      stage: known(STAGES, saved.stage, look.stage),
      glass: typeof saved.glass === "number" ? Math.max(0, Math.min(100, saved.glass)) : look.glass,
      fx: saved.fx === "minimal" || saved.fx === "studio" ? saved.fx : "cinema",
    };
  } catch {
    return look;
  }
}

export function saveAppearance(look: Appearance): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(look));
  } catch {
    // Storage can be unavailable in private windows; the look then lasts for this session
  }
}

const systemDark = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let currentMode: ThemeMode = "dark";

function applyMode(): void {
  const light = currentMode === "light" || (currentMode === "system" && systemDark?.matches === false);
  document.documentElement.dataset.theme = light ? "light" : "dark";
}
systemDark?.addEventListener("change", applyMode);

export function applyAppearance(look: Appearance): void {
  const data = document.documentElement.dataset;
  currentMode = look.mode;
  applyMode();
  data.accent = look.accent;
  data.paper = look.paper;
  data.stage = look.stage;
  applyGlassTint(look.glass);
}
