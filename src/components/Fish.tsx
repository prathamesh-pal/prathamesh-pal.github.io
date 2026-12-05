import { useEffect, useRef } from "react";
import { createFishLayer } from "../lib/fishEngine";

/** Koi swimming in the water, and now and then leaping out of it. The engine owns the canvas, so React never re-renders it. */
export default function Fish() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => (ref.current ? createFishLayer(ref.current) : undefined), []);
  return <canvas ref={ref} className="fish" aria-hidden="true" />;
}
