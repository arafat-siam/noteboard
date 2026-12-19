import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { applyStrokeChange, loadPage, loadPages, setPageSize } from '../db/pages';
import { mergeLibrary } from '../sync/merge';
import { PAGE_WIDTH, type AddLink, type Notebook, type Page, type Stroke } from '../model/types';
import { changeHeadings, hasGaps, headingKind, isPrinted, readHeadings, rowAt, rowsOf } from './formEdit';
import { addToForm, createLinkedNotebook, closeGaps, deleteFormRow, renameFormRow, rowContent, shareHeadings } from './formNotebooks';
import { coursePage, FORMS, type LinkedFormId } from './forms';
import { strokeBounds } from './geometry';

const open = () => new NoteboardDB(`e-${crypto.randomUUID()}`);
const book = async (db: NoteboardDB, nb: Notebook) => (await db.items.get(nb.id)) as Notebook;
const pagesIn = async (db: NoteboardDB, nb: Notebook) => (await loadPages(db, (await book(db, nb)).pageIds)) as Page[];
const make = (db: NoteboardDB, id: LinkedFormId, names: string[], problems = 2) => createLinkedNotebook(db, id, { name: 'N', names, problems, parentId: null });
const texts = (page: Page) => page.strokes.flatMap((s) => (s.text?.content ? [s.text.content] : []));
const links = (page: Page) => page.strokes.flatMap((s) => (s.link?.kind === 'page' ? [s.link.pageId] : []));
const ink = (id: string, x: number, y: number): Stroke => ({ id, tool: 'pen', color: '#000000', size: 2, hasPressure: true, createdAt: Date.now(), points: [x, y, 0.5, x + 60, y + 8, 0.5] });
const write = (db: NoteboardDB, pageId: string, x: number, y: number, id = crypto.randomUUID()) => applyStrokeChange(db, pageId, [ink(id, x, y)], []).then(() => id);
/** No link on any page leads to a page that is gone. */
async function noDeadLinks(db: NoteboardDB, nb: Notebook) {
  const pages = await pagesIn(db, nb);
  const ids = new Set(pages.map((p) => p.id));
  for (const p of pages) expect(links(p).filter((id) => !ids.has(id)), texts(p).join(' ')).toEqual([]);
  return pages;
}

describe('rows of template pages', () => {
  it('are found for all lists, with their names and pages', async () => {
    const db = open();
    for (const [id, pages] of [['bank', 1], ['formulas', 1], ['course', 5], ['exam', 0]] as const) {
      const nb = await make(db, id, ['Limits', '2024', 'Series']);
      const rows = rowsOf((await loadPage(db, nb.pageIds[0]!))!.strokes);
      expect(rows.filter((r) => r.name).map((r) => r.name)).toEqual(['Limits', '2024', 'Series']);
      expect(rows.slice(0, 3).every((r) => r.pageIds.length === pages)).toBe(true);
    }
    const bank = await make(db, 'bank', ['Limits'], 3);
    const list = (await loadPage(db, bank.pageIds[1]!))!.strokes;
    expect(rowsOf(list).map((r) => r.title)).toEqual(['Problem 1.1', 'Problem 1.2', 'Problem 1.3']);
    expect(rowAt(list, { x: 300, y: 372 + 44 + 20 })?.title).toBe('Problem 1.2');
    expect(rowAt(list, { x: 300, y: 372 + 44 * 3 + 20 })).toBeUndefined();
  });

  it('deleting a chapter takes its pages, copies and writing, and nothing else', async () => {
    const db = open();
    const nb = await make(db, 'course', ['A', 'B', 'C']);
    const [index, ...rest] = nb.pageIds as [string, ...string[]];
    const b = rest.slice(5, 10);
    const copy = (await addToForm(db, b[0]!, { kind: 'add', what: 'page' })) as { pageId: string };
    await write(db, b[1]!, 100, 400);
    const inRow = await write(db, index, 400, 136 + 94 + 30);
    const other = await write(db, index, 400, 136 + 30);
    const later = await write(db, index, 410, 136 + 2 * 94 + 30);
    const onC = await write(db, rest[10]!, 100, 400);
    expect(await rowContent(db, index, 1)).toMatchObject({ pages: 6, written: 1, unknown: 0, later: true, row: { name: 'B', title: 'Chapter 2' } });
    expect(await deleteFormRow(db, index, 1)).toBe(true);
    const pages = await noDeadLinks(db, nb);
    expect(pages.map((p) => p.id)).toEqual([index, ...rest.slice(0, 5), ...rest.slice(10)]);
    expect(pages.some((p) => p.id === copy.pageId)).toBe(false);
    const ids = pages[0]!.strokes.map((s) => s.id);
    expect(ids).not.toContain(inRow);
    expect(ids).toContain(other);
    // The chapter after it moves up with the writing in its row, and its pages show the new number.
    const left = rowsOf(pages[0]!.strokes);
    expect(left.map((r) => `${r.title} ${r.name}`)).toEqual(['Chapter 1 A', 'Chapter 2 C']);
    expect(left[1]!.pageIds).toEqual(rest.slice(10));
    expect(ids).not.toContain(later);
    expect(left[1]!.ink[0]!.points.slice(0, 2)).toEqual([410, 136 + 94 + 30]);
    for (const p of pages.slice(6)) expect(texts(p)).toContain('Chapter 2: C');
    expect(pages[6]!.strokes.map((s) => s.id)).toContain(onC);

    // A gap from before: the next chapter takes the free place, in the list and among the pages.
    const gap = rowsOf(pages[0]!.strokes)[0]!;
    await applyStrokeChange(db, index, [], [...gap.printed, ...gap.ink].map((s) => s.id));
    expect(hasGaps((await loadPage(db, index))!.strokes)).toBe(true);
    const added = (await addToForm(db, index, { kind: 'add', what: 'chapter' }, 'New')) as { pageId: string };
    const after = await noDeadLinks(db, nb);
    expect(after.findIndex((p) => p.id === added.pageId)).toBe(6);
    expect(rowsOf(after[0]!.strokes).map((r) => r.name)).toEqual(['New', 'C']);
    expect(texts(after[6]!)).toContain('Chapter 1: New');
  });

  it('a row whose pages are already gone can be deleted', async () => {
    const db = open();
    const nb = await make(db, 'formulas', ['A', 'B']);
    const { deletePage } = await import('../db/pages');
    await deletePage(db, nb.id, nb.pageIds[1]!);
    expect(await rowContent(db, nb.pageIds[0]!, 0)).toMatchObject({ pages: 0, unknown: 0 });
    expect(await deleteFormRow(db, nb.pageIds[0]!, 0)).toBe(true);
    const pages = await noDeadLinks(db, nb);
    expect(pages).toHaveLength(2);
  });

  it('deleting and adding problems keeps "previous" and "next" right', async () => {
    const db = open();
    const nb = await make(db, 'bank', ['Limits', 'Series'], 3);
    const [, type, p1, p2, p3, type2] = nb.pageIds as string[];
    await deleteFormRow(db, type!, 1);
    await noDeadLinks(db, nb);
    expect(links((await loadPage(db, p1!))!)).toContain(p3);
    expect(links((await loadPage(db, p3!))!)).toContain(p1);
    expect((await book(db, nb)).pageIds).not.toContain(p2);
    const link = (await loadPage(db, type!))!.strokes.find((s) => s.link?.kind === 'add')!.link as AddLink;
    const { pageId } = (await addToForm(db, type!, link)) as { pageId: string };
    const pages = await noDeadLinks(db, nb);
    expect(pages.map((p) => p.id).slice(1, 6)).toEqual([type, p1, p3, pageId, type2]);
    expect(texts(pages[3]!)).toContain('Problem 1.2');
    expect(texts(pages[4]!)).toContain('Problem 1.3');
    expect(links((await loadPage(db, p3!))!)).toEqual(expect.arrayContaining([p1, pageId]));
    expect(links((await loadPage(db, pageId))!)).toContain(p3);
    // The first and the last one leave no link behind, and a type takes all its problems.
    await deleteFormRow(db, type!, 0);
    await deleteFormRow(db, type!, 1);
    await noDeadLinks(db, nb);
    await deleteFormRow(db, nb.pageIds[0]!, 0);
    expect((await noDeadLinks(db, nb)).map((p) => p.id)).toEqual([nb.pageIds[0], ...nb.pageIds.slice(5)]);
  });

  it('closes gaps and renumbers types with their problems, topics and syllabus rows', async () => {
    const db = open();
    const bank = await make(db, 'bank', ['Limits', 'Middle', 'Series'], 2);
    const index = bank.pageIds[0]!;
    await deleteFormRow(db, index, 0);
    const pages = await noDeadLinks(db, bank);
    expect(rowsOf(pages[0]!.strokes).map((r) => `${r.title} ${r.name}`)).toEqual(['Type 1 Middle', 'Type 2 Series']);
    expect(rowsOf(pages[4]!.strokes).map((r) => r.title)).toEqual(['Problem 2.1', 'Problem 2.2']);
    expect(texts(pages[2]!)).toEqual(expect.arrayContaining(['Problem 1.1', 'Middle']));
    expect(texts(pages[5]!)).toContain('Problem 2.1');
    const link = pages[4]!.strokes.find((s) => s.link?.kind === 'add')!.link as AddLink;
    expect(link).toMatchObject({ n: 2, name: 'Series' });
    const { pageId } = (await addToForm(db, pages[4]!.id, link)) as { pageId: string };
    expect(texts((await loadPage(db, pageId))!)).toContain('Problem 2.3');

    const book1 = await make(db, 'formulas', ['A', 'B', 'C']);
    const list = (await loadPage(db, book1.pageIds[0]!))!.strokes;
    await applyStrokeChange(db, book1.pageIds[0]!, [], rowsOf(list)[0]!.printed.map((s) => s.id));
    await closeGaps(db, book1.pageIds[0]!);
    const closed = (await loadPage(db, book1.pageIds[0]!))!.strokes;
    expect(rowsOf(closed).map((r) => `${r.title} ${r.name}`)).toEqual(['Topic 1 B', 'Topic 2 C']);
    expect(closed.filter(isPrinted)).toHaveLength(list.length - rowsOf(list)[0]!.printed.length);
    expect(hasGaps(closed)).toBe(false);

    const exam = await make(db, 'exam', ['A', 'B', 'C']);
    await write(db, exam.pageIds[0]!, 420, 206 + 2 * 43 + 15);
    await deleteFormRow(db, exam.pageIds[0]!, 0);
    const rows = rowsOf((await loadPage(db, exam.pageIds[0]!))!.strokes);
    expect(rows.slice(0, 3).map((r) => [r.name, r.ink.length])).toEqual([['B', 0], ['C', 1], ['', 0]]);
  });

  it('renames a row and the pages it leads to', async () => {
    const db = open();
    for (const id of ['bank', 'formulas', 'course', 'exam'] as const) {
      const nb = await make(db, id, ['Limits', 'Series']);
      const index = nb.pageIds[0]!;
      const before = (await pagesIn(db, nb)).map((p) => p.strokes.length);
      expect(await renameFormRow(db, index, 0, 'Sequences')).toBe(true);
      const pages = await noDeadLinks(db, nb);
      expect(pages.map((p) => p.strokes.length)).toEqual(before);
      expect(pages.flatMap(texts).filter((t) => t.includes('Limits'))).toEqual([]);
      expect(pages.flatMap(texts).filter((t) => t.includes('Sequences'))).toHaveLength({ bank: 4, formulas: 2, course: 6, exam: 1 }[id]);
      expect(pages.flatMap((p) => p.strokes).every(isPrinted)).toBe(true);
    }
  });

  it('works on a page whose size was changed', async () => {
    const db = open();
    const nb = await make(db, 'formulas', ['A', 'B', 'C']);
    const index = nb.pageIds[0]!;
    await setPageSize(db, [index], { width: PAGE_WIDTH / 2, height: 600 }, true);
    await renameFormRow(db, index, 2, 'Third');
    await deleteFormRow(db, index, 1);
    const page = (await loadPage(db, index))!;
    expect(rowsOf(page.strokes).map((r) => r.name)).toEqual(['A', 'Third']);
    expect(hasGaps(page.strokes)).toBe(false);
    expect(strokeBounds(page.strokes.find((s) => s.text?.content === 'Third')!).x).toBeCloseTo((48 + 358) / 2, -1); // moved up to the second place
  });
});

describe('headings of template pages', () => {
  const concepts = () => coursePage(0, 0, 'A', 'i', ['a', 'b', 'c', 'd', 'e']);
  const apply = (strokes: Stroke[], wanted: Parameters<typeof changeHeadings>[2]) => {
    const change = changeHeadings(strokes, headingKind(strokes)!, wanted);
    return { ...change, strokes: [...strokes.filter((s) => !change.removedIds.includes(s.id)), ...change.added] };
  };
  const ruled = (strokes: Stroke[]) => strokes.filter((s) => s.points.length === 6 && s.points[1]! > 160).map((s) => s.points[1]!).sort((a, b) => a - b);

  it('change nothing when nothing is changed, on every page that has some', () => {
    const pages = [...FORMS.filter((f) => !f.linked).map((f) => f.draw()), ...[0, 1, 2, 3, 4].map((k) => coursePage(0, k, 'A', 'i', ['a', 'b', 'c', 'd', 'e']))];
    let some = 0;
    for (const page of pages) {
      const kind = headingKind(page);
      if (!kind) continue;
      some++;
      expect(changeHeadings(page, kind, readHeadings(page)), kind.key).toMatchObject({ added: [], removedIds: [], skipped: 0 });
    }
    expect(some).toBeGreaterThan(8);
  });

  it('are switched off, with lines in their place, and on again', () => {
    const page = concepts();
    const all = readHeadings(page);
    expect(all.map((h) => h.text)).toEqual(['Main ideas', 'Definitions', 'Questions to ask']);
    const off = apply(page, all.slice(0, 1));
    expect(readHeadings(off.strokes).map((h) => h.text)).toEqual(['Main ideas']);
    const ys = ruled(off.strokes);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeLessThan(35);
    const on = apply(off.strokes, all);
    expect(ruled(on.strokes)).toEqual(ruled(page));
    expect(readHeadings(on.strokes)).toHaveLength(3);
  });

  it('can be renamed and added, never over writing', () => {
    const page = concepts();
    const [main, definitions, questions] = readHeadings(page) as [never, never, never];
    const renamed = apply(page, [main, { ...(definitions as object), text: 'Theorems' } as never, questions]);
    expect(renamed.added).toHaveLength(1);
    expect(readHeadings(renamed.strokes)[1]).toMatchObject({ text: 'Theorems', y: 622 });
    // A new one takes the place of one that was switched off.
    expect(apply(page, [main, questions, { text: 'Theorems' }]).headings[1]).toMatchObject({ text: 'Theorems', y: 622 });
    // All places taken: the middle of the largest empty space; with writing there, another one.
    const added = apply(page, [main, definitions, questions, { text: 'Extra' }]);
    const extra = added.headings.find((h) => h.text === 'Extra')!;
    expect(extra.y).toBeGreaterThan(300);
    expect(extra.y).toBeLessThan(500);
    const y = ruled(added.strokes);
    expect(y.every((v) => Math.abs(v - extra.y) > 23)).toBe(true);
    const elsewhere = apply([...page, ink('w', 100, extra.y - 10)], [main, definitions, questions, { text: 'Extra' }]);
    expect(Math.abs(elsewhere.headings.find((h) => h.text === 'Extra')!.y - extra.y)).toBeGreaterThan(15);
    // No room at all.
    const filled = [...page, ...Array.from({ length: 30 }, (_, i) => ink(`f${i}`, 100, 180 + i * 30))];
    expect(apply(filled, [main, definitions, questions, { text: 'Extra' }])).toMatchObject({ skipped: 1, added: [], removedIds: [] });
  });

  it('are shared with all chapters, also later ones, and no writing is changed', async () => {
    const db = open();
    const nb = await make(db, 'course', ['A', 'B']);
    const [index, first] = nb.pageIds as [string, string];
    const second = nb.pageIds[6]!;
    const note = await write(db, second, 100, 610);
    const page = (await loadPage(db, first))!;
    const change = changeHeadings(page.strokes, headingKind(page.strokes)!, [...readHeadings(page.strokes).slice(0, 1), { text: 'Theorems' }]);
    await applyStrokeChange(db, first, change.added, change.removedIds);
    expect(await shareHeadings(db, nb.id, 'course:0', change.headings, first)).toBe(0);
    const other = (await loadPage(db, second))!;
    expect(other.strokes.map((s) => s.id)).toContain(note);
    expect(readHeadings(other.strokes).map((h) => h.text)).toEqual(['Main ideas', 'Theorems']);
    expect(readHeadings((await loadPage(db, nb.pageIds[7]!))!.strokes)).toEqual([]);
    const added = (await addToForm(db, index, { kind: 'add', what: 'chapter' }, 'C')) as { pageId: string };
    expect(readHeadings((await loadPage(db, added.pageId))!.strokes).map((h) => h.text)).toEqual(['Main ideas', 'Theorems']);
    // The choice reaches other devices with the notebook.
    const saved = await book(db, nb);
    const { merged } = mergeLibrary([nb], [saved]);
    expect((merged[0] as Notebook).formHeadings).toEqual({ 'course:0': change.headings });
  });
});
