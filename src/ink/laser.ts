/**
 * The laser pointer's trail: one smooth ribbon that gets thinner towards its old end. It is filled
 * in one go, never piece by piece: see-through pieces that overlap show as a row of dots.
 */

export interface LaserPoint {
  x: number;
  y: number;
  /** When it was drawn (ms, same clock as `now`). */
  t: number;
}

export interface LaserSample {
  x: number;
  y: number;
  /** 1 = just drawn, 0 = faded away. */
  w: number;
}

/** Points along a smooth curve through the trail, at most `step` apart, with the width left there. */
export function laserSamples(trail: LaserPoint[], now: number, life: number, step: number): LaserSample[] {
  const width = (t: number) => Math.pow(Math.max(0, Math.min(1, 1 - (now - t) / life)), 0.75);
  const out: LaserSample[] = [];
  const add = (p: LaserPoint) => out.push({ x: p.x, y: p.y, w: width(p.t) });
  const first = trail[0];
  if (!first) return out;
  add(first);
  const last = trail[trail.length - 1]!;
  const mix = (a: LaserPoint, b: LaserPoint, k: number): LaserPoint => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, t: a.t + (b.t - a.t) * k });
  let from = first;
  for (let i = 1; i < trail.length; i++) {
    const bend = trail[i]!;
    // Curves run from the middle of one piece to the middle of the next, bent by the point between.
    const to = bend === last ? last : mix(bend, trail[i + 1]!, 0.5);
    const length = Math.hypot(bend.x - from.x, bend.y - from.y) + Math.hypot(to.x - bend.x, to.y - bend.y);
    if (length < 1e-6) continue;
    const n = Math.min(40, Math.max(1, Math.ceil(length / step)));
    for (let k = 1; k <= n; k++) add(mix(mix(from, bend, k / n), mix(bend, to, k / n), k / n));
    from = to;
  }
  return out;
}

/** Adds the ribbon to the current path, with a round dot at its tip. All parts turn the same way, so overlaps stay filled. */
export function traceLaser(ctx: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'arc' | 'closePath'>, samples: LaserSample[], half: number, dot: number): void {
  const circle = (s: LaserSample, r: number) => {
    if (r <= 0) return;
    ctx.moveTo(s.x + r, s.y);
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2, true);
    ctx.closePath();
  };
  samples.forEach((b, i) => {
    circle(b, b.w * half);
    const a = samples[i - 1];
    if (!a) return;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d < 1e-6) return;
    const nx = (-(b.y - a.y) / d) * half;
    const ny = ((b.x - a.x) / d) * half;
    ctx.moveTo(a.x + nx * a.w, a.y + ny * a.w);
    ctx.lineTo(b.x + nx * b.w, b.y + ny * b.w);
    ctx.lineTo(b.x - nx * b.w, b.y - ny * b.w);
    ctx.lineTo(a.x - nx * a.w, a.y - ny * a.w);
    ctx.closePath();
  });
  const tip = samples[samples.length - 1];
  if (tip) circle(tip, dot * tip.w);
}
