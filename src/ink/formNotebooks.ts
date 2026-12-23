import type { NoteboardDB } from '../db/db';
import { createNotebookFromPages, setNotebookSettings } from '../db/library';
import { addPage, applyStrokeChange, deletePages, loadPage, loadPages } from '../db/pages';
import { newId, PAGE_HEIGHT, PAGE_WIDTH, type AddLink, type FormHeading, type ID, type Notebook, type Page, type Stroke } from '../model/types';
import {
  addProblemLink,
  bankIndex,
  bankIndexRow,
  courseChapter,
  courseHead,
  courseIndex,
  coursePage,
  examPapers,
  examSyllabus,
  formById,
  formulaHead,
  formulaIndex,
  formulaSheet,
  formulaTopic,
  MAX_CHAPTERS,
  MAX_EXAM_TOPICS,
  MAX_TOPICS,
  MAX_TYPES,
  nextProblem,
  previousProblem,
  problemHead,
  problemPage,
  problemRow,
  SECTIONS,
  typeHead,
  typePage,
  type FormId,
  type LinkedFormId,
} from './forms';
import { atScale, changeHeadings, filledRows, headingKind, isPrinted, layoutScale, listOf, maxRows, moveRow, renumbered, rowName, rowsOf, titleOf, withHeadings, type FormRow } from './formEdit';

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
  const page = await addPage(db, notebookId, afterPageId, true);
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

    if (link.what === 'page') {
      const copy = await addPage(db, notebook.id, pageId, true);
      if (!copy) return null;
      await applyStrokeChange(db, copy.id, page.strokes.filter(isPrinted).map((s) => ({ ...s, id: newId() })), []);
      return { pageId: copy.id };
    }

    // The first free row: behind the last one, or where one was deleted.
    const rows = rowsOf(page.strokes);
    const list = listOf(page.strokes);
    if (list?.kind !== link.what) return null;
    let next = 0;
    while (rows.some((r) => r.index === next)) next++;
    if (next >= maxRows(link.what)) return 'full';
    const t = list.type;
    const order = notebook.pageIds;
    const alive = (row: FormRow) => row.pageIds.filter((id) => order.includes(id));
    const before = [...rows].reverse().find((r) => r.index < next && alive(r).length);
    const after = rows.find((r) => r.index > next && alive(r).length);
    /** New pages go in front of the pages of the next row, otherwise to the end. */
    const behind = after ? order[Math.max(0, Math.min(...alive(after).map((id) => order.indexOf(id))) - 1)] : order[order.length - 1];
    const print = (strokes: Stroke[]) => applyStrokeChange(db, pageId, atScale(strokes, layoutScale(page.strokes)), []);
    const chosen = (strokes: Stroke[]) => withHeadings(strokes, notebook.formHeadings);
    const clean = name.trim();

    if (link.what === 'problem') {
      // Behind the last problem of this type that is still in the notebook.
      const last = rows.flatMap(alive).reduce((best, id) => (order.indexOf(id) > order.indexOf(best) ? id : best), pageId);
      const [previous] = before ? alive(before) : [];
      const [following] = after ? alive(after) : [];
      const strokes = [...problemPage(t, next, link.name ?? '', pageId, previous), ...(following ? nextProblem(following) : [])];
      const id = await addPrinted(db, notebook.id, after ? behind : last, chosen(strokes));
      if (!id) return null;
      if (previous) await reprint(db, previous, isNext, nextProblem(id));
      if (following) await reprint(db, following, isPrevious, previousProblem(id));
      await print(problemRow(t, next, id));
      return { pageId: id };
    }
    if (link.what === 'chapter') {
      const ids: ID[] = [];
      for (let i = 0; i < SECTIONS.length; i++) {
        const id = await addPrinted(db, notebook.id, ids[i - 1] ?? behind, []);
        if (!id) return null;
        ids.push(id);
      }
      for (const [i, id] of ids.entries()) await applyStrokeChange(db, id, chosen(coursePage(next, i, clean, pageId, ids)), []);
      await print(courseChapter(next, clean, ids));
      return { pageId: ids[0]! };
    }
    const id = await addPrinted(db, notebook.id, behind, chosen(link.what === 'type' ? typePage(next, clean, pageId) : formulaSheet(next, clean, pageId)));
    if (!id) return null;
    await print(link.what === 'type' ? bankIndexRow(next, clean, id) : formulaTopic(next, clean, id));
    return { pageId: id };
  });
}

// ---- Changing what is there -----------------------------------------------------------------

const isNext = (s: Stroke) => s.text?.content === 'Next problem ›';
const isPrevious = (s: Stroke) => s.text?.content === '‹ Previous problem';

/** Replaces printed items of a page. */
async function reprint(db: NoteboardDB, pageId: ID, which: (s: Stroke) => boolean, strokes: Stroke[]): Promise<void> {
  const page = await loadPage(db, pageId);
  if (!page) return;
  const old = page.strokes.filter((s) => isPrinted(s) && which(s)).map((s) => s.id);
  if (old.length || strokes.length) await applyStrokeChange(db, pageId, atScale(strokes, layoutScale(page.strokes)), old);
}

const opens = (page: Page, ids: Set<ID>) => page.strokes.some((s) => isPrinted(s) && s.link?.kind === 'page' && ids.has(s.link.pageId));

/**
 * The pages that belong to a row: those it opens, the problems of a type, and copies made with
 * "+ Add page". Pages that the user put in between, and copies of the list itself, are not.
 */
function pagesOf(row: FormRow, rows: FormRow[], listId: ID, pages: Page[]): Page[] {
  const own = new Set(row.pageIds);
  const others = new Set(rows.filter((r) => r.index !== row.index).flatMap((r) => r.pageIds));
  const mine = (p: Page) => p.id !== listId && !others.has(p.id) && listOf(p.strokes)?.kind !== row.kind;
  if (row.kind === 'chapter' || row.kind === 'type') return pages.filter((p) => mine(p) && (own.has(p.id) || opens(p, own)));
  const out: Page[] = [];
  for (const [i, page] of pages.entries()) {
    if (!own.has(page.id)) continue;
    out.push(page);
    // Copies of a problem or formula sheet follow it, with the same title.
    for (const copy of pages.slice(i + 1)) {
      if (!mine(copy) || titleOf(copy.strokes) !== titleOf(page.strokes) || !opens(copy, new Set([listId]))) break;
      out.push(copy);
    }
  }
  return out;
}

async function readRow(db: NoteboardDB, pageId: ID, index: number) {
  const page = await loadPage(db, pageId);
  const notebook = page && (await db.items.get(page.notebookId));
  if (!page || notebook?.kind !== 'notebook' || !notebook.pageIds.includes(pageId)) return null;
  const rows = rowsOf(page.strokes);
  const row = rows.find((r) => r.index === index);
  if (!row) return null;
  const all = row.kind === 'exam' ? [] : (await loadPages(db, notebook.pageIds)).filter((p): p is Page => !!p);
  return { page, notebook, rows, row, all, pages: pagesOf(row, rows, pageId, all) };
}

export interface RowContent {
  row: FormRow;
  pages: number;
  /** Pages with something on them. */
  written: number;
  /** Pages that are not on this device yet, so it cannot tell. */
  unknown: number;
  /** Rows after it get a new number. */
  later: boolean;
}
/** What deleting a row would delete. */
export async function rowContent(db: NoteboardDB, pageId: ID, index: number): Promise<RowContent | null> {
  const found = await readRow(db, pageId, index);
  if (!found) return null;
  const { row, pages, notebook, all } = found;
  const unknown = row.pageIds.filter((id) => notebook.pageIds.includes(id) && !all.some((p) => p.id === id)).length;
  const written = pages.filter((p) => !!p.background || p.strokes.some((s) => !isPrinted(s))).length;
  return { row, pages: pages.length + unknown, written, unknown, later: filledRows(found.page.strokes).some((r) => r.index > index) };
}

/** Moves rows to new places: `to` gives the new place of each (from 0). Their pages show the new numbers. */
async function moveRows(db: NoteboardDB, pageId: ID, to: (row: FormRow, position: number) => number): Promise<void> {
  const page = await loadPage(db, pageId);
  const notebook = page && (await db.items.get(page.notebookId));
  if (!page || notebook?.kind !== 'notebook') return;
  const rows = rowsOf(page.strokes);
  const moving = filledRows(page.strokes).map((row, i) => ({ row, to: to(row, i) })).filter((m) => m.to !== m.row.index);
  if (!moving.length) return;
  const k = layoutScale(page.strokes);
  const changes = moving.map((m) => moveRow(m.row, m.to, k));
  await applyStrokeChange(db, pageId, changes.flatMap((c) => c.added), changes.flatMap((c) => c.removedIds));
  if (moving[0]!.row.kind === 'exam') return;
  const type = listOf(page.strokes)!.type;
  const all = (await loadPages(db, notebook.pageIds)).filter((p): p is Page => !!p);
  for (const m of moving) {
    for (const p of pagesOf(m.row, rows, pageId, all)) {
      const { added, removedIds } = renumbered(p.strokes, m.row.kind, m.row.index, m.to, type);
      if (added.length) await applyStrokeChange(db, p.id, added, removedIds);
    }
  }
}

/** Closes the empty places between the rows and numbers them 1, 2, 3 … */
export const closeGaps = (db: NoteboardDB, pageId: ID) => db.transaction('rw', everything(db), () => moveRows(db, pageId, (_, position) => position));

/** Deletes a row with its pages and what is written in the row. The rows after it move up and get new numbers. */
export async function deleteFormRow(db: NoteboardDB, pageId: ID, index: number): Promise<boolean> {
  return db.transaction('rw', everything(db), async () => {
    const found = await readRow(db, pageId, index);
    if (!found) return false;
    const { row, rows, pages, notebook, all } = found;
    const gone = new Set([...row.pageIds, ...pages.map((p) => p.id)]);
    if (gone.size) await deletePages(db, notebook.id, [...gone]);
    await applyStrokeChange(db, pageId, [], [...row.printed, ...row.ink].map((s) => s.id));
    if (row.kind === 'problem') {
      // The problems before and after it lead to each other now.
      const alive = (r: FormRow) => r.pageIds.find((id) => notebook.pageIds.includes(id) && !gone.has(id));
      const previous = rows.filter((r) => r.index < index).map(alive).filter(Boolean).pop();
      const following = rows.filter((r) => r.index > index).map(alive).find(Boolean);
      const dead = (s: Stroke) => s.link?.kind === 'page' && gone.has(s.link.pageId);
      for (const p of all) {
        if (gone.has(p.id) || p.id === pageId) continue;
        if (p.strokes.some((s) => dead(s) && isNext(s))) await reprint(db, p.id, isNext, following ? nextProblem(following) : []);
        if (p.strokes.some((s) => dead(s) && isPrevious(s))) await reprint(db, p.id, isPrevious, previous ? previousProblem(previous) : []);
      }
    }
    // In a syllabus, places that were left empty on purpose stay.
    await moveRows(db, pageId, (r, position) => (r.kind !== 'exam' ? position : r.index > index ? r.index - 1 : r.index));
    return true;
  });
}

/** Gives a type, topic or chapter a new name: in the list and on top of its pages. */
export async function renameFormRow(db: NoteboardDB, pageId: ID, index: number, newName: string): Promise<boolean> {
  const name = newName.trim();
  if (!name) return false;
  return db.transaction('rw', everything(db), async () => {
    const found = await readRow(db, pageId, index);
    if (!found || found.row.kind === 'problem') return false;
    const { row, page, pages } = found;
    const old = row.printed.filter((s) => s.text?.content && !s.text.bold && !s.link).map((s) => s.id);
    await applyStrokeChange(db, pageId, atScale(rowName(row.kind, index, name), layoutScale(page.strokes)), old);
    for (const p of pages) {
      const title = titleOf(p.strokes);
      const isType = listOf(p.strokes)?.kind === 'problem';
      const head =
        row.kind === 'chapter' ? courseHead(index, title, name)
        : row.kind === 'topic' ? formulaHead(index, name)
        : isType ? typeHead(index, name)
        : problemHead(index, Number(/\.(\d+)$/.exec(title)?.[1] ?? 1) - 1, name);
      const k = layoutScale(p.strokes);
      // The title and the small text above it; the line below them stays.
      const inHead = (s: Stroke) => !!s.text?.content && !s.link && s.points[1]! / k < 100 && s.points[0]! / k < 60;
      await reprint(db, p.id, inHead, head.filter((s) => s.text));
      if (isType) await reprint(db, p.id, (s) => s.link?.kind === 'add' && s.link.what === 'problem', [addProblemLink(index, name)]);
    }
    return true;
  });
}

/**
 * Gives all pages of this kind in the notebook these headings, also those added later. Returns how
 * many pages had no free place for one of them. `except`: the page that has them already.
 */
export async function shareHeadings(db: NoteboardDB, notebookId: ID, key: string, headings: FormHeading[], except: ID): Promise<number> {
  return db.transaction('rw', everything(db), async () => {
    const notebook = await db.items.get(notebookId);
    if (notebook?.kind !== 'notebook') return 0;
    let full = 0;
    for (const page of await loadPages(db, notebook.pageIds)) {
      if (!page || page.id === except) continue;
      const kind = headingKind(page.strokes);
      if (kind?.key !== key) continue;
      const { added, removedIds, skipped } = changeHeadings(page.strokes, kind, headings);
      if (added.length || removedIds.length) await applyStrokeChange(db, page.id, added, removedIds);
      if (skipped) full++;
    }
    await setNotebookSettings(db, notebookId, { formHeadings: { ...notebook.formHeadings, [key]: headings } });
    return full;
  });
}
