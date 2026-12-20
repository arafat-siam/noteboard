import type { ID } from '../model/types';

/** Two notebooks on one screen: what is remembered on this device (never for hidden notes). */
const PAIR_KEY = 'noteboard.sideBySide';
const SHARE_KEY = 'noteboard.sideBySide.share';
const LINKS_KEY = 'noteboard.sideBySide.links';

/** A side is never narrower than this (px): its buttons need the room. */
export const MIN_SIDE = 345;

/** The part of the screen for the first side: one to two thirds, and no side too small. */
export function clampShare(share: number, size: number): number {
  const least = Math.min(0.5, Math.max(1 / 3, size > 0 ? MIN_SIDE / size : 0));
  return Math.max(least, Math.min(1 - least, Number.isFinite(share) ? share : 0.5));
}

/** Dragged close to the middle (px), the divider stays there. */
const HALF_PULL = 14;
export const pullToHalf = (share: number, size: number): number => (Math.abs(share - 0.5) * size < HALF_PULL ? 0.5 : share);

/** Dragged almost to the edge of the screen: this side goes, and the other one fills the screen. */
export const sideToHide = (share: number): 'first' | 'second' | null => (share < 0.13 ? 'first' : share > 0.87 ? 'second' : null);

/** The pair that was open last: left or top first. */
export function readPair(): [ID, ID] | null {
  try {
    const pair = JSON.parse(localStorage.getItem(PAIR_KEY) ?? 'null') as unknown;
    return Array.isArray(pair) && pair.length === 2 && pair.every((id) => typeof id === 'string') ? (pair as [ID, ID]) : null;
  } catch {
    return null;
  }
}

export function writePair(pair: [ID, ID] | null): void {
  try {
    if (pair) localStorage.setItem(PAIR_KEY, JSON.stringify(pair));
    else localStorage.removeItem(PAIR_KEY);
  } catch {
    /* private mode */
  }
}

/** Links on the left (or top) open on the other side, so a list stays where it is. */
export function readLinksBeside(): boolean {
  try {
    return localStorage.getItem(LINKS_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeLinksBeside(on: boolean): void {
  try {
    if (on) localStorage.setItem(LINKS_KEY, 'on');
    else localStorage.removeItem(LINKS_KEY);
  } catch {
    /* private mode */
  }
}

export function readShare(): number {
  try {
    return clampShare(Number(localStorage.getItem(SHARE_KEY) ?? 0.5), 0);
  } catch {
    return 0.5;
  }
}

export function writeShare(share: number): void {
  try {
    localStorage.setItem(SHARE_KEY, String(Math.round(share * 1e4) / 1e4));
  } catch {
    /* private mode */
  }
}
