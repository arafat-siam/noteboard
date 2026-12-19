import { distance, type Point } from './geometry';

/**
 * Curves drawn by hand, cleaned up: part of a circle becomes a true arc, any other smooth bend a
 * spline through as few control points as follow the line. Also how a finished curve is bent
 * again by its handles (shapeEdit.ts).
 */

const TAU = Math.PI * 2;

/** Evenly spaced points along a path (both ends kept exactly). */
export function evenly(points: Point[], step = 2.5): Point[] {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distance(points[i - 1]!, points[i]!);
  const n = Math.max(2, Math.round(length / step));
  const out: Point[] = [{ ...points[0]! }];
  let walked = 0;
  let i = 1;
  for (let k = 1; k < n; k++) {
    const want = (length * k) / n;
    while (i < points.length - 1 && walked + distance(points[i - 1]!, points[i]!) < want) walked += distance(points[i - 1]!, points[i++]!);
    const a = points[i - 1]!;
    const b = points[i]!;
    const t = Math.min(1, (want - walked) / (distance(a, b) || 1));
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  out.push({ ...points[points.length - 1]! });
  return out;
}

/** Solves a small linear system for x and y at once (Gaussian elimination with pivoting). */
function solve(m: number[][], bx: number[], by: number[]): Point[] | null {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-9) return null;
    for (const a of [m, bx, by] as unknown[][]) [a[c], a[p]] = [a[p], a[c]];
    for (let r = c + 1; r < n; r++) {
      const k = m[r]![c]! / m[c]![c]!;
      for (let j = c; j < n; j++) m[r]![j]! -= k * m[c]![j]!;
      bx[r]! -= k * bx[c]!;
      by[r]! -= k * by[c]!;
    }
  }
  const out: Point[] = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let x = bx[r]!;
    let y = by[r]!;
    for (let j = r + 1; j < n; j++) {
      x -= m[r]![j]! * out[j]!.x;
      y -= m[r]![j]! * out[j]!.y;
    }
    out[r] = { x: x / m[r]![r]!, y: y / m[r]![r]! };
  }
  return out;
}

export interface Arc {
  cx: number;
  cy: number;
  r: number;
  /** Angle of the first point, and how far it goes round (negative = the other way). */
  start: number;
  sweep: number;
}

/** The circle the points lie on (least squares), and which part of it they cover. */
export function fitArc(points: Point[]): (Arc & { error: number }) | null {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let [uu, vv, uv, uz, vz] = [0, 0, 0, 0, 0];
  for (const p of points) {
    const u = p.x - mx;
    const v = p.y - my;
    const z = u * u + v * v;
    uu += u * u;
    vv += v * v;
    uv += u * v;
    uz += u * z;
    vz += v * z;
  }
  const c = solve([[uu, uv], [uv, vv]], [uz / 2, vz / 2], [0, 0]);
  if (!c) return null;
  const cx = mx + c[0]!.x;
  const cy = my + c[1]!.x;
  const r = Math.sqrt(c[0]!.x ** 2 + c[1]!.x ** 2 + (uu + vv) / n);
  let error = 0;
  let sweep = 0;
  const at = (p: Point) => Math.atan2(p.y - cy, p.x - cx);
  for (let i = 0; i < n; i++) {
    error = Math.max(error, Math.abs(Math.hypot(points[i]!.x - cx, points[i]!.y - cy) - r));
    if (!i) continue;
    let d = at(points[i]!) - at(points[i - 1]!);
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    sweep += d;
  }
  return { cx, cy, r, start: at(points[0]!), sweep, error };
}

export function arcPoints(a: Arc): Point[] {
  const n = Math.max(12, Math.ceil((Math.abs(a.sweep) * a.r) / 2.5));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a.start + (a.sweep * i) / n;
    return { x: a.cx + a.r * Math.cos(t), y: a.cy + a.r * Math.sin(t) };
  });
}

/** The arc from `a` through `m` to `b` (null when they are in line). */
export function arcThrough(a: Point, m: Point, b: Point): Arc | null {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  // Nearly in line: the circle would be endlessly large.
  if (Math.abs(d) < 0.004 * distance(a, b) ** 2 + 1e-6) return null;
  const sq = (p: Point) => p.x * p.x + p.y * p.y;
  const cx = (sq(a) * (m.y - b.y) + sq(m) * (b.y - a.y) + sq(b) * (a.y - m.y)) / d;
  const cy = (sq(a) * (b.x - m.x) + sq(m) * (a.x - b.x) + sq(b) * (m.x - a.x)) / d;
  const at = (p: Point) => Math.atan2(p.y - cy, p.x - cx);
  const start = at(a);
  const toM = (((at(m) - start) % TAU) + TAU) % TAU;
  const toB = (((at(b) - start) % TAU) + TAU) % TAU;
  return { cx, cy, r: Math.hypot(a.x - cx, a.y - cy), start, sweep: toM <= toB ? toB : toB - TAU };
}

/** Weights of the `n` control points at t (0–1) for a cubic B-spline that starts and ends on its ends. */
function weights(t: number, n: number): number[] {
  const spans = n - 3;
  const knot = (i: number) => Math.min(spans, Math.max(0, i - 3));
  const x = Math.min(t * spans, spans - 1e-9);
  let w = Array.from({ length: n + 3 }, (_, i) => (knot(i) <= x && x < knot(i + 1) ? 1 : 0)) as number[];
  for (let d = 1; d <= 3; d++)
    w = Array.from({ length: n + 3 - d }, (_, i) => {
      const a = knot(i + d) - knot(i);
      const b = knot(i + d + 1) - knot(i + 1);
      return (a ? ((x - knot(i)) / a) * w[i]! : 0) + (b ? ((knot(i + d + 1) - x) / b) * w[i + 1]! : 0);
    });
  return w;
}

/** The smoothest spline that stays within `tolerance` of the points (null: none does). */
export function fitCurve(points: Point[], tolerance: number): Point[] | null {
  const pts = evenly(points, Math.max(2, points.length / 60));
  const last = pts.length - 1;
  const a = pts[0]!;
  const b = pts[last]!;
  for (let n = 4; n <= Math.min(14, last); n++) {
    const inner = n - 2;
    const m = Array.from({ length: inner }, () => new Array<number>(inner).fill(0));
    const bx = new Array<number>(inner).fill(0);
    const by = new Array<number>(inner).fill(0);
    const rows = pts.map((_, i) => weights(i / last, n));
    rows.forEach((w, i) => {
      const x = pts[i]!.x - w[0]! * a.x - w[n - 1]! * b.x;
      const y = pts[i]!.y - w[0]! * a.y - w[n - 1]! * b.y;
      for (let r = 0; r < inner; r++) {
        bx[r]! += w[r + 1]! * x;
        by[r]! += w[r + 1]! * y;
        for (let c = 0; c < inner; c++) m[r]![c]! += w[r + 1]! * w[c + 1]!;
      }
    });
    const solved = solve(m, bx, by);
    if (!solved) continue;
    const control = [a, ...solved, b];
    const at = (w: number[]) => w.reduce((p, k, i) => ({ x: p.x + k * control[i]!.x, y: p.y + k * control[i]!.y }), { x: 0, y: 0 });
    if (rows.some((w, i) => distance(at(w), pts[i]!) > tolerance)) continue;
    return evenly(Array.from({ length: 201 }, (_, i) => at(weights(i / 200, n))));
  }
  return null;
}
