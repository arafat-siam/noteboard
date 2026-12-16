/**
 * Shared Pencil state for palm rejection: while the Pencil is on (or just left) the screen,
 * finger/palm contacts must neither draw nor scroll the page.
 */
let lastPenActivity = -Infinity;
let penDown = false;
/** Where the Pencil last touched (client px). */
let lastPenAt: { x: number; y: number } | null = null;

export function notePen(down?: boolean, at?: { clientX: number; clientY: number }): void {
  lastPenActivity = performance.now();
  if (down !== undefined) penDown = down;
  if (at) lastPenAt = { x: at.clientX, y: at.clientY };
}

export function penActiveWithin(ms: number): boolean {
  return penDown || performance.now() - lastPenActivity < ms;
}

/** After the Pencil lifts, new touches are ignored as the palm for this long. */
export const PALM_GUARD_MS = 1500;

/** For this long after writing, a touch next to the last ink may still be the writing hand. */
const WRITING_HAND_MS = 8000;
/** A shorter time for choosing our own careful scrolling over the iPad's smoother one. */
export const CAREFUL_SCROLL_MS = 4000;
/** Touches wider than this (CSS px) are a palm or the side of the hand, never a fingertip. */
const PALM_WIDTH = 80;

type Contact = Pick<PointerEvent, 'clientX' | 'clientY' | 'width' | 'height'>;

/** The contact patch is far bigger than a fingertip (browsers that don't measure it report 1). */
export function isPalmSized(e: Contact): boolean {
  return Math.max(e.width || 0, e.height || 0) > PALM_WIDTH;
}

/**
 * This touch is probably the writing hand resting during a pause: it is palm sized, or it landed
 * beside or below where the Pencil just wrote (a hand rests there, for left and right handers).
 * Only a hint: such a touch can still scroll, it just has to move further first.
 */
export function likelyPalm(e: Contact, within = WRITING_HAND_MS): boolean {
  if (isPalmSized(e)) return true;
  if (!lastPenAt || !penActiveWithin(within)) return false;
  const dx = Math.abs(e.clientX - lastPenAt.x);
  const dy = e.clientY - lastPenAt.y;
  return dx < 350 && dy > -60 && dy < 400;
}

/** How far (CSS px) a touch must move before it scrolls or zooms the page. */
export function moveSlop(e: Contact): number {
  return likelyPalm(e) ? 36 : 8;
}

/**
 * Who handles a touch that just landed on the pages:
 * - 'system': the iPad scrolls (its own glide and bounce, and no stutter while the app is busy),
 * - 'app': our own scrolling and pinch zoom,
 * - 'page': the page itself (a finger moving the selection): no scrolling at all,
 * - 'ignore': the palm.
 */
export type TouchOwner = 'system' | 'app' | 'page' | 'ignore';
export function touchOwner(t: {
  /** The page area currently lets the iPad scroll. */
  systemScroll: boolean;
  palm: boolean;
  /** Probably the writing hand: needs our own, more careful start (moveSlop). */
  suspect: boolean;
  onSelection: boolean;
  /** Other touches already handled by the app (a second finger makes a pinch). */
  others: number;
}): TouchOwner {
  if (t.palm) return 'ignore';
  if (t.onSelection && !t.others) return 'page';
  return t.systemScroll && !t.suspect && !t.others ? 'system' : 'app';
}

/** The view when a finger gesture began, and the view now. */
export interface ViewChange {
  /** Touches still on the glass as the Pencil lands. */
  touching: number;
  ageMs: number;
  scrolledPx: number;
  zoomed: boolean;
}

/**
 * The Pencil just touched: should the view go back to where it was before the finger gesture?
 * Only if that gesture was the palm landing just ahead of the Pencil, so it must still be on the
 * glass, be recent, and have nudged the page only a little. A scroll or pinch the user finished
 * (or a long one still going) is deliberate and always stays.
 */
export function shouldRestoreView(v: ViewChange): boolean {
  return v.touching > 0 && v.ageMs < PALM_GUARD_MS && v.scrolledPx < 120 && !v.zoomed;
}

/** Pencil hovering above the screen (no contact): used to keep background work out of the way. */
let lastHover = 0;

export function noteHover(): void {
  lastHover = performance.now();
}

export function hoveredWithin(ms: number): boolean {
  return performance.now() - lastHover < ms;
}
