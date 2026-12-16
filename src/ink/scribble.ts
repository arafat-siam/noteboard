import type { Stroke } from '../model/types';
import { pointInPolygon, strokePoints, type Point } from './geometry';

/**
 * Scribble to erase: a quick zigzag over handwriting with any pen removes what is under it.
 *
 * Erasing by mistake is worse than having to undo a scribble, so all of this must hold:
 *  - the line goes back and forth several times (in any direction),
 *  - ink lies mostly under it (shading the inside of a drawn shape does not count),
 *  - and it really crosses that ink (circling a word several times does not).
 * Then everything that lies mostly under it goes, also what its lines happen to miss.
 * Otherwise the line is ordinary ink. Undo brings everything back.
 */
export type ScribbleSensitivity = 'low' | 'normal' | 'high';
export interface ScribbleOptions {
  sensitivity?: ScribbleSensitivity;
  /** Also erase highlighter. */
  highlighter?: boolean;
}
/** Lines back and forth that make a scribble, and how much of a stroke must lie under it. */
const RULES: Record<ScribbleSensitivity, { legs: number; covered: number }> = {
  low: { legs: 6, covered: 0.75 },
  normal: { legs: 4, covered: 0.6 },
  high: { legs: 3, covered: 0.45 },
};
/** Smallest height of the zigzag, in screen pixels. */
const MIN_SWING_PX = 8;
/** Half of the covered ink must be this close to a line (share of the scribble's shorter side). */
const CLOSE = 0.15;

/** How many times the line goes back and forth along its best direction (0 = too small). */
export function countLegs(pts: Point[], minSwing: number): number {
  let best = 0;
  for (let angle = 0; angle < 180; angle += 15) {
    const ux = Math.cos((angle * Math.PI) / 180);
    const uy = Math.sin((angle * Math.PI) / 180);
    const at = pts.map((p) => p.x * ux + p.y * uy);
    let min = Infinity;
    let max = -Infinity;
    for (const v of at) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    // A change of direction counts once the line has come back a good part of the way.
    const swing = Math.max(minSwing, (max - min) * 0.35);
    if (max - min < minSwing) continue;
    let legs = 1;
    let dir = 0;
    let extreme = at[0]!;
    for (const v of at) {
      if (dir === 0) {
        if (Math.abs(v - extreme) >= swing) {
          dir = Math.sign(v - extreme);
          extreme = v;
        }
      } else if ((v - extreme) * dir > 0) extreme = v;
      else if ((extreme - v) * dir >= swing) {
        legs++;
        dir = -dir;
        extreme = v;
      }
    }
    best = Math.max(best, legs);
  }
  return best;
}

function hull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const q of list) {
      while (out.length > 1 && cross(out[out.length - 2]!, out[out.length - 1]!, q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half(p.reverse())];
}

const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const crosses = (a: Point, b: Point, c: Point, d: Point) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

/** Drops points closer than `step` together, to keep the crossing test quick. */
function thin(pts: Point[], step: number): Point[] {
  const out = [pts[0]!];
  for (const p of pts) if (Math.hypot(p.x - out[out.length - 1]!.x, p.y - out[out.length - 1]!.y) >= step) out.push(p);
  const last = pts[pts.length - 1]!;
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/** Is the line written along this ink (going over a letter again to make it darker)? */
function retraces(pts: Point[], ink: Point[], near: number): boolean {
  let close = 0;
  for (const p of pts) if (ink.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= near)) close++;
  return close >= pts.length * 0.75;
}

/** The ink this line erases, or null if it is not a scribble over ink. `scale` = screen px per unit. */
export function scribbledOver(line: number[], strokes: Stroke[], scale: number, options: ScribbleOptions = {}): string[] | null {
  if (line.length < 30) return null;
  const rule = RULES[options.sensitivity ?? 'normal'];
  const step = 2 / scale;
  const pts = thin(strokePoints({ points: line } as Stroke), step);
  const legs = countLegs(pts, MIN_SWING_PX / scale);
  if (legs < rule.legs) return null;
  const area = hull(pts);
  if (area.length < 3) return null;
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of area) {
    box.x0 = Math.min(box.x0, p.x);
    box.y0 = Math.min(box.y0, p.y);
    box.x1 = Math.max(box.x1, p.x);
    box.y1 = Math.max(box.y1, p.y);
  }

  const covered: string[] = [];
  /** A long zigzag is clear enough with one crossing: over an "l" its lines run alongside. */
  const needed = legs >= 5 ? 1 : 2;
  let crossings = 0;
  let total = 0;
  let close = 0;
  const near = Math.min(box.x1 - box.x0, box.y1 - box.y0) * CLOSE;
  // A big scribble needs less detail for this.
  const rough = thin(pts, Math.max(step, near / 4));
  for (const s of strokes) {
    // Never tape, pictures, text boxes or locked items.
    if (s.locked || !(s.tool === 'pen' || (s.tool === 'highlighter' && options.highlighter))) continue;
    const ink = strokePoints(s);
    if (!ink.some((p) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1)) continue;
    // Thinned first, so that slow parts of a stroke do not count for more than quick ones.
    const t = thin(ink, step);
    // Right beside the outer lines counts as well: the zigzag often ends slanting past a letter.
    const under = t.filter((p) => pointInPolygon(p, area) || rough.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= near / 2));
    if (under.length < t.length * rule.covered) continue;
    // Letters like "w" and "m" go back and forth too.
    if (legs < 7 && retraces(pts, t, 3 / scale)) return null;
    for (let i = 1; i < t.length && crossings < needed; i++)
      for (let j = 1; j < pts.length && crossings < needed; j++) if (crosses(t[i - 1]!, t[i]!, pts[j - 1]!, pts[j]!)) crossings++;
    covered.push(s.id);
    total += t.length;
    for (const p of t) if (rough.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= near)) close++;
  }
  // Judged together: an upright stroke often lies between two lines of the zigzag, untouched.
  // Loops around a word cross little of it and leave its middle far from the line.
  if (crossings < needed || close < total * 0.5) return null;
  return covered;
}
