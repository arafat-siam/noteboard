import { describe, expect, it } from 'vitest';
import { keepOn, placeAt, pull, rest } from './pager';

const VIEW = 1000;
/** Three pages; the middle one is zoomed to twice the screen. */
const row = [
  { left: 0, width: 1000 },
  { left: 1000, width: 2000 },
  { left: 3000, width: 1000 },
];
const same = [0, 1, 2, 3].map((i) => ({ left: i * 1000, width: 1000 }));

describe('turning pages sideways', () => {
  it('a small pull goes back, a long one or a flick turns one page', () => {
    expect(rest(same, 1, 1200, VIEW, 0)).toEqual({ page: 1, left: 1000 });
    expect(rest(same, 1, 1310, VIEW, 0)).toEqual({ page: 2, left: 2000 });
    expect(rest(same, 1, 1060, VIEW, 0.8)).toEqual({ page: 2, left: 2000 });
    expect(rest(same, 1, 940, VIEW, -0.8)).toEqual({ page: 0, left: 0 });
  });
  it('flicking back while a page is half turned keeps it', () => {
    expect(rest(same, 1, 1450, VIEW, -0.8)).toEqual({ page: 1, left: 1000 });
  });
  it('one swipe never goes further than one page, and stops at both ends', () => {
    expect(pull(same, 1, 5000, VIEW)).toBe(2000);
    expect(pull(same, 1, -500, VIEW)).toBe(0);
    expect(pull(same, 0, -80, VIEW)).toBe(0);
    expect(rest(same, 3, 3000, VIEW, 5, 900)).toEqual({ page: 3, left: 3000 });
  });
  it('a zoomed page moves freely between its edges, and turns only past them', () => {
    expect(rest(row, 1, 1400, VIEW, 2, 300)).toEqual({ page: 1, left: 1700 });
    expect(rest(row, 1, 1900, VIEW, 2, 600)).toEqual({ page: 1, left: 2000 });
    expect(rest(row, 1, 2350, VIEW, 0)).toEqual({ page: 2, left: 3000 });
    // Going back to it shows the edge one comes from.
    expect(rest(row, 2, 2600, VIEW, 0)).toEqual({ page: 1, left: 2000 });
  });
  it('after zooming, the page in the middle is alone on the screen', () => {
    expect(placeAt(row, 700, VIEW)).toBe(1);
    expect(keepOn(row[1]!, 700, VIEW)).toBe(1000);
    expect(keepOn(row[1]!, 2300, VIEW)).toBe(2000);
  });
});
