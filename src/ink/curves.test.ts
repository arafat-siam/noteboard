import { describe, expect, it } from 'vitest';
import type { Stroke } from '../model/types';
import { arcThrough, fitArc } from './curves';
import { hasCorners } from './finished';
import type { Point } from './geometry';
import { strokeOutline } from './render';
import { reshape, shapeVertices, strokeAlong } from './shapeEdit';
import { polylinePoints, recognizeShape } from './shapes';
import { makeShapeStroke } from './shapeTool';

/** A hand: a slow wobble, plus the Pencil held still at the end. */
const hand = (f: (t: number) => Point, wobble = 1.2, n = 90): Point[] => {
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const p = f(i / n);
    return { x: p.x + Math.sin(i * 0.7) * wobble, y: p.y + Math.cos(i * 0.9) * wobble };
  });
  const end = pts[n]!;
  for (let i = 0; i < 20; i++) pts.push({ x: end.x + Math.sin(i * 2.1), y: end.y + Math.cos(i * 1.7) });
  return pts;
};
const round = (from: number, to: number, r = 90) => (t: number) => {
  const a = ((from + (to - from) * t) * Math.PI) / 180;
  return { x: 200 + r * Math.cos(a), y: 200 + r * Math.sin(a) };
};
const graph = (f: (t: number) => number, width = 220) => (t: number) => ({ x: 50 + width * t, y: 200 + f(t) });
const along = (corners: Point[]) => (t: number) => {
  const k = Math.min(corners.length - 2, Math.floor(t * (corners.length - 1)));
  const u = t * (corners.length - 1) - k;
  const [a, b] = [corners[k]!, corners[k + 1]!];
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
};
const stroke = (pts: Point[], more: Partial<Stroke> = {}): Stroke => ({
  id: 's', tool: 'pen', brush: 'fountain', color: '#000', size: 3, hasPressure: true, createdAt: 1, points: pts.flatMap((p) => [p.x, p.y, 0.5]), ...more,
});
const away = (p: Point, line: Point[]) => Math.min(...line.map((q) => Math.hypot(p.x - q.x, p.y - q.y)));

describe('recognizing curves', () => {
  it.each([[-115, -65], [180, 270], [180, 360], [0, 270], [300, 60]])('part of a circle from %i to %i degrees becomes an arc', (from, to) => {
    const shape = recognizeShape(hand(round(from, to)))!;
    expect(shape.kind).toBe('arc');
    expect(fitArc(shape.points)!.error).toBeLessThan(0.01);
    expect(fitArc(shape.points)!.r).toBeGreaterThan(70);
    expect(fitArc(shape.points)!.r).toBeLessThan(115);
  });

  it.each<[string, (t: number) => number]>([
    ['parabola', (t) => 160 * (2 * t - 1) ** 2],
    ['S curve', (t) => 50 * Math.sin(t * 2 * Math.PI)],
    ['two waves', (t) => 40 * Math.sin(t * 4 * Math.PI)],
    ['rising curve', (t) => -120 * Math.exp(4 * (t - 1))],
  ])('a %s becomes a smooth curve along what was drawn', (_, f) => {
    const drawn = hand(graph(f));
    const shape = recognizeShape(drawn)!;
    expect(['curve', 'arc']).toContain(shape.kind);
    for (const p of drawn) expect(away(p, shape.points)).toBeLessThan(7);
    // Clean: no corner anywhere.
    const p = shape.points;
    for (let i = 2; i < p.length; i++) {
      const d = Math.atan2(p[i]!.y - p[i - 1]!.y, p[i]!.x - p[i - 1]!.x) - Math.atan2(p[i - 1]!.y - p[i - 2]!.y, p[i - 1]!.x - p[i - 2]!.x);
      expect(Math.abs(Math.atan2(Math.sin(d), Math.cos(d)))).toBeLessThan(0.5);
    }
  });

  it('real corners stay corners', () => {
    const L = [{ x: 50, y: 50 }, { x: 50, y: 200 }, { x: 200, y: 200 }];
    const V = [{ x: 50, y: 50 }, { x: 120, y: 200 }, { x: 190, y: 50 }];
    const Z = [{ x: 50, y: 50 }, { x: 200, y: 50 }, { x: 60, y: 180 }, { x: 210, y: 180 }];
    const wide = [{ x: 50, y: 100 }, { x: 170, y: 60 }, { x: 290, y: 100 }];
    for (const c of [L, V, Z, wide]) expect(recognizeShape(hand(along(c)))?.kind).toBe('polyline');
  });

  it('joined-up writing is left alone', () => {
    expect(recognizeShape(hand((t) => ({ x: 50 + 200 * t + 25 * Math.sin(t * 10 * Math.PI), y: 200 + 30 * Math.cos(t * 10 * Math.PI) })))).toBeNull();
  });
});

describe('corners of finished shapes', () => {
  const box = [{ x: 20, y: 20 }, { x: 170, y: 20 }, { x: 170, y: 110 }, { x: 20, y: 110 }];
  it('all four corners of a rectangle are drawn the same, with every pen', () => {
    for (const brush of ['fountain', 'ballpoint', 'fineliner', 'brush', 'marker', 'pencil'] as const) {
      for (const s of [stroke(polylinePoints(box, true), { brush }), { ...makeShapeStroke('rectangle', box[0]!, box[2]!, { color: '#000', size: 3, dash: null, fill: null, fillOpacity: 1 }), brush }]) {
        const outline = strokeOutline(s, true).map(([x, y]) => ({ x: x!, y: y! }));
        // Right on the corner point, as far out as the line is wide.
        const reach = box.map((c) => Math.max(...outline.filter((p) => Math.hypot(p.x - c.x, p.y - c.y) < 8).map((p) => Math.abs(p.x - 95) / 75 + Math.abs(p.y - 65) / 45)));
        for (const r of reach) expect(Math.abs(r - reach[0]!)).toBeLessThan(0.01);
      }
    }
  });

  it('handwriting is still smoothed', () => {
    const wavy = Array.from({ length: 60 }, (_, i) => [i * 2, 20 + 10 * Math.sin(i / 3), 0.4 + 0.1 * Math.sin(i)]).flat();
    expect(hasCorners(wavy, true)).toBe(false);
    // A mouse: whole pixels, even pressure.
    const mouse = Array.from({ length: 60 }, (_, i) => [Math.round(i * 1.7), Math.round(20 + 12 * Math.sin(i / 4)), 0.5]).flat();
    expect(hasCorners(mouse, false)).toBe(false);
  });
});

describe('bending curves by their points', () => {
  it('an arc has three points and goes through them', () => {
    const arc = recognizeShape(hand(round(180, 360)))!;
    const shape = shapeVertices(stroke(arc.points))!;
    expect(shape.vertices).toHaveLength(3);
    const to = { x: 200, y: 60 };
    const bent = reshape(shape, 1, to);
    expect(away(to, bent.line)).toBeLessThan(1.5);
    expect(away(shape.vertices[0]!, bent.line)).toBeLessThan(0.1);
    expect(away(shape.vertices[2]!, bent.line)).toBeLessThan(0.1);
    // Still an arc, to be bent again.
    expect(shapeVertices(strokeAlong(stroke(arc.points), bent.line, 'x'))?.curve?.arc).toBe(true);
    expect(arcThrough({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 })).toBeNull();
  });

  it('a curve bends near the point that is dragged and can be bent again', () => {
    const wave = recognizeShape(hand(graph((t) => 50 * Math.sin(t * 2 * Math.PI))))!;
    const shape = shapeVertices(stroke(wave.points))!;
    expect(shape.vertices.length).toBeGreaterThanOrEqual(3);
    const to = { x: shape.vertices[1]!.x, y: shape.vertices[1]!.y + 30 };
    const bent = reshape(shape, 1, to);
    expect(away(to, bent.line)).toBeLessThan(1.5);
    expect(away(shape.vertices[0]!, bent.line)).toBeLessThan(0.1);
    expect(shapeVertices(strokeAlong(stroke(wave.points), bent.line, 'x'))?.curve).toBeTruthy();
  });

  it('handwriting has no points', () => {
    const word = Array.from({ length: 60 }, (_, i) => [i * 2, 20 + 10 * Math.sin(i / 3), 0.4 + 0.1 * Math.sin(i)]).flat();
    expect(shapeVertices({ ...stroke([]), points: word })).toBeNull();
  });
});
