/**
 * Shared form controls. They sit on glass panes, so they use plain fills and never their own glass:
 * - StudioLogoMark: Minimal monochrome geometric piano-key mark
 * - StudioSelect: Headless @base-ui/react dark popover select
 * - StudioSlider: Precision DAW fader (Shift-drag fine control + double-click reset)
 * - StudioSwitch: Crisp Apple/Linear pill toggle switch (replaces ugly native checkboxes)
 * - StudioMenu: Clean floating action menu
 */

import React, { useRef } from "react";
import { Select } from "@base-ui/react/select";
import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";

export const StudioLogoMark: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
  <span className={`relative inline-flex items-center justify-center shrink-0 select-none pointer-events-none ${className}`}>
    <span
      aria-hidden="true"
      className="absolute inset-0 rounded-full bg-[var(--color-text-primary)]/26 blur-[6px] scale-95"
    />
    <img
      src="/resona-icon-192.png"
      alt="Resona Studio"
      draggable={false}
      className="relative w-full h-full object-contain drop-shadow-[0_0_3px_rgba(255,255,255,0.22)]"
    />
  </span>
);

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface StudioSelectProps<T extends string = string> {
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (val: T) => void;
  disabled?: boolean;
  className?: string;
  mono?: boolean;
  variant?: "dark" | "paper";
  title?: string;
}

export function StudioSelect<T extends string = string>({
  value,
  options,
  onChange,
  disabled,
  className = "",
  mono = false,
  variant = "dark",
  title,
}: StudioSelectProps<T>) {
  const activeLabel = options.find((o) => o.value === value)?.label ?? value;
  const triggerCls =
    variant === "paper"
      ? "bg-[#ECE8DF]/90 hover:bg-[#E4DFD4] border border-black/12 text-[#232220]"
      : "key bg-[var(--fill)] hover:bg-[var(--fill-hover)] text-[var(--color-text-primary)]";

  return (
    <Select.Root
      value={value}
      disabled={disabled}
      onValueChange={(v) => {
        if (v !== null) onChange(v as T);
      }}
    >
      <Select.Trigger
        title={title}
        className={`inline-flex items-center justify-between gap-1.5 h-[32px] pl-3.5 pr-2.5 rounded-full text-[13.5px] disabled:opacity-40 cursor-pointer transition-colors ${triggerCls} ${
          mono ? "mono-num" : ""
        } ${className}`}
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown className="w-3.5 h-3.5 opacity-55 shrink-0" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <Select.Popup className="surface-popover p-1.5 min-w-[148px] max-h-[300px] overflow-y-auto outline-none">
            {options.map((opt) => (
              <Select.Item
                key={opt.value}
                value={opt.value}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-[13.5px] text-[var(--color-text-secondary)] data-[highlighted]:bg-[var(--fill-strong)] data-[highlighted]:text-[var(--color-text-primary)] cursor-pointer outline-none ${
                  mono ? "mono-num" : ""
                }`}
              >
                <Select.ItemText>{opt.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check className="w-3.5 h-3.5 text-[var(--color-text-primary)]" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

interface StudioSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue: number;
  onChange: (val: number) => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  /** CSS colour of the filled part of the track */
  color?: string;
}

export const StudioSlider: React.FC<StudioSliderProps> = ({
  value,
  min,
  max,
  step = 0.05,
  defaultValue,
  onChange,
  disabled,
  className = "",
  title,
  color,
}) => {
  const shiftRef = useRef(false);
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={shiftRef.current ? step / 4 : step}
      disabled={disabled}
      value={value}
      style={{ "--slider-pct": `${pct}%`, ...(color ? { "--slider-color": color } : {}) } as React.CSSProperties}
      onPointerDown={(e) => {
        shiftRef.current = e.shiftKey;
      }}
      onPointerMove={(e) => {
        shiftRef.current = e.shiftKey;
      }}
      onDoubleClick={() => {
        if (!disabled) onChange(defaultValue);
      }}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`studio-slider disabled:opacity-35 ${className}`}
      title={title ? `${title} · Double-click to reset · Shift-drag for fine control` : "Double-click to reset"}
    />
  );
};

interface StudioSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  description?: string;
  title?: string;
}

export const StudioSwitch: React.FC<StudioSwitchProps> = ({
  checked,
  onChange,
  disabled,
  label,
  description,
  title,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    title={title}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-3 py-0.5 text-left disabled:opacity-40 cursor-pointer group"
  >
    <span className="min-w-0">
      <span className="block text-[14px] text-[var(--color-text-primary)] group-hover:text-[var(--color-text-primary)] transition-colors">
        {label}
      </span>
      {description && (
        <span className="block text-[12.5px] text-[var(--color-text-muted)] leading-snug">{description}</span>
      )}
    </span>
    <span
      className={`relative inline-flex items-center w-[46px] h-[24px] rounded-full transition-colors duration-200 shrink-0 ${
        checked ? "bg-[var(--accent-on)]" : "bg-[var(--fill-strong)]"
      }`}
    >
      <span
        className={`switch-knob w-[26px] h-[20px] rounded-full bg-[linear-gradient(#fff,#e6e1d6)] shadow-[0_1px_0_#a39d8e,0_2px_4px_rgba(0,0,0,0.4)] ${
          checked ? "switch-knob-on ml-[18px]" : "ml-[2px]"
        }`}
      />
    </span>
  </button>
);

export interface StudioMenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}

export const StudioMenu: React.FC<{
  trigger: React.ReactNode;
  items: StudioMenuItem[];
  disabled?: boolean;
}> = ({ trigger, items, disabled }) => (
  <Menu.Root>
    <Menu.Trigger disabled={disabled} className="rounded-full">
      {trigger}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner sideOffset={6} align="end" className="z-50">
        <Menu.Popup className="surface-popover p-1.5 min-w-[260px] outline-none">
          {items.map((it) => (
            <Menu.Item
              key={it.label}
              onClick={it.onClick}
              className={`flex items-center justify-between gap-4 px-2.5 py-2 rounded-md text-[13.5px] outline-none cursor-pointer data-[highlighted]:bg-[var(--fill-strong)] ${
                it.danger ? "text-[var(--tone-bad)]" : "text-[var(--color-text-primary)]"
              }`}
            >
              <span>{it.label}</span>
              {it.shortcut && <span className="mono-num text-[12px] text-[var(--color-text-muted)]">{it.shortcut}</span>}
            </Menu.Item>
          ))}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);
