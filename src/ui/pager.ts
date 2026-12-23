/**
 * Turning pages sideways ("Turn pages sideways"): pages lie in a row, each in a place at least as
 * wide as the screen, and one swipe goes one page. Everything here is in scroll pixels.
 */

/** A page's place in the row. */
export interface Place {
  left: number;
  width: number;
}

/** Part of the screen a page must be pulled aside to turn it. */
const TURN = 0.3;
/** A quick flick turns it too (px per ms). */
const FLICK = 0.35;

/** The page in the middle of the screen. */
export function placeAt(places: Place[], left: number, view: number): number {
  const middle = left + view / 2;
  let at = 0;
  places.forEach((p, i) => {
    if (p.left <= middle) at = i;
  });
  return at;
}

/** How far this page can be scrolled: a page as wide as the screen not at all, a zoomed one to its edges. */
export function rangeOf(p: Place, view: number): [min: number, max: number] {
  return [p.left, Math.max(p.left, p.left + p.width - view)];
}
const within = (value: number, [min, max]: [number, number]) => Math.max(min, Math.min(max, value));

/** The nearest spot at which only this page is on the screen. */
export const keepOn = (p: Place, left: number, view: number): number => within(left, rangeOf(p, view));

/** While a finger pulls: at most the pages beside this one come into view. */
export function pull(places: Place[], from: number, left: number, view: number): number {
  const before = places[from - 1];
  const after = places[from + 1];
  const [min, max] = rangeOf(places[from]!, view);
  return within(left, [before ? rangeOf(before, view)[1] : min, after ? rangeOf(after, view)[0] : max]);
}

/**
 * Where it comes to rest when the finger lifts at `left`, moving at `speed` (px per ms, positive =
 * towards later pages). `glide` is how far it would run on by itself.
 */
export function rest(places: Place[], from: number, left: number, view: number, speed: number, glide = 0): { page: number; left: number } {
  const [min, max] = rangeOf(places[from]!, view);
  const turns = (past: number, towards: number) => past > 0 && towards > -FLICK && (past > view * TURN || towards > FLICK);
  if (places[from + 1] && turns(left - max, speed)) return { page: from + 1, left: rangeOf(places[from + 1]!, view)[0] };
  if (places[from - 1] && turns(min - left, -speed)) return { page: from - 1, left: rangeOf(places[from - 1]!, view)[1] };
  return { page: from, left: within(left + glide, [min, max]) };
}
