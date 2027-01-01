/**
 * Liquid Glass primitives. Glass is only for controls that float above the music:
 * the score, falling notes and piano keys stay solid.
 * - Glass: a floating pane with a refracting rim
 * - GlassIconButton: round icon button that sits on a pane (no glass on glass)
 * - Segmented: switcher whose thumb slides between options
 */

import React, { useLayoutEffect, useRef, useState } from "react";
import { useLens } from "./liquidGlass";

type GlassVariant = "regular" | "clear" | "dock";

interface GlassProps extends React.HTMLAttributes<HTMLDivElement> {
  /** regular = text-heavy panes, clear = small readouts over moving notes, dock = over the piano keys */
  variant?: GlassVariant;
  radius?: number;
  bezel?: number;
  strength?: number;
  lens?: boolean;
}

export const Glass: React.FC<GlassProps> = ({
  variant = "regular",
  radius = 22,
  bezel = 18,
  strength = 22,
  lens = true,
  className = "",
  style,
  children,
  ...rest
}) => {
  const lensRef = useRef<HTMLSpanElement>(null);
  useLens(lensRef, { enabled: lens, radius, bezel, strength });
  return (
    <div className={`glass glass-${variant} ${className}`} style={{ borderRadius: radius, ...style }} {...rest}>
      <span ref={lensRef} aria-hidden="true" className="glass-lens" />
      {children}
    </div>
  );
};

interface GlassIconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
  /** Colour used while active */
  tone?: "ivory" | "amber" | "green" | "blue";
}

const ACTIVE_TONES: Record<NonNullable<GlassIconButtonProps["tone"]>, string> = {
  ivory: "bg-[var(--fill-strong)] text-[var(--color-text-primary)]",
  amber: "bg-[var(--color-lh)]/24 text-[var(--color-lh-bright)]",
  green: "bg-[var(--color-midi-hit)]/24 text-[var(--tone-good)]",
  blue: "bg-[var(--color-rh)]/24 text-[var(--color-rh-bright)]",
};

export const GlassIconButton: React.FC<GlassIconButtonProps> = ({
  label,
  active = false,
  tone = "ivory",
  className = "",
  title,
  children,
  ...rest
}) => (
  <button
    type="button"
    aria-label={label}
    title={title ?? label}
    className={`key inline-flex items-center justify-center w-8 h-8 rounded-full shrink-0 cursor-pointer disabled:opacity-35 disabled:cursor-default ${
      active
        ? `key-on ${ACTIVE_TONES[tone]}`
        : "bg-[var(--fill-hover)] text-[var(--color-text-secondary)] enabled:hover:text-[var(--color-text-primary)]"
    } ${className}`}
    {...rest}
  >
    {children}
  </button>
);

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: React.ReactNode;
  title?: string;
}

interface SegmentedProps<T extends string | number> {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  /** Stretch the options to fill the row */
  fill?: boolean;
  disabled?: boolean;
  className?: string;
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  size = "sm",
  fill = false,
  disabled,
  className = "",
}: SegmentedProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const el = root.querySelector<HTMLElement>('[aria-checked="true"]');
      setThumb((prev) => {
        if (!el) return null;
        const next = { x: el.offsetLeft, w: el.offsetWidth };
        return prev && prev.x === next.x && prev.w === next.w ? prev : next;
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [value, options.length]);

  return (
    <div
      ref={rootRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={`segmented ${size === "md" ? "h-9" : "h-[30px]"} ${fill ? "flex w-full" : "inline-flex"} ${className}`}
    >
      {thumb && (
        <span aria-hidden="true" className="segmented-thumb" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />
      )}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          disabled={disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={`relative z-[1] h-full rounded-full font-medium whitespace-nowrap cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-default ${
            size === "md" ? "px-4 text-[13.5px]" : "px-2.5 text-[12.5px]"
          } ${fill ? "flex-1 min-w-0" : ""} ${
            o.value === value
              ? "text-[var(--color-text-primary)]"
              : "text-[var(--color-text-secondary)] enabled:hover:text-[var(--color-text-primary)]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
