import { describe, expect, it } from 'vitest';
import { edgeScroll } from './dnd';

describe('scrolling a list while dragging', () => {
  it('rests in the middle and speeds up towards the edges', () => {
    expect(edgeScroll(400, 0, 800)).toBe(0);
    expect(edgeScroll(40, 0, 800)).toBeLessThan(0);
    expect(edgeScroll(5, 0, 800)).toBeLessThan(edgeScroll(40, 0, 800));
    expect(edgeScroll(790, 0, 800)).toBeGreaterThan(0);
    expect(edgeScroll(5000, 0, 800)).toBe(14);
  });
});
