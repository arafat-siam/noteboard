import type { NoteboardDB } from '../db/db';
import { createNotebookFromPages } from '../db/library';
import { addPage, applyStrokeChange, loadPage } from '../db/pages';
import { newId, PAGE_HEIGHT, PAGE_WIDTH, type AddLink, type ID, type Notebook, type Stroke } from '../model/types';
import {
  bankIndex,
  bankIndexRow,
  courseChapter,
  courseIndex,
  coursePage,
  examPapers,
  examSyllabus,
  formById,
  formulaIndex,
  formulaSheet,
  formulaTopic,
  MAX_CHAPTERS,
  MAX_EXAM_TOPICS,
  MAX_PROBLEMS,
  MAX_TOPICS,
  MAX_TYPES,
  nextProblem,
  problemPage,
  problemRow,
  SECTIONS,
  typePage,
  type FormId,
  type LinkedFormId,
} from './forms';
import { scaleStrokeXY } from './geometry';
import { isPlannerLayout } from './selection';

/** Making notebooks and pages from the templates in forms.ts, and adding to them later. */

const A4 = { width: PAGE_WIDTH, height: PAGE_HEIGHT };
/** Numbered topics made when no names were typed. */
const UNNAMED = 6;

export const MAX_NAMES: Record<LinkedFormId, number> = { bank: MAX_TYPES, formulas: MAX_TOPICS, course: MAX_CHAPTERS, exam: MAX_EXAM_TOPICS };

/** The typed names, one per line; numbered topics when there are none. */
function namesFor(id: LinkedFormId, names: string[]): string[] {
  const clean = names.map((n) => n.trim()).filter(Boolean).slice(0, MAX_NAMES[id]);
  return clean.length || id === 'exam' ? clean : Array.from({ length: UNNAMED }, () => '');
}
export function pageCount(id: LinkedFormId, names: string[], problems: number): number {
  const n = namesFor(id, names).length;
  return id === 'bank' ? 1 + n * (1 + problems) : id === 'formulas' ? 1 + n : id === 'course' ? 1 + n * SECTIONS.length : 2;
}

const everything = (db: NoteboardDB) => [db.items, db.pages, db.strokes, db.meta];

/** A notebook with one page of a single-page template. */
export async function createFormNotebook(db: NoteboardDB, formId: FormId, parentId: ID | null): Promise<Notebook> {
  const form = formById(formId);
  return db.transaction('rw', everything(db), async () => {
    const notebook = await createNotebookFromPages(db, form.name, parentId, [{ ...A4, template: form.paper }]);
    await applyStrokeChange(db, notebook.pageIds[0]!, form.draw(), []);
    return notebook;
  });
}

/** Adds a page of a single-page template after `afterPageId`. */
export async function addFormPage(db: NoteboardDB, notebookId: ID, formId: FormId, afterPageId?: ID): Promise<ID | undefined> {
  const form = formById(formId);
  return db.transaction('rw', everything(db), async () => {
    const id = await addPrinted(db, notebookId, afterPageId, form.draw());
    if (id) await db.pages.update(id, { template: form.paper });
    return id;
  });
}

/** A new A4 page with this layout. It takes over the paper colour of the page before it. */
async function addPrinted(db: NoteboardDB, notebookId: ID, afterPageId: ID | undefined, strokes: Stroke[]): Promise<ID | undefined> {
  const page = await addPage(db, notebookId, afterPageId);
  if (!page) return undefined;
  await db.pages.update(page.id, { ...A4, template: 'blank' });
  await applyStrokeChange(db, page.id, strokes, []);
  return page.id;
}

/** Makes a whole linked notebook. All or nothing: an interruption leaves no half-made notebook. */
export async function createLinkedNotebook(
  db: NoteboardDB,
  id: LinkedFormId,
  options: { name: string; names: string[]; problems: number; parentId: ID | null },
): Promise<Notebook> {
  const names = namesFor(id, options.names);
  const total = pageCount(id, options.names, options.problems);
  return db.transaction('rw', everything(db), async () => {
    const notebook = await createNotebookFromPages(db, options.name.trim() || formById(id).name, options.parentId, Array.from({ length: total }, () => ({ ...A4, template: 'blank' as const })));
    const ids = notebook.pageIds;
    const index = ids[0]!;
    const print = (pageId: ID, strokes: Stroke[]) => applyStrokeChange(db, pageId, strokes, []);
    if (id === 'bank') {
      const step = 1 + options.problems;
      await print(index, [...bankIndex(), ...names.flatMap((n, t) => bankIndexRow(t, n, ids[1 + t * step]!))]);
      for (const [t, n] of names.entries()) {
        const typeId = ids[1 + t * step]!;
        const own = ids.slice(2 + t * step, 1 + (t + 1) * step);
        await print(typeId, [...typePage(t, n, index), ...own.flatMap((p, q) => problemRow(t, q, p))]);
        for (const [q, p] of own.entries()) await print(p, [...problemPage(t, q, n, typeId, own[q - 1]), ...(own[q + 1] ? nextProblem(own[q + 1]!) : [])]);
      }
    } else if (id === 'formulas') {
      await print(index, [...formulaIndex(), ...names.flatMap((n, i) => formulaTopic(i, n, ids[1 + i]!))]);
      for (const [i, n] of names.entries()) await print(ids[1 + i]!, formulaSheet(i, n, index));
    } else if (id === 'course') {
      const sections = (c: number) => ids.slice(1 + c * SECTIONS.length, 1 + (c + 1) * SECTIONS.length);
      await print(index, [...courseIndex(), ...names.flatMap((n, c) => courseChapter(c, n, sections(c)))]);
      for (const [c, n] of names.entries()) for (const [k, p] of sections(c).entries()) await print(p, coursePage(c, k, n, index, sections(c)));
    } else {
      await print(index, examSyllabus(names, ids[1]!));
      await print(ids[1]!, examPapers(index));
    }
    return notebook;
  });
}

/** What "+ Add …" did: the page to open, or the list is full. */
export type Added = { pageId: ID } | 'full' | null;

/**
 * "+ Add problem / type / topic / chapter / page" on a template page: makes the new page, prints
 * its row on the page the button is on, and links both ways. Only adds, so it never touches ink.
 */
export async function addToForm(db: NoteboardDB, pageId: ID, link: AddLink, name = ''): Promise<Added> {
  return db.transaction('rw', everything(db), async () => {
    const page = await loadPage(db, pageId);
    const notebook = page && (await db.items.get(page.notebookId));
    if (!page || notebook?.kind !== 'notebook' || !notebook.pageIds.includes(pageId)) return null;
    const printed = page.strokes.filter((s) => s.locked && isPlannerLayout(s));

    if (link.what === 'page') {
      const copy = await addPage(db, notebook.id, pageId);
      if (!copy) return null;
      await applyStrokeChange(db, copy.id, printed.map((s) => ({ ...s, id: newId() })), []);
      return { pageId: copy.id };
    }

    // The rows are numbered: "4", or "2.4" for the fourth problem of type 2.
    const t = (link.n ?? 1) - 1;
    const row = link.what === 'problem' ? new RegExp(`^${t + 1}\\.(\\d+)$`) : /^(\d+)$/;
    const numbers = printed.filter((s) => s.text?.bold && s.text.size <= 18); // names are not bold, titles are larger
    const next = Math.max(0, ...numbers.map((s) => Number(row.exec(s.text?.content ?? '')?.[1] ?? 0)));
    const most = { problem: MAX_PROBLEMS, type: MAX_TYPES, topic: MAX_TOPICS, chapter: MAX_CHAPTERS }[link.what];
    if (next >= most) return 'full';

    // The page may have been made larger or smaller since: the new row follows its scale.
    const button = printed.find((s) => s.link?.kind === 'add' && s.link.what === link.what);
    const k = button?.text ? (button.points[3]! - button.points[0]!) / button.text.width : 1;
    const print = (strokes: Stroke[]) =>
      applyStrokeChange(db, pageId, Math.abs(k - 1) < 0.005 ? strokes : strokes.map((s) => ({ ...scaleStrokeXY(s, { x: 0, y: 0 }, k, k, s.id), createdAt: s.createdAt })), []);
    const clean = name.trim();

    if (link.what === 'problem') {
      // Behind the last problem of this type that is still in the notebook.
      const own = printed.filter((s) => s.link?.kind === 'page' && !s.text?.content).sort((a, b) => a.points[1]! - b.points[1]!).map((s) => (s.link as { pageId: ID }).pageId);
      const order = notebook.pageIds;
      const last = own.reduce((best, id) => (order.indexOf(id) > order.indexOf(best) ? id : best), pageId);
      const previous = own[own.length - 1];
      const hasPrevious = previous !== undefined && order.includes(previous);
      const id = await addPrinted(db, notebook.id, last, problemPage(t, next, link.name ?? '', pageId, hasPrevious ? previous : undefined));
      if (!id) return null;
      if (hasPrevious) await applyStrokeChange(db, previous, nextProblem(id), []);
      await print(problemRow(t, next, id));
      return { pageId: id };
    }
    const end = notebook.pageIds[notebook.pageIds.length - 1];
    if (link.what === 'chapter') {
      const ids: ID[] = [];
      for (let i = 0; i < SECTIONS.length; i++) {
        const id = await addPrinted(db, notebook.id, ids[i - 1] ?? end, []);
        if (!id) return null;
        ids.push(id);
      }
      for (const [i, id] of ids.entries()) await applyStrokeChange(db, id, coursePage(next, i, clean, pageId, ids), []);
      await print(courseChapter(next, clean, ids));
      return { pageId: ids[0]! };
    }
    const id = await addPrinted(db, notebook.id, end, link.what === 'type' ? typePage(next, clean, pageId) : formulaSheet(next, clean, pageId));
    if (!id) return null;
    await print(link.what === 'type' ? bankIndexRow(next, clean, id) : formulaTopic(next, clean, id));
    return { pageId: id };
  });
}
