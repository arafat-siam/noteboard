import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPalmSized, likelyPalm, moveSlop, notePen, penActiveWithin, shouldRestoreView, SwipeGate, touchOwner } from './penState';

const touch = (clientX: number, clientY: number, width = 1) => ({ clientX, clientY, width, height: width });

describe('palm detection', () => {
  let now = 100_000;
  beforeEach(() => {
    now += 100_000; // long after the previous test's writing
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  it('treats a very wide contact as a palm, and an unmeasured or fingertip one not', () => {
    expect(isPalmSized(touch(0, 0, 230))).toBe(true);
    expect(isPalmSized(touch(0, 0, 129))).toBe(false); // a thumb lying flat
    expect(isPalmSized(touch(0, 0, 45))).toBe(false);
    expect(isPalmSized(touch(0, 0))).toBe(false);
  });

  it('suspects touches beside and below recent ink only', () => {
    notePen(true, { clientX: 500, clientY: 400 });
    notePen(false);
    now += 3000;
    expect(penActiveWithin(1500)).toBe(false);
    expect(likelyPalm(touch(650, 520))).toBe(true); // right hand
    expect(likelyPalm(touch(350, 520))).toBe(true); // left hand
    expect(likelyPalm(touch(500, 150))).toBe(false); // above the writing
    expect(moveSlop(touch(650, 520))).toBeGreaterThan(moveSlop(touch(500, 150)));
    now += 10_000;
    expect(likelyPalm(touch(650, 520))).toBe(false);
  });
});

describe('starting to scroll', () => {
  let now = 10_000_000;
  beforeEach(() => {
    now += 100_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    notePen(false, { clientX: 500, clientY: 400 });
  });
  afterEach(() => vi.restoreAllMocks());
  /** Moves by (dx, dy) over ms; true if the page started to scroll. */
  const swipe = (gate: SwipeGate, dx: number, dy: number, ms: number, t0 = 0) => {
    let open = false;
    for (let i = 1; i <= 40; i++) open ||= gate.opens((dx * i) / 40, (dy * i) / 40, t0 + (ms * i) / 40);
    return open;
  };

  it('scrolls at once away from the ink', () => {
    expect(swipe(new SwipeGate(0, 0, 0, 8, false), 0, 12, 400)).toBe(true);
  });
  it('beside fresh ink takes a clear swipe, not a resting or drifting hand', () => {
    expect(swipe(new SwipeGate(0, 0, 0, 36, true), 0, 90, 200)).toBe(true);
    expect(swipe(new SwipeGate(0, 0, 0, 36, true), 3, 25, 300)).toBe(false);
    expect(swipe(new SwipeGate(0, 0, 0, 36, true), 0, 120, 3000)).toBe(false);
  });
  it('ignores the hand moving along the line just after writing, but not later', () => {
    expect(swipe(new SwipeGate(0, 0, 0, 36, true), 90, 10, 200)).toBe(false);
    now += 2000;
    expect(swipe(new SwipeGate(0, 0, 0, 36, true), 90, 10, 200)).toBe(true);
  });
  it('lets a finger that rested first still swipe', () => {
    const gate = new SwipeGate(0, 0, 0, 36, true);
    for (let t = 0; t < 1000; t += 16) expect(gate.opens(0, 0, t)).toBe(false);
    expect(swipe(gate, 0, 90, 200, 1000)).toBe(true);
  });
});

describe('view when the Pencil lands', () => {
  const palm = { touching: 1, ageMs: 200, scrolledPx: 20, zoomed: false };
  it('undoes a small nudge by a palm still on the glass', () => {
    expect(shouldRestoreView(palm)).toBe(true);
  });
  it('keeps a finished scroll, a long scroll, an old touch and a pinch', () => {
    expect(shouldRestoreView({ ...palm, touching: 0 })).toBe(false);
    expect(shouldRestoreView({ ...palm, scrolledPx: 300 })).toBe(false);
    expect(shouldRestoreView({ ...palm, ageMs: 4000 })).toBe(false);
    expect(shouldRestoreView({ ...palm, zoomed: true })).toBe(false);
  });
});

describe('who handles a touch', () => {
  const finger = { systemScroll: true, palm: false, suspect: false, onSelection: false, others: 0 };
  it('lets the iPad scroll only for one plain finger', () => {
    expect(touchOwner(finger)).toBe('system');
    expect(touchOwner({ ...finger, systemScroll: false })).toBe('app');
    expect(touchOwner({ ...finger, others: 1 })).toBe('app');
  });
  it('never lets the writing hand or a selection drag scroll natively', () => {
    expect(touchOwner({ ...finger, suspect: true })).toBe('app');
    expect(touchOwner({ ...finger, palm: true })).toBe('ignore');
    expect(touchOwner({ ...finger, onSelection: true })).toBe('page');
  });
});
