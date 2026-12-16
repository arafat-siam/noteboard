import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelPaint, isPaintQueued, paintNowIfQueued, paintSoon, setPinching } from './zoomPaint';

let frames: (() => void)[] = [];
const nextFrame = () => frames.splice(0).forEach((f) => f());

describe('zoomPaint', () => {
  let now = 0;
  beforeEach(() => {
    frames = [];
    now = 0;
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const page = (log: string[], name: string, cost: number) => () => {
    log.push(name);
    now += cost;
  };

  it('draws the nearest page first and spreads heavy pages over frames', () => {
    const log: string[] = [];
    paintSoon({}, 500, page(log, 'far', 10));
    paintSoon({}, 0, page(log, 'middle', 10));
    nextFrame();
    expect(log).toEqual(['middle']);
    nextFrame();
    expect(log).toEqual(['middle', 'far']);
    expect(frames).toHaveLength(0);
  });

  it('waits while the fingers are zooming, then carries on', () => {
    const log: string[] = [];
    setPinching(true);
    paintSoon({}, 0, page(log, 'a', 1));
    nextFrame();
    expect(log).toEqual([]);
    setPinching(false);
    nextFrame();
    expect(log).toEqual(['a']);
  });

  it('does a page at once when the Pencil needs it, and only once', () => {
    const log: string[] = [];
    const a = {};
    const b = {};
    paintSoon(a, 0, page(log, 'a', 1));
    paintSoon(b, 1, page(log, 'b', 1));
    paintNowIfQueued(a);
    cancelPaint(b);
    expect(isPaintQueued(a) || isPaintQueued(b)).toBe(false);
    nextFrame();
    expect(log).toEqual(['a']);
  });
});
