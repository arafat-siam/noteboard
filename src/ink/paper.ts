import { newId, type Page, type Stroke } from '../model/types';

/** Below planner layout (ink/selection.ts), in its own order: under everything that is written later. */
const PAPER_TIME = 1000;

/** Paper ink for a new page: part of the page for good, below everything else. */
export const asPaper = (strokes: Stroke[]): Stroke[] =>
  [...strokes]
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
    .map((s, i) => {
      const { group: _group, ...rest } = s;
      return { ...rest, id: newId(), locked: true, flat: true, paper: true, createdAt: PAPER_TIME + i / 1000 };
    });

/** What the page after `page` starts with, when `page` has an own paper. */
export const paperOf = (page: Page): Pick<Page, 'strokes' | 'background'> => ({
  strokes: asPaper(page.strokes.filter((s) => s.paper)),
  ...(page.background?.paper && { background: page.background }),
});
