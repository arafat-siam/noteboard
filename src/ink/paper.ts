import { newId, type ID, type Page, type Stroke } from '../model/types';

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

/** Pictures of the paper that cover the whole page. Choosing a page colour takes them away, as it could not be seen. */
export const backPictures = (page: Pick<Page, 'strokes' | 'width' | 'height'>): ID[] =>
  page.strokes.flatMap((s) => {
    const p = s.points;
    return s.paper && s.image && p[0]! <= 1 && p[1]! <= 1 && p[6]! >= page.width - 1 && p[7]! >= page.height - 1 ? [s.id] : [];
  });
