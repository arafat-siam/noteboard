import { describe, expect, it } from 'vitest';
import type { Stroke } from '../model/types';
import { highlighterOpacity } from './brushes';
import { nightOrder } from './render';

let t = 0;
let n = 0;
const item = (name: string, tool: Stroke['tool'], x: number, more: Partial<Stroke> = {}): Stroke => ({
  id: `${name}-${++n}`, tool, color: '#ffe14d', size: 10, points: [x, 50, 0.5, x + 100, 50, 0.5], hasPressure: true, createdAt: ++t, ...more,
});
const order = (...strokes: Stroke[]) => nightOrder(strokes).map((s) => s.id.split('-')[0]).join(' ');

describe('highlighter on dark paper', () => {
  it('goes behind the writing it covers', () => {
    expect(order(item('ink1', 'pen', 0), item('ink2', 'pen', 20), item('h', 'highlighter', 0), item('later', 'pen', 0))).toBe('h ink1 ink2 later');
  });
  it('stays above a picture or tape it touches, but under the writing on it', () => {
    expect(order(item('old', 'pen', 0), item('pic', 'image', 0), item('note', 'pen', 0), item('h', 'highlighter', 0))).toBe('old pic h note');
    expect(order(item('far', 'image', 900), item('ink', 'pen', 0), item('h', 'highlighter', 0))).toBe('h far ink');
    expect(order(item('solid', 'pen', 0, { fill: '#ff0000', fillOpacity: 1 }), item('h', 'highlighter', 0))).toBe('solid h');
  });
  it('keeps the order of highlighters, and erased pieces together', () => {
    expect(order(item('ink', 'pen', 0), item('h1', 'highlighter', 0), item('h2', 'highlighter', 50))).toBe('h1 h2 ink');
    expect(order(item('ink', 'pen', 0), item('a', 'highlighter', 0, { createdAt: 99 }), item('b', 'highlighter', 60, { createdAt: 99 }))).toBe('a b ink');
  });
  it('changes nothing without highlighter', () => {
    const list = [item('a', 'pen', 0), item('b', 'image', 0)];
    expect(nightOrder(list)).toBe(list);
  });
});

describe('highlighter opacity', () => {
  it('looks as before unless it was changed', () => {
    expect(highlighterOpacity({}, false)).toBe(0.35);
    expect(highlighterOpacity({}, true)).toBeCloseTo(0.45, 2);
    expect(highlighterOpacity({ penStyle: { opacity: 0.8 } }, false)).toBe(0.8);
    expect(highlighterOpacity({ penStyle: { opacity: 1 } }, true)).toBe(1);
  });
});
