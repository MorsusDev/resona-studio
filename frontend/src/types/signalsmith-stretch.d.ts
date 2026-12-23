declare module "signalsmith-stretch" {
  interface SignalsmithStretchNode extends AudioNode {
    addBuffers: (channelBuffers: Float32Array[]) => Promise<number>;
    schedule: (opts: {
      active?: boolean;
      input?: number;
      rate?: number;
      semitones?: number;
      loopStart?: number;
      loopEnd?: number;
      outputTime?: number;
    }) => Promise<void>;
    start: (
      when?: number,
      offset?: number,
      duration?: number,
      rate?: number,
      semitones?: number
    ) => Promise<void>;
    stop: (when?: number) => Promise<void>;
  }

  export default function SignalsmithStretch(
    audioContext: BaseAudioContext,
    options?: { channels?: number }
  ): Promise<SignalsmithStretchNode>;
}
