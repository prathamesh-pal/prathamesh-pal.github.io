/**
 * A one-way channel from anything that disturbs the pond to the ripple simulation in Water.tsx.
 * Positions are viewport px; `r` is the disturbance radius in simulation cells (same units Water's own
 * pointer and ambient ripples use). With no Water mounted (reduced motion), emitting does nothing.
 */
export type RippleSink = (x: number, y: number, amp: number, r: number) => void;

let sink: RippleSink | null = null;

export const onRipple = (fn: RippleSink) => {
  sink = fn;
  return () => { if (sink === fn) sink = null; };
};

export const emitRipple: RippleSink = (x, y, amp, r) => { if (sink) sink(x, y, amp, r); };
