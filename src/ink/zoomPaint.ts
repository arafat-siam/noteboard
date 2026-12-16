/**
 * Keeps zooming smooth. While two fingers zoom, pages are only stretched by the screen hardware.
 * When the fingers lift, the pages keep their stretched picture and are redrawn sharply one after
 * the other (the one in the middle of the screen first), a few milliseconds per frame. Redrawing
 * all of them at once froze the app at the moment of letting go.
 */

/** How much redrawing to start per frame (ms). One page is never split. */
const BUDGET_MS = 6;

/** Editor → pages: a pinch moved; pages coming into view get a quick, rough picture. */
export const PINCH = 'noteboard-pinch';

let pinching = false;
const jobs = new Map<object, { distance: number; run: () => void }>();
let frame: number | null = null;

export const isPinching = (): boolean => pinching;

/** Nothing is redrawn while the fingers are zooming. */
export function setPinching(on: boolean): void {
  pinching = on;
  if (!on) schedule();
}

/** Queues work for a page (replacing what it had queued); the smallest distance goes first. */
export function paintSoon(page: object, distance: number, run: () => void): void {
  jobs.set(page, { distance, run });
  schedule();
}

export const isPaintQueued = (page: object): boolean => jobs.has(page);

/** Does a page's queued work right now (the Pencil is about to write on it). */
export function paintNowIfQueued(page: object): void {
  const job = jobs.get(page);
  if (!job) return;
  jobs.delete(page);
  job.run();
}

export function cancelPaint(page: object): void {
  jobs.delete(page);
}

function schedule(): void {
  if (frame == null && jobs.size && !pinching) frame = requestAnimationFrame(work);
}

function work(): void {
  frame = null;
  if (pinching) return;
  const end = performance.now() + BUDGET_MS;
  while (jobs.size && performance.now() < end) {
    let next: object | null = null;
    let best = Infinity;
    for (const [page, job] of jobs)
      if (next === null || job.distance < best) {
        next = page;
        best = job.distance;
      }
    paintNowIfQueued(next!);
  }
  schedule();
}
