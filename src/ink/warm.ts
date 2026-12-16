import { hoveredWithin, penActiveWithin } from './penState';
import { prepareStroke } from './render';
import type { Stroke } from '../model/types';

/**
 * Prepares ink outlines for pages that are about to scroll into view, in slices of a few
 * milliseconds. Working out the outlines of a full page in one go took long enough to freeze
 * scrolling the first time the page appeared; once prepared, drawing it is quick.
 */
const SLICE_MS = 4;
const GAP_MS = 12;

const queue: { strokes: Stroke[]; next: number }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

/** Queues a page's ink; the page asked for last goes first (it is the closest to view). */
export function warmInk(strokes: Stroke[]): void {
  const at = queue.findIndex((job) => job.strokes === strokes);
  const job = at >= 0 ? queue.splice(at, 1)[0]! : { strokes, next: 0 };
  queue.unshift(job);
  // A fast scroll through a long notebook: forget pages that were passed long ago.
  if (queue.length > 12) queue.length = 12;
  timer ??= setTimeout(run, GAP_MS);
}

function run(): void {
  timer = null;
  // Never while writing or about to write.
  if (penActiveWithin(600) || hoveredWithin(300)) {
    timer = setTimeout(run, 250);
    return;
  }
  const end = performance.now() + SLICE_MS;
  while (queue.length && performance.now() < end) {
    const job = queue[0]!;
    const stroke = job.strokes[job.next++];
    if (stroke) prepareStroke(stroke);
    if (job.next >= job.strokes.length) queue.shift();
  }
  if (queue.length) timer = setTimeout(run, GAP_MS);
}
