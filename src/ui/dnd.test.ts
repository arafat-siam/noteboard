import { describe, expect, it } from 'vitest';
import { edgeScroll, nearSide, movedAside, placeUnder } from './dnd';

describe('arranging tiles', () => {
  it('takes the outer thirds as the place before and after', () => {
    const box = { left: 100, top: 100, width: 90, height: 60 };
    expect([110, 145, 185].map((x) => nearSide(box, x, 130, false))).toEqual(['before', null, 'after']);
    expect([105, 130, 155].map((y) => nearSide(box, 120, y, true))).toEqual(['before', null, 'after']);
  });
});

describe('scrolling a list while dragging', () => {
  it('rests in the middle and speeds up towards the edges', () => {
    expect(edgeScroll(400, 0, 800)).toBe(0);
    expect(edgeScroll(40, 0, 800)).toBeLessThan(0);
    expect(edgeScroll(5, 0, 800)).toBeLessThan(edgeScroll(40, 0, 800));
    expect(edgeScroll(790, 0, 800)).toBeGreaterThan(0);
    expect(edgeScroll(5000, 0, 800)).toBe(14);
  });
});

describe('arranging', () => {
  const slots = [0, 1, 2, 3].map((i) => ({ left: (i % 2) * 110, top: Math.floor(i / 2) * 210, width: 100, height: 200 }));
  it('finds the place under the pointer, or the nearest one', () => {
    expect(placeUnder(slots, 50, 50)).toBe(0);
    expect(placeUnder(slots, 107, 50)).toBe(1); // in the gap
    expect(placeUnder(slots, 150, 430)).toBe(3); // just below
    expect(placeUnder(slots, 900, 50)).toBeNull();
  });
  it('moves only the tiles between the old and the new place', () => {
    const stand = (from: number, to: number) => slots.map((_, i) => movedAside(i, from, to));
    expect(stand(3, 0)).toEqual([1, 2, 3, 0]);
    expect(stand(0, 2)).toEqual([2, 0, 1, 3]);
    expect(stand(1, 1)).toEqual([0, 1, 2, 3]);
  });
});
