import { layoutScale, atScale, isPrinted } from '../ink/formEdit';
import { paperOf } from '../ink/paper';
import {
  CLASS_HEIGHT,
  CLASS_WIDTH,
  classPaper,
  classPrint,
  designFiles,
  firstPageOf,
  firstPageTexts,
  headTexts,
  isClassPage,
  newClassPage,
  readClass,
  roleOf,
  standardDesign,
  titleText,
  type ClassDesign,
  type ClassLesson,
  type ClassPageType,
  type ClassTexts,
} from '../ink/videoClass';
import type { ID, Notebook, Page, Stroke } from '../model/types';
import { putEntry, readCollections } from './collections';
import { mainDb, type NoteboardDB } from './db';
import { createNotebookFromPages, setNotebookSettings } from './library';
import { addPage, applyStrokeChange, loadPage, loadPages } from './pages';
import { bringFiles } from './savedInk';

/** Video classes: the design that is kept from class to class, and making and changing their pages. */

const CLASS_ID = 'mine';
const SIZE = { width: CLASS_WIDTH, height: CLASS_HEIGHT };
const everything = (db: NoteboardDB) => [db.items, db.pages, db.strokes, db.meta];

/** The user's design (or the standard one) and the number of the next class. */
export async function readClassDesign(from: NoteboardDB = mainDb): Promise<{ design: ClassDesign; number: string }> {
  const saved = (await readCollections(from)).classes.items.find((c) => c.id === CLASS_ID);
  return saved?.design.pages?.length ? { design: { ...standardDesign(), ...saved.design }, number: saved.number } : { design: standardDesign(), number: '1' };
}
export const saveClassDesign = (design: ClassDesign, number: string, db: NoteboardDB = mainDb): Promise<void> => putEntry('classes', { id: CLASS_ID, design, number, uses: designFiles(design) }, db);
/** With the hidden notes open, the pictures of the design come along into their own database. */
export const bringClassFiles = (design: ClassDesign, to: NoteboardDB, from: NoteboardDB = mainDb) => bringFiles({ uses: designFiles(design) }, to, from);

/** "5" → "6"; what is not a number stays. */
export const nextClass = (number: string) => (/^\d+$/.test(number) ? String(Number(number) + 1) : number);

/** Makes the notebook of a class. All or nothing. */
export async function createClass(db: NoteboardDB, design: ClassDesign, lesson: ClassLesson, parentId: ID | null): Promise<Notebook> {
  return db.transaction('rw', everything(db), async () => {
    const name = `Class ${lesson.number || '1'}: ${lesson.topic.trim() || 'Untitled'}`;
    const notebook = await createNotebookFromPages(db, name, parentId, design.pages.map(() => ({ ...SIZE, template: 'blank' as const })), design.accent);
    for (const [i, p] of design.pages.entries()) {
      const id = notebook.pageIds[i]!;
      const { paper, strokes } = classPaper(p, design);
      if (paper !== '#ffffff') await db.pages.update(id, { paper });
      await applyStrokeChange(db, id, [...strokes, ...classPrint(p, design, lesson)], []);
    }
    const back = classPaper(newClassPage('empty'), design).paper;
    await setNotebookSettings(db, notebook.id, { pageTheme: 'light', pageSize: SIZE, cover: true, ...(back !== '#ffffff' && { paper: back }) });
    return notebook;
  });
}

/** Adds one page of a video class after another page. In a class it looks like the pages around it. */
export async function addClassPage(db: NoteboardDB, notebookId: ID, type: ClassPageType, afterPageId: ID | undefined, design: ClassDesign): Promise<ID | undefined> {
  return db.transaction('rw', everything(db), async () => {
    const notebook = await db.items.get(notebookId);
    if (notebook?.kind !== 'notebook') return undefined;
    const pages = (await loadPages(db, notebook.pageIds)).filter((p): p is Page => !!p);
    const inClass = pages.filter((p) => isClassPage(p.strokes));
    const lesson = inClass.length ? readClass(inClass.map((p) => p.strokes)) : { number: '1', topic: '', channel: design.channel, course: design.course, extra: design.extra };
    const def = newClassPage(type);
    const examples = inClass.flatMap((p) => Number(/^Example (\d+)$/.exec(p.strokes.find((s) => roleOf(s) === 'title')?.text?.content ?? '')?.[1] ?? 0));
    const title = type === 'example' ? `Example ${Math.max(0, ...examples) + 1}` : undefined;
    const print = classPrint(def, { ...design, channel: lesson.channel, course: lesson.course, extra: lesson.extra }, lesson, title);

    // The look of the page before it; a first page often has its own, so then of the next best one.
    const before = pages.find((p) => p.id === afterPageId);
    const like = type === 'title' ? undefined : [before, ...inClass].find((p) => p && isClassPage(p.strokes) && !firstPageOf(p.strokes, 1));
    const page = await addPage(db, notebookId, afterPageId, true);
    if (!page) return undefined;
    const own = classPaper(def, design);
    const paper = like ? like.paper : own.paper === '#ffffff' ? undefined : own.paper;
    await db.pages.update(page.id, { ...SIZE, template: 'blank', paper });
    const under = like ? paperOf(like).strokes.map((s, i) => ({ ...s, createdAt: 0.5 + i / 1000 })) : own.strokes;
    await applyStrokeChange(db, page.id, [...(like ? atScale(under, CLASS_WIDTH / like.width) : under), ...print], []);
    return page.id;
  });
}

/** The words printed on one page that belong to it alone: its title and small labels. */
export interface PageWords {
  title: string | null;
  labels: { role: string; text: string }[];
}
export const readWords = (strokes: Stroke[]): PageWords => ({
  title: strokes.find((s) => roleOf(s) === 'title')?.text?.content ?? null,
  labels: strokes.flatMap((s) => (/^text\d+$/.test(roleOf(s) ?? '') && s.text ? [{ role: roleOf(s)!, text: s.text.content }] : [])),
});

/** Changes the words of the class on all its pages, and those of one page. Never touches what was written by hand. */
export async function changeClassWords(db: NoteboardDB, pageId: ID, texts: ClassTexts, words: PageWords): Promise<void> {
  await db.transaction('rw', everything(db), async () => {
    const notebookId = (await loadPage(db, pageId))?.notebookId;
    const notebook = notebookId && (await db.items.get(notebookId));
    if (!notebook || notebook.kind !== 'notebook') return;
    for (const page of await loadPages(db, notebook.pageIds)) {
      if (!page || !isClassPage(page.strokes)) continue;
      const k = layoutScale(page.strokes);
      const first = firstPageOf(page.strokes, k);
      const now = first ? firstPageTexts(first.kind, texts, first.accent, first.logo) : headTexts(texts);
      if (page.id === pageId && words.title?.trim()) now.push(...titleText(words.title.trim()));
      const roles = new Set(['head', 'channel', 'number', 'topic', 'course', 'extra', ...(page.id === pageId && words.title?.trim() ? ['title'] : [])]);
      const old = page.strokes.filter((s) => isPrinted(s) && s.text && roles.has(roleOf(s) ?? ''));
      const added = atScale(now, k);
      // Same words in the same place: the page is left alone.
      const look = (list: Stroke[]) => JSON.stringify(list.map((s) => [roleOf(s), s.text!.content, s.color, s.points.map(Math.round)]).sort());
      const change = look(old) === look(added) ? { added: [], removed: [] } : { added, removed: old };
      const labels: Stroke[] = [];
      const gone: Stroke[] = [];
      if (page.id === pageId) {
        for (const { role, text } of words.labels) {
          const s = page.strokes.find((x) => isPrinted(x) && roleOf(x) === role);
          if (!s?.text || s.text.content === text) continue;
          gone.push(s);
          if (text.trim()) labels.push(relabel(s, text.trim()));
        }
      }
      const add = [...change.added, ...labels];
      const remove = [...change.removed, ...gone].map((s) => s.id);
      if (add.length || remove.length) await applyStrokeChange(db, page.id, add, remove);
    }
  });
}
/** The same label with other words: its box grows to the right. */
function relabel(s: Stroke, content: string): Stroke {
  const t = s.text!;
  const k = (s.points[3]! - s.points[0]!) / t.width;
  const width = Math.max(t.width, content.length * t.size * 0.75 + t.size);
  const right = s.points[0]! + width * k;
  const points = [...s.points];
  points[3] = points[6] = right;
  return { ...s, id: crypto.randomUUID(), points, text: { ...t, content, width } };
}
