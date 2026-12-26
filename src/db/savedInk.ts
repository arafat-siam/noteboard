import { boundsOf, strokePoints, type Point } from '../ink/geometry';
import { asPaper } from '../ink/paper';
import { inkForPaste } from '../ink/clipboard';
import { compactStroke } from '../sync/compact';
import { newId, type ID, type Notebook, type Page, type Stroke } from '../model/types';
import { putEntry, type SavedContent, type SavedInk } from './collections';
import { mainDb, type NoteboardDB } from './db';
import { blankPage, markLibraryChanged } from './library';
import { insertPages, loadPage } from './pages';

/**
 * Stickers (ink and pictures to place again) and papers (what new pages look like). The ink of each
 * is one JSON file in the files table; the entry in db/collections.ts says which.
 */

/** Tallest page made from a picture. */
const MAX_HEIGHT = 2000;
/** A picture as paper: as wide as an A4 page is, upright or lying. */
const PICTURE_WIDTH = { upright: 794, wide: 1123 };

const filesOf = (c: SavedContent): ID[] => [...new Set([...c.strokes.flatMap((s) => (s.image ? [s.image.fileId] : [])), ...(c.background ? [c.background.fileId] : [])])];

/**
 * Only what makes sense outside its notebook: no sound, and no links to pages. Its ids are its own,
 * as drawing remembers the place of each line by its id (render.ts).
 */
function loose(strokes: Stroke[]): Stroke[] {
  return strokes
    .filter((s) => s.tool !== 'audio')
    .map((s) => {
      const { audio: _audio, audioLink: _audioLink, link, ...rest } = s;
      return compactStroke({ ...rest, id: newId(), ...(link?.kind === 'url' ? { link } : {}) });
    });
}

async function save(kind: 'stickers' | 'papers', name: string, content: SavedContent, size: { width: number; height: number }, db: NoteboardDB): Promise<string> {
  const data = new Blob([JSON.stringify(content)], { type: 'application/json' });
  const [id, fileId] = [newId(), newId()];
  // The file first: nothing may point at one that is missing.
  await db.files.put({ id: fileId, name: kind === 'stickers' ? 'Sticker' : 'Paper', mime: data.type, size: data.size, data, createdAt: Date.now(), uploaded: 0 });
  await putEntry(kind, { id, name, fileId, uses: filesOf(content), width: size.width, height: size.height }, db);
  return id;
}

export async function saveSticker(strokes: Stroke[], name: string, db: NoteboardDB = mainDb): Promise<string | null> {
  const kept = loose(strokes.filter((s) => !s.flat));
  if (!kept.length) return null;
  const b = boundsOf(kept.flatMap(strokePoints));
  const content = kept.map((s) => {
    const { locked: _locked, ...rest } = s;
    return { ...rest, points: s.points.map((v, i) => (i % 3 === 0 ? v - b.x : i % 3 === 1 ? v - b.y : v)) };
  });
  return save('stickers', name, { strokes: content }, { width: Math.max(1, b.width), height: Math.max(1, b.height) }, db);
}

/** The page as it is now becomes a paper: its ink, pictures, PDF page and colour. */
export function savePaper(page: Page, name: string, db: NoteboardDB = mainDb): Promise<string> {
  const { width, height, background, paper, template } = page;
  return save('papers', name, { strokes: loose(page.strokes), template, ...(background && { background }), ...(paper && { paper }) }, { width, height }, db);
}

/** A picture that fills the page. */
export function pictureAsPaper(fileId: ID, pixels: { width: number; height: number }, name: string, db: NoteboardDB = mainDb): Promise<string> {
  const width = pixels.width > pixels.height ? PICTURE_WIDTH.wide : PICTURE_WIDTH.upright;
  const height = Math.min(MAX_HEIGHT, Math.max(200, Math.round((width * pixels.height) / pixels.width)));
  const picture: Stroke = { id: newId(), tool: 'image', color: '#000000', size: 0, hasPressure: false, points: [0, 0, 0, width, 0, 0, width, height, 0, 0, height, 0], image: { fileId }, createdAt: 1 };
  return save('papers', name, { strokes: [picture], template: 'blank' }, { width, height }, db);
}

/** Null when its file is not on this device yet. */
export async function readSaved(entry: SavedInk, db: NoteboardDB = mainDb): Promise<SavedContent | null> {
  const file = await db.files.get(entry.fileId);
  return file ? (JSON.parse(await file.data.text()) as SavedContent) : null;
}

/** With the hidden notes open, pictures and PDFs come along into their own database. */
export async function bringFiles(entry: Pick<SavedInk, 'uses'>, to: NoteboardDB, from: NoteboardDB = mainDb): Promise<void> {
  if (to === from) return;
  for (const id of entry.uses) {
    if (await to.files.get(id)) continue;
    const file = await from.files.get(id);
    if (file) await to.files.put({ ...file, uploaded: 0 });
  }
}

/** The ink of a sticker, centred on `at`, on top of everything. It is one group, so it moves as one thing. */
export function stickerInk(content: SavedContent, at: Point): Stroke[] {
  const ink = inkForPaste(content.strokes, at);
  const group = newId();
  return ink.length > 1 ? ink.map((s) => ({ ...s, group })) : ink;
}

export function paperPage(notebookId: ID, entry: Pick<SavedInk, 'width' | 'height'>, content: SavedContent): Page {
  return {
    ...blankPage(notebookId, content.template ?? 'blank', Date.now(), entry, content.paper),
    ...(content.background && { background: { ...content.background, paper: true } }),
    strokes: asPaper(content.strokes),
  };
}

/** For `createNotebook`: its first page has this paper. */
export async function firstPageOf(db: NoteboardDB, entry: SavedInk, from: NoteboardDB = mainDb): Promise<(notebookId: ID) => Page> {
  const content = await readSaved(entry, from);
  if (!content) throw new Error('This paper is not on this device yet. Please try again after the next sync.');
  await bringFiles(entry, db, from);
  return (notebookId) => paperPage(notebookId, entry, content);
}

/** Adds a page with this paper after another one (default: at the end). Returns its id. */
export async function addPaperPage(db: NoteboardDB, notebookId: ID, entry: SavedInk, after?: ID, from: NoteboardDB = mainDb): Promise<ID | null> {
  const content = await readSaved(entry, from);
  if (!content) return null;
  await bringFiles(entry, db, from);
  const page = paperPage(notebookId, entry, content);
  return db.transaction('rw', [db.items, db.pages, db.strokes, db.meta], async () => {
    const notebook = await db.items.get(notebookId);
    if (notebook?.kind !== 'notebook' || notebook.deleted) return null;
    await insertPages(db, [page]);
    const at = after && notebook.pageIds.includes(after) ? notebook.pageIds.indexOf(after) + 1 : notebook.pageIds.length;
    const pageIds = [...notebook.pageIds.slice(0, at), page.id, ...notebook.pageIds.slice(at)];
    await db.items.put({ ...notebook, pageIds, updatedAt: Date.now() } satisfies Notebook);
    await markLibraryChanged(db);
    return page.id;
  });
}

export async function savePaperOf(db: NoteboardDB, pageId: ID, name: string): Promise<string | null> {
  const page = await loadPage(db, pageId);
  return page ? savePaper(page, name, db) : null;
}
