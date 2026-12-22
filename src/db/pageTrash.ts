/**
 * Deleted pages wait in the Trash for 30 days. Their ids stay deleted on every device
 * (`deletedPageIds` never shrinks), so a page that is put back is a copy with a new id. The new ids
 * come from the old ones: two devices that put the same page back make the same page.
 */
import type { ID, LibraryItem, Notebook, Page, TrashedPage } from '../model/types';
import type { NoteboardDB } from './db';
import { isVisible, markLibraryChanged, TRASH_RETENTION_DAYS } from './library';
import { insertPages, loadPage } from './pages';

const AGAIN = '-r';
const RETENTION_MS = TRASH_RETENTION_DAYS * 86_400_000;

export const inPageTrash = (t: TrashedPage, now = Date.now()): boolean => !t.gone && now - t.at < RETENTION_MS;

export interface TrashEntry extends TrashedPage {
  notebook: Notebook;
}

/** Newest first. Pages of notebooks that are in the Trash themselves come back with those. */
export function trashedPages(items: Map<ID, LibraryItem>, now = Date.now()): TrashEntry[] {
  return [...items.values()]
    .flatMap((i) => (i.kind === 'notebook' && i.trashedPages && isVisible(items, i.id) ? i.trashedPages.filter((t) => inPageTrash(t, now)).map((t) => ({ ...t, notebook: i })) : []))
    .sort((a, b) => b.at - a.at || a.index - b.index);
}

/** A page of the notebook by an id it once had (links and bookmarks may still name the old one). */
export function pageNow(pageIds: readonly ID[], id: ID): ID | undefined {
  for (let i = 0; i < 12; i++, id += AGAIN) if (pageIds.includes(id)) return id;
  return undefined;
}

/** Puts deleted pages back where they were. Returns their new ids; pages not on this device are left. */
export async function restorePages(db: NoteboardDB, notebookId: ID, ids: ID[]): Promise<ID[]> {
  return db.transaction('rw', [db.items, db.pages, db.strokes, db.meta], async () => {
    const notebook = await db.items.get(notebookId);
    if (notebook?.kind !== 'notebook' || notebook.deleted) return [];
    const wanted = (notebook.trashedPages ?? []).filter((t) => ids.includes(t.id) && !t.gone).sort((a, b) => a.index - b.index);
    const now = Date.now();
    const back: ID[] = [];
    const done = new Set<ID>();
    for (const t of wanted) {
      const id = t.id + AGAIN;
      if (!notebook.pageIds.includes(id)) {
        const page = await loadPage(db, t.id);
        if (!page) continue;
        const copy: Page = { ...page, id, strokes: page.strokes.map((s) => ({ ...s, id: s.id + AGAIN })), deletedStrokeIds: [], updatedAt: now, dirty: 1 };
        if (!(await db.pages.get(id))) await insertPages(db, [copy]);
        const at = Math.min(t.index, notebook.pageIds.length);
        notebook.pageIds = [...notebook.pageIds.slice(0, at), id, ...notebook.pageIds.slice(at)];
        notebook.bookmarks = notebook.bookmarks?.map((b) => (b.pageId === t.id ? { ...b, pageId: id } : b));
      }
      done.add(t.id);
      back.push(id);
    }
    if (!done.size) return [];
    notebook.trashedPages = notebook.trashedPages!.map((t) => (done.has(t.id) ? { ...t, gone: true } : t));
    notebook.updatedAt = now;
    await db.items.put(notebook);
    await markLibraryChanged(db);
    return back;
  });
}

/** Takes pages out of the Trash for good; the clean-up then removes them everywhere. */
export async function purgePages(db: NoteboardDB, entries: { notebookId: ID; id: ID }[]): Promise<void> {
  await db.transaction('rw', db.items, db.meta, async () => {
    for (const notebookId of new Set(entries.map((e) => e.notebookId))) {
      const notebook = await db.items.get(notebookId);
      if (notebook?.kind !== 'notebook') continue;
      const ids = new Set(entries.filter((e) => e.notebookId === notebookId).map((e) => e.id));
      notebook.trashedPages = notebook.trashedPages?.map((t) => (ids.has(t.id) ? { ...t, gone: true } : t));
      notebook.updatedAt = Date.now();
      await db.items.put(notebook);
    }
    await markLibraryChanged(db);
  });
}
