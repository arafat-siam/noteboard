import { describe, expect, it } from 'vitest';
import { edgeScroll, nearSide } from './dnd';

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
