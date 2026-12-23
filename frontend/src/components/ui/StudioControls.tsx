/**
 * Calm, tactile pro-audio desktop primitives (warm matte graphite, zero AI-slop):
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
      className="absolute inset-0 rounded-full bg-[#eceae4]/26 blur-[6px] scale-95"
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
}

export function StudioSelect<T extends string = string>({
  value,
  options,
  onChange,
  disabled,
  className = "",
  mono = false,
  variant = "dark",
}: StudioSelectProps<T>) {
  const activeLabel = options.find((o) => o.value === value)?.label ?? value;
  const triggerCls =
    variant === "paper"
      ? "bg-[#ECE8DF]/90 hover:bg-[#E4DFD4] border border-black/12 text-[#232220]"
      : "bg-[var(--color-bg-canvas)] hover:bg-[var(--color-bg-elevated)] border border-[var(--color-border-hairline)] hover:border-[var(--color-border-strong)] text-[var(--color-text-primary)]";

  return (
    <Select.Root
      value={value}
      disabled={disabled}
      onValueChange={(v) => {
        if (v !== null) onChange(v as T);
      }}
    >
      <Select.Trigger
        className={`inline-flex items-center justify-between gap-1.5 h-[32px] px-2.5 rounded-md text-[13.5px] outline-none disabled:opacity-40 cursor-pointer transition-colors ${triggerCls} ${
          mono ? "mono-num" : ""
        } ${className}`}
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown className="w-3.5 h-3.5 opacity-55 shrink-0" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <Select.Popup className="surface-popover rounded-md py-1 min-w-[148px] max-h-[280px] overflow-y-auto outline-none">
            {options.map((opt) => (
              <Select.Item
                key={opt.value}
                value={opt.value}
                className={`flex items-center justify-between gap-2 px-3 py-1.5 text-[13.5px] text-[var(--color-text-secondary)] data-[highlighted]:bg-[var(--color-bg-hover)] data-[highlighted]:text-[var(--color-text-primary)] cursor-pointer outline-none ${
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
}) => {
  const shiftRef = useRef(false);
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={shiftRef.current ? step / 4 : step}
      disabled={disabled}
      value={value}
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
}

export const StudioSwitch: React.FC<StudioSwitchProps> = ({
  checked,
  onChange,
  disabled,
  label,
  description,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-3 py-0.5 text-left disabled:opacity-40 cursor-pointer group"
  >
    <span className="min-w-0">
      <span className="block text-[14px] text-[var(--color-text-primary)] group-hover:text-white transition-colors">
        {label}
      </span>
      {description && (
        <span className="block text-[12.5px] text-[var(--color-text-muted)] leading-snug">{description}</span>
      )}
    </span>
    <span
      className={`relative inline-flex items-center w-[38px] h-[22px] rounded-full border transition-colors shrink-0 ${
        checked
          ? "bg-[#eceae4] border-[#eceae4]"
          : "bg-[var(--color-bg-canvas)] border-[var(--color-border-strong)]"
      }`}
    >
      <span
        className={`w-[15px] h-[15px] rounded-full transition-transform duration-100 ${
          checked ? "translate-x-[19px] bg-[#161619]" : "translate-x-[2px] bg-[#9d9a93]"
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
    <Menu.Trigger disabled={disabled} className="outline-none">
      {trigger}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner sideOffset={6} align="end" className="z-50">
        <Menu.Popup className="surface-popover rounded-md py-1 min-w-[236px] outline-none">
          {items.map((it) => (
            <Menu.Item
              key={it.label}
              onClick={it.onClick}
              className={`flex items-center justify-between gap-4 px-3.5 py-2 text-[13.5px] outline-none cursor-pointer data-[highlighted]:bg-[var(--color-bg-hover)] ${
                it.danger ? "text-[var(--color-midi-miss)]" : "text-[var(--color-text-primary)]"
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
