/** Places in the floating shell that other components render into (the score's tools, live readouts). */

import { createContext, useContext } from "react";

export interface ShellSlots {
  scoreTools: HTMLElement | null;
  readout: HTMLElement | null;
}

export const ShellSlotsContext = createContext<ShellSlots>({ scoreTools: null, readout: null });

export const useShellSlots = (): ShellSlots => useContext(ShellSlotsContext);
