import type { Stroke } from '../model/types';
import { pointInPolygon, strokePoints, type Point } from './geometry';

/**
 * Scribble to erase: a quick zigzag over handwriting with any pen removes what is under it.
 *
 * Erasing by mistake is worse than having to undo a scribble, so all of this must hold:
 *  - the line goes back and forth at least MIN_LEGS times (in any direction),
 *  - a piece of ink lies mostly under it (shading the inside of a drawn shape does not count),
 *  - and the scribble really crosses that ink (circling a word several times does not).
 * Otherwise the line is ordinary ink. Undo brings everything back.
 */
const MIN_LEGS = 5;
/** Smallest height of the zigzag, in screen pixels. */
const MIN_SWING_PX = 8;
const COVERED = 0.6;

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

/** The ink this line erases, or null if it is not a scribble over ink. `scale` = screen px per unit. */
export function scribbledOver(line: number[], strokes: Stroke[], scale: number): string[] | null {
  if (line.length < 30) return null;
  const step = 2 / scale;
  const pts = thin(strokePoints({ points: line } as Stroke), step);
  if (countLegs(pts, MIN_SWING_PX / scale) < MIN_LEGS) return null;
  const area = hull(pts);
  if (area.length < 3) return null;
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of area) {
    box.x0 = Math.min(box.x0, p.x);
    box.y0 = Math.min(box.y0, p.y);
    box.x1 = Math.max(box.x1, p.x);
    box.y1 = Math.max(box.y1, p.y);
  }
  const size = Math.hypot(box.x1 - box.x0, box.y1 - box.y0);

  const erased: string[] = [];
  /** Dots and accents: fully under the scribble, but perhaps between its lines. */
  const small: string[] = [];
  for (const s of strokes) {
    // Only handwriting: not highlighter, tape, pictures, text boxes or locked items.
    if (s.tool !== 'pen' || s.locked) continue;
    const ink = strokePoints(s);
    if (!ink.some((p) => p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1)) continue;
    const inside = ink.filter((p) => pointInPolygon(p, area)).length / ink.length;
    if (inside < COVERED) continue;
    const t = thin(ink, step);
    let hits = 0;
    for (let i = 1; i < t.length && hits < 2; i++)
      for (let j = 1; j < pts.length && hits < 2; j++) if (crosses(t[i - 1]!, t[i]!, pts[j - 1]!, pts[j]!)) hits++;
    if (hits >= 2) erased.push(s.id);
    else if (inside === 1) {
      const xs = ink.map((p) => p.x);
      const ys = ink.map((p) => p.y);
      if (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < size * 0.3) small.push(s.id);
    }
  }
  return erased.length ? [...erased, ...small] : null;
}
