/** Look of the app: presets, light or dark, hand colours, accent, paper, background, glass and effects. */

import React from "react";
import { Pipette, RotateCcw } from "lucide-react";
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  PAPERS,
  PRESETS,
  STAGES,
  stageCss,
  type Appearance,
  type AppearancePreset,
  type RollFxPreset,
  type ThemeMode,
} from "../appearance";
import { getHandPalette, HAND_PALETTES, type HandPaletteId } from "../midi/midiSettings";
import { useStudioStore } from "../store/studioStore";
import { Segmented } from "./ui/Glass";
import { StudioSlider } from "./ui/StudioControls";

const Section: React.FC<{ title: string; value?: string; children: React.ReactNode }> = ({ title, value, children }) => (
  <section className="space-y-2.5">
    <div className="flex items-baseline justify-between">
      <h3 className="text-[13.5px] font-medium text-[var(--color-text-primary)]">{title}</h3>
      {value && <span className="text-[12.5px] text-[var(--color-text-secondary)]">{value}</span>}
    </div>
    {children}
  </section>
);

const ring = (on: boolean) =>
  on ? "outline-2 outline-offset-2 outline-[var(--color-text-primary)] outline-solid" : "";

function Swatches<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string; css: string }>;
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center gap-2.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          aria-label={o.label}
          title={o.label}
          onClick={() => onChange(o.id)}
          style={{ backgroundColor: o.css }}
          className={`key key-sm swatch w-8 h-8 rounded-full cursor-pointer ${ring(o.id === value)}`}
        />
      ))}
    </div>
  );
}

/** Miniature of the app: paper on top, falling notes below, accent as the play button */
const PresetThumb: React.FC<{ preset: AppearancePreset }> = ({ preset }) => {
  const { look } = preset;
  const hands = getHandPalette(preset.hands);
  const paper = PAPERS.find((p) => p.id === look.paper)?.css;
  const ink = look.paper === "dark" ? "#eceae4" : "#232220";
  const pane = look.mode === "light" ? "#f4f2ec" : "#35353a";
  const lightIvory = look.mode === "light" && look.accent === "ivory";
  const accent = lightIvory ? "#2b2a27" : ACCENTS.find((a) => a.id === look.accent)?.css;
  return (
    <span aria-hidden="true" className="relative block h-[58px] rounded-[9px] overflow-hidden" style={{ backgroundColor: paper }}>
      {[9, 13, 17].map((y) => (
        <span key={y} className="absolute left-[34px] right-2 h-px opacity-45" style={{ top: y, backgroundColor: ink }} />
      ))}
      <span className="absolute inset-x-0 bottom-0 h-[32px]" style={{ backgroundColor: stageCss(look.stage) }} />
      <span className="absolute left-[44px] bottom-[11px] w-[7px] h-[14px] rounded-[3px]" style={{ backgroundColor: hands.lhCss }} />
      <span className="absolute left-[56px] bottom-[17px] w-[7px] h-[9px] rounded-[3px]" style={{ backgroundColor: hands.lhCss }} />
      <span className="absolute right-[30px] bottom-[9px] w-[7px] h-[12px] rounded-[3px]" style={{ backgroundColor: hands.rhCss }} />
      <span className="absolute right-[17px] bottom-[15px] w-[7px] h-[14px] rounded-[3px]" style={{ backgroundColor: hands.rhCss }} />
      <span className="absolute left-1.5 top-1.5 bottom-1.5 w-[22px] rounded-[6px]" style={{ backgroundColor: pane }}>
        <span className="absolute left-[6px] bottom-[6px] w-[10px] h-[10px] rounded-full" style={{ backgroundColor: accent }} />
      </span>
    </span>
  );
};

export const AppearancePanel: React.FC = () => {
  const look = useStudioStore((s) => s.appearance);
  const setAppearance = useStudioStore((s) => s.setAppearance);
  const handId = useStudioStore((s) => s.hardware.handPaletteId);
  const customRh = useStudioStore((s) => s.hardware.handCustomRh);
  const customLh = useStudioStore((s) => s.hardware.handCustomLh);
  const updateHardware = useStudioStore((s) => s.updateHardware);

  const isActive = (p: AppearancePreset) =>
    p.hands === handId && (Object.keys(p.look) as Array<keyof Appearance>).every((k) => p.look[k] === look[k]);
  const applyPreset = (hands: HandPaletteId, next: Appearance) => {
    setAppearance(next);
    void updateHardware({ handPaletteId: hands });
  };
  const nameOf = (list: ReadonlyArray<{ id: string; label: string }>, id: string) => list.find((x) => x.id === id)?.label;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">Appearance</h2>
        <button
          type="button"
          onClick={() => applyPreset("classic", DEFAULT_APPEARANCE)}
          className="key key-sm inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-[var(--fill-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer"
          title="Go back to the default look"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </button>
      </div>

      <div className="grid grid-cols-2 gap-x-2.5 gap-y-3">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={isActive(p)}
            onClick={() => applyPreset(p.hands, p.look)}
            className="press text-left cursor-pointer"
          >
            <span className={`block rounded-[9px] shadow-[0_0_0_0.5px_var(--key-drop),0_2px_6px_var(--key-drop)] ${ring(isActive(p))}`}>
              <PresetThumb preset={p} />
            </span>
            <span className="block mt-1.5 text-[12.5px] text-[var(--color-text-secondary)]">{p.label}</span>
          </button>
        ))}
      </div>

      <Section title="Mode">
        <Segmented<ThemeMode>
          ariaLabel="Mode"
          fill
          value={look.mode}
          onChange={(mode) => setAppearance({ mode })}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
            { value: "system", label: "System", title: "Follow your computer's light or dark setting" },
          ]}
        />
      </Section>

      <Section title="Hands" value={getHandPalette(handId).label}>
        <div role="radiogroup" aria-label="Hand colours" className="grid grid-cols-6 gap-x-2 gap-y-3">
          {[...HAND_PALETTES, getHandPalette("custom")].map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={p.id === handId}
              aria-label={p.label}
              title={p.label}
              onClick={() => void updateHardware({ handPaletteId: p.id })}
              style={{ backgroundImage: `linear-gradient(100deg, ${p.lhCss} 50%, ${p.rhCss} 50%)` }}
              className={`key key-sm swatch inline-flex items-center justify-center w-8 h-8 rounded-full cursor-pointer ${ring(p.id === handId)}`}
            >
              {p.id === "custom" && <Pipette className="w-4 h-4 text-[#141416]" />}
            </button>
          ))}
        </div>
        {handId === "custom" && (
          <div className="flex items-center gap-4 pt-1">
            {(
              [
                ["Left", customLh, "handCustomLh"],
                ["Right", customRh, "handCustomRh"],
              ] as const
            ).map(([label, value, key]) => (
              <label key={key} className="flex items-center gap-2 text-[13px] text-[var(--color-text-secondary)] cursor-pointer">
                <input
                  type="color"
                  value={value}
                  onChange={(e) => void updateHardware({ [key]: e.target.value })}
                  className="color-well"
                />
                {label}
              </label>
            ))}
          </div>
        )}
      </Section>

      <Section title="Accent" value={nameOf(ACCENTS, look.accent)}>
        <Swatches label="Accent" options={ACCENTS} value={look.accent} onChange={(accent) => setAppearance({ accent })} />
      </Section>

      <Section title="Paper" value={nameOf(PAPERS, look.paper)}>
        <Swatches label="Paper" options={PAPERS} value={look.paper} onChange={(paper) => setAppearance({ paper })} />
      </Section>

      <Section title="Behind the falling notes" value={nameOf(STAGES, look.stage)}>
        <Swatches label="Falling-note background" options={STAGES} value={look.stage} onChange={(stage) => setAppearance({ stage })} />
      </Section>

      <Section title="Glass">
        <StudioSlider
          min={0}
          max={100}
          step={5}
          defaultValue={DEFAULT_APPEARANCE.glass}
          value={look.glass}
          onChange={(glass) => setAppearance({ glass })}
          className="w-full"
          title="Clear shows more of the music, tinted is easier to read"
        />
        <div className="flex justify-between text-[12.5px] text-[var(--color-text-secondary)]">
          <span>Clear</span>
          <span>Tinted</span>
        </div>
      </Section>

      <Section title="Note effects">
        <Segmented<RollFxPreset>
          ariaLabel="Falling-note effects"
          fill
          value={look.fx}
          onChange={(fx) => setAppearance({ fx })}
          options={[
            { value: "minimal", label: "None" },
            { value: "studio", label: "Some" },
            { value: "cinema", label: "Full" },
          ]}
        />
      </Section>
    </div>
  );
};
