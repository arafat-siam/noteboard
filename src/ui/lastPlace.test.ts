import { beforeEach, describe, expect, it, vi } from 'vitest';

const hidden = { open: false };
vi.mock('../hidden', () => ({ hiddenIsOpen: () => hidden.open }));

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const load = async () => {
  vi.resetModules();
  return import('./lastPlace');
};

describe('where a notebook was left', () => {
  beforeEach(() => {
    store.clear();
    hidden.open = false;
  });

  it('is found again after the app was closed, also when pages moved', async () => {
    (await load()).rememberPlace('n', { pageId: 'c', index: 2, v: 0.4 });
    const { placeIn } = await load();
    expect(placeIn('n', ['a', 'b', 'c', 'd'])).toEqual({ index: 2, v: 0.4 });
    expect(placeIn('n', ['c', 'a'])).toEqual({ index: 0, v: 0.4 });
    expect(placeIn('other', ['a'])).toBeNull();
    expect(placeIn('n', [])).toBeNull();
  });

  it('is the nearest page when the page was deleted', async () => {
    const { placeIn, rememberPlace } = await load();
    rememberPlace('n', { pageId: 'z', index: 5, v: 0.1 });
    expect(placeIn('n', ['a', 'b', 'c'])?.index).toBe(2);
    expect(placeIn('n', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])?.index).toBe(5);
  });

  it('is never stored for hidden notes, and forgotten when they close', async () => {
    const { forgetHiddenPlaces, placeIn, rememberPlace } = await load();
    hidden.open = true;
    rememberPlace('secret', { pageId: 'b', index: 1, v: 0.5 });
    expect(placeIn('secret', ['a', 'b'])?.index).toBe(1);
    expect(store.size).toBe(0);
    forgetHiddenPlaces();
    expect(placeIn('secret', ['a', 'b'])).toBeNull();
  });

  it('keeps the newest places only, and survives damaged data', async () => {
    const { placeIn, rememberPlace } = await load();
    for (let i = 0; i < 305; i++) rememberPlace(`n${i}`, { pageId: 'a', index: 0, v: 0 }, i);
    expect(placeIn('n0', ['a'])).toBeNull();
    expect(placeIn('n304', ['a'])).not.toBeNull();
    for (const bad of ['{', 'null', '{"n":5}']) {
      store.set('noteboard.places', bad);
      expect((await load()).placeIn('n', ['a'])).toBeNull();
    }
  });
});

describe('side by side', () => {
  it('keeps each side between one and two thirds, and wide enough', async () => {
    const { clampShare, pullToHalf, readLinksBeside, readPair, sideToHide, writeLinksBeside, writePair } = await import('./sideBySide');
    // Close to the middle it stays there; only almost at the edge a side goes.
    expect([pullToHalf(0.51, 1000), pullToHalf(0.49, 1000), pullToHalf(0.52, 1000)]).toEqual([0.5, 0.5, 0.52]);
    expect([0.05, 0.2, 0.5, 0.8, 0.95].map(sideToHide)).toEqual(['first', null, null, null, 'second']);
    expect(readLinksBeside()).toBe(false);
    writeLinksBeside(true);
    expect(readLinksBeside()).toBe(true);
    writeLinksBeside(false);
    expect(readLinksBeside()).toBe(false);
    expect(clampShare(0.1, 1600)).toBeCloseTo(1 / 3);
    expect(clampShare(0.9, 1600)).toBeCloseTo(2 / 3);
    expect(clampShare(0.45, 1600)).toBe(0.45);
    expect(clampShare(0.1, 800) * 800).toBeGreaterThanOrEqual(345);
    expect(clampShare(0.1, 500)).toBe(0.5);
    expect(clampShare(Number.NaN, 1000)).toBe(0.5);
    writePair(['a', 'b']);
    expect(readPair()).toEqual(['a', 'b']);
    writePair(null);
    expect(readPair()).toBeNull();
    store.set('noteboard.sideBySide', '["a"]');
    expect(readPair()).toBeNull();
  });
});
