import { hiddenIsOpen } from '../hidden';
import type { ID } from '../model/types';

/**
 * Where each notebook was left: the page in the middle of the screen and the spot on it. Kept on
 * this device only (not synced). Places in hidden notes stay in memory and are forgotten when the
 * hidden notes close.
 */
export interface Place {
  pageId: ID;
  /** Its number then, for when the page is gone. */
  index: number;
  /** The spot in the middle of the screen, as a part of the page's height. */
  v: number;
}

const KEY = 'noteboard.places';
/** Older ones are dropped. */
const MOST = 300;

type Stored = Record<ID, [pageId: ID, index: number, v: number, at: number]>;
const hiddenPlaces = new Map<ID, Place>();
let places: Stored | null = null;

function read(): Stored {
  if (places) return places;
  try {
    places = (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Stored | null) ?? {};
  } catch {
    places = {};
  }
  return places;
}

export function rememberPlace(notebookId: ID, place: Place, at = Date.now()): void {
  if (hiddenIsOpen()) {
    hiddenPlaces.set(notebookId, place);
    return;
  }
  const all = read();
  all[notebookId] = [place.pageId, place.index, Math.round(place.v * 1e4) / 1e4, at];
  const ids = Object.keys(all);
  if (ids.length > MOST) for (const id of ids.sort((a, b) => all[a]![3] - all[b]![3]).slice(0, ids.length - MOST)) delete all[id];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
}

/** Where to open a notebook with these pages; a deleted page gives the nearest one. */
export function placeIn(notebookId: ID, pageIds: ID[]): { index: number; v: number } | null {
  const stored = read()[notebookId];
  const place = hiddenIsOpen() ? hiddenPlaces.get(notebookId) : Array.isArray(stored) ? { pageId: stored[0], index: stored[1], v: stored[2] } : undefined;
  if (!place || !pageIds.length || !Number.isFinite(place.v)) return null;
  const index = pageIds.indexOf(place.pageId);
  return { index: index >= 0 ? index : Math.max(0, Math.min(pageIds.length - 1, place.index || 0)), v: place.v };
}

export const forgetHiddenPlaces = (): void => hiddenPlaces.clear();
