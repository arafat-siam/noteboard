import { describe, expect, it } from 'vitest';
import { strokeOutline } from './render';

type Pt = [number, number];
const away = (p: Pt, outline: number[][]) => Math.min(...outline.map((q) => Math.hypot(q[0]! - p[0], q[1]! - p[1])));
/** A hook like the end of an "e", as small on the page as when written at 259%. */
const hook = Array.from({ length: 60 }, (_, i): Pt => [10 + 4 * Math.cos(i / 19), 10 + 4 * Math.sin(i / 19)]);
const pen = (points: Pt[]) => ({ tool: 'pen' as const, brush: 'ballpoint' as const, size: 2.5, hasPressure: true, points: points.flatMap(([x, y]) => [x, y, 0.5]) });

describe('strokeOutline', () => {
  it('follows small curves from the first to the last moment, also while still writing', () => {
    for (const complete of [true, false]) {
      const outline = strokeOutline(pen(hook), complete);
      // The outer edge runs half a pen width (1.25) from the line, all the way along …
      for (const [x, y] of hook) expect(away([10 + ((x - 10) * 5.25) / 4, 10 + ((y - 10) * 5.25) / 4], outline)).toBeLessThan(0.2);
      // … and nothing strays from it.
      for (const [x, y] of outline) expect(away([x!, y!], hook)).toBeLessThan(1.4);
    }
  });

  it('rounds sharp corners instead of cutting them off', () => {
    const line: Pt[] = [];
    for (let i = 0; i <= 40; i++) line.push([i * 0.5, 0]);
    for (let i = 1; i <= 40; i++) line.push([20 - i * 0.4, i * 0.3]);
    const outline = strokeOutline({ ...pen(line), size: 8 }, true);
    // No flat sides: around the corner, every edge of the outline is short.
    for (let i = 1; i < outline.length; i++) {
      const [a, b] = [outline[i - 1]!, outline[i]!];
      if (a[0]! > 20 && b[0]! > 20) expect(Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)).toBeLessThan(1.4);
    }
  });

  it('reaches the Pencil tip while writing', () => {
    const outline = strokeOutline(pen([[0, 0], [2, 0], [4, 0], [6, 0], [8, 0], [10, 0]]), false);
    expect(Math.max(...outline.map((p) => p[0]!))).toBeGreaterThan(10.9);
  });

  it('keeps dots round', () => {
    const xs = strokeOutline(pen([[5, 5], [5.1, 5.1]]), true).map((p) => Math.hypot(p[0]! - 5, p[1]! - 5));
    expect(Math.max(...xs)).toBeLessThan(2);
    expect(Math.max(...xs)).toBeGreaterThan(0.8);
  });
});
