import { describe, expect, it } from 'vitest';
import type { Stroke } from '../model/types';
import { scribbledOver } from './scribble';

type P = [number, number];
const flat = (pts: P[]) => pts.flatMap(([x, y]) => [x, y, 0.5]);
const path = (corners: P[]): P[] =>
  corners.slice(1).flatMap((b, i) => Array.from({ length: 20 }, (_, k): P => [corners[i]![0] + ((b[0] - corners[i]![0]) * k) / 20, corners[i]![1] + ((b[1] - corners[i]![1]) * k) / 20]));
const ring = (cx: number, cy: number, rx: number, ry: number, turns = 1): P[] =>
  Array.from({ length: 80 * turns }, (_, i): P => [cx + rx * Math.cos(i / 12.7), cy + ry * Math.sin(i / 12.7)]);
const ink = (id: string, pts: P[], extra: Partial<Stroke> = {}) => ({ id, tool: 'pen', color: '#000', size: 2, points: flat(pts), hasPressure: true, createdAt: 0, ...extra }) as Stroke;

/** "no." : letters n and o, and a full stop. */
const word = [
  ink('n', path([[0, 40], [0, 20], [12, 20], [14, 40]])),
  ink('o', ring(30, 30, 9, 10)),
  ink('dot', [[46, 39], [46.2, 39.1]]),
];
const upDown = path([[-5, 45], [2, 12], [8, 46], [16, 13], [24, 46], [32, 12], [40, 46], [50, 14], [52, 46]]);
const leftRight = path([[-6, 16], [52, 20], [-5, 24], [52, 29], [-6, 34], [52, 40], [-5, 44]]);
const loops = Array.from({ length: 200 }, (_, i): P => [-2 + i * 0.26 + 8 * Math.cos(i / 5), 30 + 15 * Math.sin(i / 5)]);

describe('scribbledOver', () => {
  it('erases handwriting under a zigzag in any direction, or a run of loops', () => {
    for (const line of [upDown, leftRight]) expect(scribbledOver(flat(line), word, 1)?.sort()).toEqual(['dot', 'n', 'o']);
    expect(scribbledOver(flat(loops), word, 1)).toEqual(expect.arrayContaining(['n', 'o']));
  });

  it('works the same zoomed in', () => {
    const small = word.map((s) => ({ ...s, points: s.points.map((v, i) => (i % 3 === 2 ? v : v / 4)) }));
    expect(scribbledOver(flat(upDown.map(([x, y]): P => [x / 4, y / 4])), small, 4)?.sort()).toEqual(['dot', 'n', 'o']);
  });

  it('leaves ink beside the scribble, and ink only partly under it', () => {
    const others = [ink('next', path([[70, 20], [90, 40]])), ink('long', path([[-200, 30], [300, 32]]))];
    expect(scribbledOver(flat(upDown), [...word, ...others], 1)?.sort()).toEqual(['dot', 'n', 'o']);
  });

  it('is ordinary ink on an empty spot', () => {
    expect(scribbledOver(flat(upDown), [], 1)).toBeNull();
  });

  it('does not erase when crossing out, underlining or circling', () => {
    expect(scribbledOver(flat(path([[-5, 30], [55, 31]])), word, 1)).toBeNull();
    expect(scribbledOver(flat(path([[-5, 28], [55, 28], [-5, 33], [55, 33]])), word, 1)).toBeNull();
    expect(scribbledOver(flat(ring(24, 30, 40, 24, 4)), word, 1)).toBeNull();
  });

  it('does not erase a shape that is being shaded inside', () => {
    const box = ink('box', path([[0, 0], [60, 0], [60, 40], [0, 40], [0, 0]]));
    const shade = path([[4, 36], [8, 4], [16, 37], [22, 3], [30, 36], [38, 4], [46, 37], [54, 4], [57, 36]]);
    expect(scribbledOver(flat(shade), [box], 1)).toBeNull();
  });

  it('never touches highlighter, tape, text, pictures or locked ink', () => {
    const o = ring(30, 30, 9, 10);
    const kinds = [ink('h', o, { tool: 'highlighter' }), ink('t', o, { tool: 'tape' }), ink('x', o, { tool: 'text' }), ink('i', o, { tool: 'image' }), ink('l', o, { locked: true })];
    expect(scribbledOver(flat(upDown), kinds, 1)).toBeNull();
  });
});
