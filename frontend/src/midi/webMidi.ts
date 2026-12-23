/** Native WebMIDI hardware hub for USB/Bluetooth digital pianos (Input + Output). */

export type MidiNoteCallback = (type: "on" | "off", pitch: number, velocity: number, receivedAtMs?: number) => void;
export type MidiPedalCallback = (cc: number, value: number) => void;
export type MidiDevicesCallback = (devices: string[]) => void;

class WebMidiHub {
  private access: MIDIAccess | null = null;
  private onNote: MidiNoteCallback | null = null;
  private onPedal: MidiPedalCallback | null = null;
  private onDevices: MidiDevicesCallback | null = null;
  private onOutputs: MidiDevicesCallback | null = null;
  private activeOutput: MIDIOutput | null = null;
  private supported = typeof navigator !== "undefined" && "requestMIDIAccess" in navigator;

  isSupported(): boolean {
    return this.supported;
  }

  async connect(
    onNote: MidiNoteCallback,
    onPedal: MidiPedalCallback,
    onDevices: MidiDevicesCallback,
    onOutputs?: MidiDevicesCallback
  ): Promise<string[]> {
    this.onNote = onNote;
    this.onPedal = onPedal;
    this.onDevices = onDevices;
    this.onOutputs = onOutputs ?? null;

    if (!this.supported) {
      onDevices([]);
      onOutputs?.([]);
      return [];
    }

    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.bindPorts();
      return this.bindPorts();
    } catch {
      onDevices([]);
      onOutputs?.([]);
      return [];
    }
  }

  listOutputs(): string[] {
    if (!this.access) return [];
    return Array.from(this.access.outputs.values()).map((o, idx) => o.name || `MIDI Output ${idx + 1}`);
  }

  selectOutput(portName: string | null): boolean {
    if (this.activeOutput) {
      this.sendAllNotesOff();
      this.activeOutput = null;
    }
    if (!this.access || !portName) return false;
    for (const out of this.access.outputs.values()) {
      if (out.name === portName) {
        this.activeOutput = out;
        return true;
      }
    }
    return false;
  }

  sendBytes(bytes: number[]): void {
    if (!this.activeOutput || bytes.length === 0) return;
    try {
      this.activeOutput.send(bytes);
    } catch {
      // Ignore transient disconnected MIDI output
    }
  }

  sendAllNotesOff(): void {
    if (!this.activeOutput) return;
    for (let ch = 0; ch < 16; ch++) {
      this.sendBytes([0xb0 | ch, 64, 0]);
      this.sendBytes([0xb0 | ch, 123, 0]);
    }
  }

  setLocalControl(enabled: boolean): void {
    const val = enabled ? 127 : 0;
    for (let ch = 0; ch < 16; ch++) {
      this.sendBytes([0xb0 | ch, 122, val]);
    }
  }

  private bindPorts(): string[] {
    if (!this.access) return [];
    const names: string[] = [];
    for (const input of this.access.inputs.values()) {
      names.push(input.name || "MIDI Piano");
      let lastCc88 = 0;
      input.onmidimessage = (ev: MIDIMessageEvent) => {
        const data = ev.data;
        if (!data || data.length < 3) return;
        const recvMs = performance.now();
        const status = data[0] & 0xf0;
        const d1 = data[1];
        const d2 = data[2];
        if (status === 0xb0 && d1 === 88) {
          lastCc88 = d2;
        } else if (status === 0x90 && d2 > 0) {
          const vel = lastCc88 >= 64 && d2 < 127 ? d2 + 1 : d2;
          lastCc88 = 0;
          this.onNote?.("on", d1, vel, recvMs);
        } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
          lastCc88 = 0;
          this.onNote?.("off", d1, 0, recvMs);
        } else if (status === 0xb0 && (d1 === 64 || d1 === 66 || d1 === 67)) {
          this.onPedal?.(d1, d2 / 127);
        }
      };
    }
    this.onDevices?.(names);
    this.onOutputs?.(this.listOutputs());
    return names;
  }
}

export const webMidiHub = new WebMidiHub();
