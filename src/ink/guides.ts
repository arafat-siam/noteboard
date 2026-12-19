import type { Point } from './geometry';

/**
 * Ruler and protractor: drawing aids laid over the screen, never saved. Positions are in screen
 * (client) pixels, so they stay put while the page scrolls under them. Ink drawn along the ruler's
 * edge, or along the protractor's arm or flat side, becomes perfectly straight; ink drawn along
 * the protractor's round edge follows the circle.
 */
export interface RulerGuide {
  kind: 'ruler';
  /** The angle dial, in the middle of the ruler (client px). The ruler itself has no ends. */
  cx: number;
  cy: number;
  /** Radians, 0 = horizontal, clockwise as on screen. */
  angle: number;
  /** Thickness (client px). */
  width: number;
}

export interface ProtractorGuide {
  kind: 'protractor';
  /** Centre of the flat side (client px): the corner of the angle. */
  cx: number;
  cy: number;
  angle: number;
  radius: number;
  /** The arm: degrees from the right end of the flat side, counter-clockwise (0-180). */
  arm: number;
}

export type Guide = RulerGuide | ProtractorGuide;

let current: Guide | null = null;
const listeners = new Set<() => void>();

export function getGuide(): Guide | null {
  return current;
}

export function setGuide(guide: Guide | null): void {
  current = guide;
  for (const l of listeners) l();
}

export function onGuideChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How close (client px) the Pencil must start to an edge for the stroke to follow it. */
export const GUIDE_REACH = 28;

/** Angles snap to every 15° when within this many degrees. */
const SNAP_DEG = 2.5;
export function snapAngle(angle: number): number {
  const step = Math.PI / 12;
  const snapped = Math.round(angle / step) * step;
  return Math.abs(angle - snapped) < (SNAP_DEG * Math.PI) / 180 ? snapped : angle;
}

/** Angle as people read it: 0-180 degrees, counter-clockwise (30 rises to the right). */
export function displayDegrees(angle: number): number {
  const deg = ((((-angle * 180) / Math.PI) % 180) + 180) % 180;
  const shown = Math.round(deg * 10) / 10;
  return shown === 180 ? 0 : shown;
}

export const angleOfDegrees = (deg: number) => (-deg * Math.PI) / 180;

/** The same line, turned so that writing on it is never upside down. */
export function uprightAngle(angle: number): number {
  const a = angle - Math.PI * Math.round(angle / Math.PI);
  return a <= -Math.PI / 2 ? a + Math.PI : a;
}

// ---- Centimetres or inches (a choice of this device) ----------------------------------------
export type LengthUnit = 'cm' | 'in';
const UNIT_KEY = 'noteboard.guides.unit';
let unit: LengthUnit | null = null;

export function lengthUnit(): LengthUnit {
  if (!unit) {
    try {
      unit = localStorage.getItem(UNIT_KEY) === 'in' ? 'in' : 'cm';
    } catch {
      unit = 'cm';
    }
  }
  return unit;
}

export function setLengthUnit(next: LengthUnit): void {
  unit = next;
  try {
    localStorage.setItem(UNIT_KEY, next);
  } catch {
    // Private mode: kept until the app closes.
  }
  for (const l of listeners) l();
}

/** A length in page units (96 to the inch), written in the chosen unit. */
export function formatLength(pageUnits: number, as: LengthUnit = lengthUnit()): string {
  return as === 'in' ? `${(pageUnits / 96).toFixed(2)} in` : `${((pageUnits * 2.54) / 96).toFixed(1)} cm`;
}

/** The ruler's two long edges as lines (client px): point on the line + unit direction + outward normal. */
export function rulerEdges(r: RulerGuide): { a: Point; dir: Point; normal: Point }[] {
  const dir = { x: Math.cos(r.angle), y: Math.sin(r.angle) };
  const n = { x: -dir.y, y: dir.x };
  const h = r.width / 2;
  return [
    { a: { x: r.cx + n.x * h, y: r.cy + n.y * h }, dir, normal: n },
    { a: { x: r.cx - n.x * h, y: r.cy - n.y * h }, dir, normal: { x: -n.x, y: -n.y } },
  ];
}

/** What a stroke follows. `ray` starts at the protractor's centre; `corner` is a ray not chosen yet. */
export type GuideEdge =
  | { kind: 'line'; a: Point; dir: Point; normal: Point }
  | { kind: 'arc'; c: Point; r: number }
  | { kind: 'ray'; c: Point; dir: Point }
  | { kind: 'corner'; c: Point; dirs: Point[] };

/** Starting this far inside the ruler or beside the protractor's arm still counts as its edge. */
const INSIDE_REACH = 18;

/** Directions from the protractor's centre: the arm, then the flat side to the right and left. */
function protractorRays(g: ProtractorGuide): Point[] {
  return [g.arm, 0, 180].map((deg) => {
    const a = g.angle + angleOfDegrees(deg);
    return { x: Math.cos(a), y: Math.sin(a) };
  });
}

/** The edge a stroke starting at `p` (client px) should follow, or null when none is near. */
export function edgeNear(guide: Guide, p: Point, reach = GUIDE_REACH): GuideEdge | null {
  if (guide.kind === 'ruler') {
    let best: GuideEdge | null = null;
    let bestD = reach;
    for (const e of rulerEdges(guide)) {
      const off = (p.x - e.a.x) * e.normal.x + (p.y - e.a.y) * e.normal.y; // > 0 = outside the ruler
      if (off < -INSIDE_REACH || Math.abs(off) >= bestD) continue;
      bestD = Math.abs(off);
      best = { kind: 'line', ...e };
    }
    return best;
  }
  const c = { x: guide.cx, y: guide.cy };
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const d = Math.hypot(dx, dy);
  if (d > guide.radius - 6) {
    // Below the flat side there is no round edge.
    const below = dx * -Math.sin(guide.angle) + dy * Math.cos(guide.angle);
    return d <= guide.radius + reach && below < INSIDE_REACH ? { kind: 'arc', c, r: guide.radius } : null;
  }
  const dirs = protractorRays(guide);
  if (d <= INSIDE_REACH) return { kind: 'corner', c, dirs };
  let best: GuideEdge | null = null;
  let bestD = INSIDE_REACH;
  dirs.forEach((dir, i) => {
    const along = dx * dir.x + dy * dir.y;
    const off = Math.abs(dx * dir.y - dy * dir.x);
    if (along < 0 || off >= bestD) return;
    bestD = off;
    // The flat side is one line through the centre; the arm begins there.
    best = i ? { kind: 'line', a: c, dir, normal: { x: 0, y: 0 } } : { kind: 'ray', c, dir };
  });
  return best;
}

/**
 * A stroke that starts at the protractor's centre takes the direction it sets off in. Until it
 * has gone far enough to tell, it stays a `corner`.
 */
export function chooseRay(edge: GuideEdge, p: Point): GuideEdge {
  if (edge.kind !== 'corner') return edge;
  const dx = p.x - edge.c.x;
  const dy = p.y - edge.c.y;
  if (Math.hypot(dx, dy) <= INSIDE_REACH) return edge;
  const dir = edge.dirs.reduce((a, b) => (dx * b.x + dy * b.y > dx * a.x + dy * a.y ? b : a));
  return { kind: 'ray', c: edge.c, dir };
}

/** The point on the edge (client px), pushed out by `inset` so the ink sits against it, not under it. */
export function projectOnEdge(edge: GuideEdge, p: Point, inset = 0): Point {
  if (edge.kind === 'corner') return edge.c;
  if (edge.kind === 'ray') {
    const t = Math.max(0, (p.x - edge.c.x) * edge.dir.x + (p.y - edge.c.y) * edge.dir.y);
    return { x: edge.c.x + edge.dir.x * t, y: edge.c.y + edge.dir.y * t };
  }
  if (edge.kind === 'line') {
    const t = (p.x - edge.a.x) * edge.dir.x + (p.y - edge.a.y) * edge.dir.y;
    return { x: edge.a.x + edge.dir.x * t + edge.normal.x * inset, y: edge.a.y + edge.dir.y * t + edge.normal.y * inset };
  }
  const dx = p.x - edge.c.x;
  const dy = p.y - edge.c.y;
  const len = Math.hypot(dx, dy) || 1;
  const r = edge.r + inset;
  return { x: edge.c.x + (dx / len) * r, y: edge.c.y + (dy / len) * r };
}

/** Angle (degrees, 0-180) of a point around the protractor, measured from its flat side. */
export function protractorDegrees(g: ProtractorGuide, p: Point): number {
  const a = Math.atan2(p.y - g.cy, p.x - g.cx) - g.angle;
  let deg = (-a * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  return Math.round(Math.min(deg, 360 - deg) * 10) / 10;
}

/** Where the arm points when it is pulled towards `p`: whole degrees, stopping at the flat side. */
export function armTowards(g: ProtractorGuide, p: Point): number {
  return Math.round(protractorDegrees(g, p));
}

/** Keeps the middle of a guide on the screen, so it can always be reached. */
export function keepOnScreen<G extends Guide>(g: G, width: number, height: number, margin = 64): G {
  const clamp = (v: number, size: number) => Math.max(Math.min(margin, size / 2), Math.min(size - Math.min(margin, size / 2), v));
  return { ...g, cx: clamp(g.cx, width), cy: clamp(g.cy, height) };
}
