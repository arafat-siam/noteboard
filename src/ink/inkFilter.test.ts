import { describe, expect, it } from 'vitest';
import { InkFilter } from './inkFilter';

const noise = (i: number, amount: number) => {
  const v = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return (v - Math.floor(v) - 0.5) * 2 * amount;
};
const TICK = 1000 / 240;

/** Runs a path (position per sample, px) through the filter. */
function run(path: (i: number) => [number, number], n: number, jitter = 0) {
  const at = (i: number): [number, number] => {
    const [x, y] = path(i);
    return [x + noise(i, jitter), y + noise(i + 5000, jitter)];
  };
  const f = new InkFilter(...at(0), 0);
  return Array.from({ length: n }, (_, i) => f.add(...at(i + 1), (i + 1) * TICK));
}
const rms = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length);

describe('InkFilter', () => {
  it('about halves jitter in slow writing', () => {
    // 40 px/s along a straight line, ±0.4 px of noise.
    const out = run((i) => [(40 * i) / 240, 100], 480, 0.4).slice(60);
    const raw = out.map((_, i) => noise(i + 61 + 5000, 0.4));
    expect(rms(out.map((p) => p.y - 100))).toBeLessThan(rms(raw) * 0.55);
  });

  it('stays within about a pixel of the tip at any speed', () => {
    for (const speed of [30, 100, 400, 1500, 4000]) {
      const out = run((i) => [(speed * i) / 240, 0], 240);
      const lag = (speed * 240) / 240 - out[239]!.x;
      expect(lag).toBeGreaterThanOrEqual(0);
      expect(lag).toBeLessThan(1.6);
    }
  });

  it('keeps small letters round', () => {
    // A loop of 3 px radius written at 100 and 300 px/s shrinks by less than 0.4 px.
    for (const speed of [100, 300]) {
      const r = 3;
      const out = run((i) => [r * Math.cos((speed * i) / 240 / r), r * Math.sin((speed * i) / 240 / r)], 480).slice(120);
      for (const p of out) expect(Math.abs(Math.hypot(p.x, p.y) - r)).toBeLessThan(0.4);
    }
  });

  it('keeps sharp corners sharp', () => {
    // Down and straight back up at 200 px/s: the turning point moves by less than a pixel.
    const out = run((i) => [0, Math.min(i, 240 - i) * (200 / 240)], 240);
    expect(100 - Math.max(...out.map((p) => p.y))).toBeLessThan(1);
  });

  it('spreads samples that arrive with one shared time', () => {
    const f = new InkFilter(0, 0, 100);
    expect(f.times([116, 116, 116, 116])).toEqual([104, 108, 112, 116]);
    expect(f.times([104, 108])).toEqual([104, 108]);
    expect(f.times([104])).toEqual([104]);
  });
});
