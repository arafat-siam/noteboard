import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { deletePage, loadPage, loadPages, setPageSize } from '../db/pages';
import { typedTextOf } from '../search/textIndex';
import { PAGE_WIDTH, type AddLink, type Notebook, type Page } from '../model/types';
import { addFormPage, addToForm, createFormNotebook, createLinkedNotebook, pageCount } from './formNotebooks';
import { FORMS, MAX_PROBLEMS, PAGE_BOTTOM } from './forms';
import { strokeBounds } from './geometry';
import { forReading } from './links';
import { plannerMonth } from './planner';
import { isPlannerLayout } from './selection';

const open = () => new NoteboardDB(`f-${crypto.randomUUID()}`);
const book = async (db: NoteboardDB, nb: Notebook) => (await db.items.get(nb.id)) as Notebook;
const linksOf = (page: Page) => page.strokes.flatMap((s) => (s.link?.kind === 'page' ? [s.link.pageId] : []));
const addLinkOf = (page: Page, what: AddLink['what']) => page.strokes.find((s) => s.link?.kind === 'add' && s.link.what === what)!.link as AddLink;
const textsOf = (page: Page) => page.strokes.map((s) => s.text?.content);
/** Every page link leads to a page of the notebook, and nothing is movable or outside its page. */
async function check(db: NoteboardDB, nb: Notebook) {
  const pages = (await loadPages(db, (await book(db, nb)).pageIds)) as Page[];
  const ids = new Set(pages.map((p) => p.id));
  for (const page of pages) {
    expect(page.strokes.length).toBeGreaterThan(3);
    expect(linksOf(page).every((id) => ids.has(id))).toBe(true);
    expect(page.strokes.every((s) => s.locked && isPlannerLayout(s))).toBe(true);
  }
  return pages;
}

describe('page templates', () => {
  it('stay inside the page', () => {
    for (const form of FORMS)
      for (const s of form.draw()) {
        const b = strokeBounds(s);
        expect(b.x, form.id).toBeGreaterThan(20);
        expect(b.x + b.width, form.id).toBeLessThan(PAGE_WIDTH - 20);
        expect(b.y + b.height, `${form.id} ${s.text?.content}`).toBeLessThan(PAGE_BOTTOM + 8);
      }
  });

  it('make a notebook, or a page after the one on screen', async () => {
    const db = open();
    const nb = await createFormNotebook(db, 'dotted', null);
    const first = nb.pageIds[0]!;
    await addFormPage(db, nb.id, 'worked');
    const id = await addFormPage(db, nb.id, 'week', first);
    const after = await book(db, nb);
    expect(after.pageIds).toHaveLength(3);
    expect(after.pageIds[1]).toBe(id);
    expect((await loadPage(db, first))!.template).toBe('dotted');
    expect((await loadPage(db, id!))!.template).toBe('blank');
  });
});

describe('linked notebooks', () => {
  it('are linked both ways and as long as announced', async () => {
    const db = open();
    for (const id of ['bank', 'formulas', 'course', 'exam'] as const) {
      const names = ['Limits', ' ', '2024', 'A very long name of a topic that can not fit on one line of the page'];
      const nb = await createLinkedNotebook(db, id, { name: '', names, problems: 3, parentId: null });
      const pages = await check(db, nb);
      expect(pages).toHaveLength(pageCount(id, names, 3));
      for (const page of pages.slice(1)) expect(linksOf(page)).toContain(pages[0]!.id === page.id ? '' : linksOf(page)[0]);
      // Not a monthly planner, however many links it has.
      expect(await plannerMonth(db, nb.pageIds[0]!)).toBeNull();
    }
  });

  it('adds problems: numbered on, linked with the one before, behind their type', async () => {
    const db = open();
    const nb = await createLinkedNotebook(db, 'bank', { name: 'Maths', names: ['Limits', 'Series'], problems: 2, parentId: null });
    const type = nb.pageIds[1]!;
    const link = addLinkOf((await loadPage(db, type))!, 'problem');
    const added = (await addToForm(db, type, link)) as { pageId: string };
    const after = await book(db, nb);
    expect(after.pageIds.indexOf(added.pageId)).toBe(4);
    expect(textsOf((await loadPage(db, type))!)).toContain('1.3');
    const page = (await loadPage(db, added.pageId))!;
    expect(textsOf(page)).toEqual(expect.arrayContaining(['Problem 1.3', 'Limits']));
    expect(linksOf(page)).toEqual(expect.arrayContaining([type, nb.pageIds[3]!]));
    expect(linksOf((await loadPage(db, nb.pageIds[3]!))!)).toContain(added.pageId);

    // The last problem was deleted: the next one still gets a new number and no dead link.
    await deletePage(db, nb.id, added.pageId);
    const next = (await addToForm(db, type, link)) as { pageId: string };
    expect(textsOf((await loadPage(db, next.pageId))!)).toContain('Problem 1.4');
    expect(linksOf((await loadPage(db, next.pageId))!)).not.toContain(added.pageId);
    for (let i = 4; i < MAX_PROBLEMS; i++) await addToForm(db, type, link);
    expect(await addToForm(db, type, link)).toBe('full');
  });

  it('adds types, topics and chapters, also when a name is a number', async () => {
    const db = open();
    for (const [id, what] of [['bank', 'type'], ['formulas', 'topic'], ['course', 'chapter']] as const) {
      const nb = await createLinkedNotebook(db, id, { name: 'N', names: ['2024'], problems: 1, parentId: null });
      const index = nb.pageIds[0]!;
      const before = nb.pageIds.length;
      const added = (await addToForm(db, index, { kind: 'add', what }, 'Vectors')) as { pageId: string };
      const pages = await check(db, nb);
      expect(pages).toHaveLength(before + (what === 'chapter' ? 5 : 1));
      expect(textsOf(pages[0]!)).toEqual(expect.arrayContaining(['2', 'Vectors']));
      expect(linksOf((await loadPage(db, added.pageId))!)).toContain(index);
    }
  });

  it('adds another empty page without the handwriting, and follows a changed page size', async () => {
    const db = open();
    const nb = await createLinkedNotebook(db, 'bank', { name: 'N', names: ['Limits'], problems: 1, parentId: null });
    const [, type, problem] = nb.pageIds as [string, string, string];
    const printed = (await loadPage(db, problem))!.strokes.length;
    await db.strokes.put({ id: 'ink', pageId: problem, tool: 'pen', color: '#000000', size: 2, hasPressure: true, createdAt: Date.now(), points: [100, 400, 0.5, 120, 420, 0.5] } as never);
    const copy = (await addToForm(db, problem, { kind: 'add', what: 'page' })) as { pageId: string };
    expect((await loadPage(db, copy.pageId))!.strokes).toHaveLength(printed);
    expect((await book(db, nb)).pageIds.indexOf(copy.pageId)).toBe(3);

    await setPageSize(db, [type], { width: PAGE_WIDTH / 2, height: 600 }, true);
    await addToForm(db, type, addLinkOf((await loadPage(db, type))!, 'problem'));
    const row = (await loadPage(db, type))!.strokes.find((s) => s.text?.content === '1.2')!;
    expect(strokeBounds(row).x).toBeLessThan(40);
  });

  it('exports leave the “+ Add” buttons out, and search finds names but not labels', async () => {
    const db = open();
    const nb = await createLinkedNotebook(db, 'bank', { name: 'N', names: ['Limits'], problems: 1, parentId: null });
    const type = (await loadPage(db, nb.pageIds[1]!))!;
    expect(forReading(type.strokes)).toHaveLength(type.strokes.length - 1);
    expect(typedTextOf(type.strokes)).toContain('Limits');
    expect(typedTextOf(type.strokes)).not.toContain('Method');
  });
});
