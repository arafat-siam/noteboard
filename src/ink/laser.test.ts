import { describe, expect, it } from 'vitest';
import { laserSamples, traceLaser } from './laser';

describe('laser trail', () => {
  const trail = Array.from({ length: 9 }, (_, i) => ({ x: i * 20, y: i % 2 ? 6 : 0, t: i * 100 }));

  it('is one smooth line without gaps, from the old end to the tip', () => {
    const s = laserSamples(trail, 800, 900, 2);
    for (let i = 1; i < s.length; i++) expect(Math.hypot(s[i]!.x - s[i - 1]!.x, s[i]!.y - s[i - 1]!.y)).toBeLessThan(4);
    expect(s[0]).toMatchObject({ x: 0, y: 0 });
    expect(s[s.length - 1]).toMatchObject({ x: 160, y: 0, w: 1 });
  });

  it('gets steadily thinner towards the old end', () => {
    const s = laserSamples(trail, 800, 900, 2);
    for (let i = 1; i < s.length; i++) expect(s[i]!.w).toBeGreaterThanOrEqual(s[i - 1]!.w);
    expect(s[0]!.w).toBeLessThan(0.25);
  });

  it('turns every part the same way, so crossings stay filled', () => {
    const areas: number[] = [];
    let part: [number, number][] = [];
    const ctx = {
      moveTo: (x: number, y: number) => void (part = [[x, y]]),
      lineTo: (x: number, y: number) => void part.push([x, y]),
      arc: (...a: unknown[]) => expect(a[5]).toBe(true),
      closePath: () => {
        if (part.length > 2) areas.push(part.reduce((sum, [x, y], i) => sum + x * part[(i + 1) % part.length]![1] - y * part[(i + 1) % part.length]![0], 0));
      },
    };
    traceLaser(ctx, laserSamples([...trail, { x: 80, y: -40, t: 850 }, { x: 20, y: 40, t: 880 }], 880, 900, 3), 4, 6);
    expect(areas.length).toBeGreaterThan(20);
    expect(areas.every((a) => a < 0)).toBe(true); // y points down: anticlockwise, like the dots
  });

  it('a single point is a dot', () => {
    expect(laserSamples([{ x: 5, y: 5, t: 10 }], 10, 900, 2)).toEqual([{ x: 5, y: 5, w: 1 }]);
    expect(laserSamples([], 10, 900, 2)).toEqual([]);
  });
});
