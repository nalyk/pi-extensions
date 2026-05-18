export interface AnimationFrame {
  spinnerIdx: number;
  paletteIdx: number;
  tickCount: number;
}

export interface AnimationOptions {
  intervalMs: number;
  onFrame(frame: AnimationFrame): void;
}

export function startAnimationLoop(opts: AnimationOptions): () => void {
  let tick = 0;
  const id = setInterval(() => {
    tick++;
    opts.onFrame({
      spinnerIdx: tick % 8,
      paletteIdx: tick % 12,
      tickCount: tick,
    });
  }, opts.intervalMs);
  return () => clearInterval(id);
}
