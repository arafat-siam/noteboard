import type { ID, LibraryItem, Notebook } from '../model/types';

/** The buttons above the library: `favorites`, `pdf`, `week`, or `tag:` with the name of a tag. */
export type Filter = 'favorites' | 'pdf' | 'week' | `tag:${string}`;
export interface FilterButton {
  filter: Filter;
  label: string;
}

/** Today and the six days before it, whole days. */
const weekStart = (now: number) => {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 6);
  return day.getTime();
};

export function fits(nb: Notebook, filter: Filter, withPdf: Set<ID>, now = Date.now()): boolean {
  if (filter === 'favorites') return !!nb.favorite;
  if (filter === 'pdf') return withPdf.has(nb.id);
  if (filter === 'week') return nb.updatedAt >= weekStart(now);
  return nb.tags.includes(filter.slice(4));
}

/**
 * The buttons worth showing: tags always, the others only when they would leave some notebooks
 * and not all of them. The one that is on stays as long as it shows something.
 */
export function filterButtons(items: LibraryItem[], tags: string[], withPdf: Set<ID>, on: Filter | null, now = Date.now()): FilterButton[] {
  const notebooks = items.filter((i): i is Notebook => i.kind === 'notebook');
  const all: FilterButton[] = [
    { filter: 'favorites', label: 'Favourites' },
    { filter: 'pdf', label: 'PDFs' },
    { filter: 'week', label: 'This week' },
    ...tags.map((t): FilterButton => ({ filter: `tag:${t}`, label: t })),
  ];
  return all.filter(({ filter }) => {
    const n = notebooks.filter((nb) => fits(nb, filter, withPdf, now)).length;
    return n > 0 && (n < notebooks.length || filter === on || filter.startsWith('tag:'));
  });
}
