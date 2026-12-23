import { expect, it } from 'vitest';
import type { LibraryItem, Notebook } from '../model/types';
import { filterButtons, fits } from './libraryFilters';

const now = new Date(2026, 5, 20, 15).getTime();
const nb = (id: string, more: Partial<Notebook> = {}) => ({ kind: 'notebook', id, name: id, tags: [], updatedAt: now, pageIds: [], ...more }) as unknown as Notebook;
const labels = (items: LibraryItem[], tags: string[] = [], pdf: string[] = [], on: Parameters<typeof filterButtons>[3] = null) => filterButtons(items, tags, new Set(pdf), on, now).map((b) => b.label);

it('shows only buttons that change something, and every tag', () => {
  expect(labels([nb('a'), nb('b')])).toEqual([]);
  expect(labels([nb('a', { favorite: true, tags: ['Maths'] }), nb('b', { updatedAt: now - 30 * 86_400_000 })], ['Maths'], ['b'])).toEqual(['Favourites', 'PDFs', 'This week', 'Maths']);
  expect(labels([nb('a', { tags: ['Maths'] })], ['Maths'])).toEqual(['Maths']);
  expect(labels([nb('a')], [], ['a'], 'pdf')).toEqual(['PDFs']);
  expect(labels([nb('a')], [], [], 'pdf')).toEqual([]);
});

it('this week: today and the six days before, whole days', () => {
  const at = (day: number, hour: number) => fits(nb('a', { updatedAt: new Date(2026, 5, day, hour).getTime() }), 'week', new Set(), now);
  expect([at(20, 1), at(14, 0), at(13, 23)]).toEqual([true, true, false]);
});
