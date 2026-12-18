import type { NoteboardDB, VaultRow } from '../db/db';
import { ancestors, createNotebook, isVisible, isWithin, LibraryError, markLibraryChanged, purgeItems } from '../db/library';
import { insertPages, loadPages, removePages } from '../db/pages';
import { newId, type ID, type LibraryItem, type Notebook, type Page, type StoredFile, type Stroke } from '../model/types';
import { compactPage } from '../sync/compact';
import { mergeLibrary } from '../sync/merge';
import { readLibrary, sealPayload, StaleRow, type OpenKeys } from './vault';

/**
 * Moving notes between the normal library and the hidden one.
 *
 * Nothing is ever deleted before its copy is safe: notes are encrypted and read back first, then
 * the encrypted copy is written and the normal one removed in a single database transaction.
 */

/** Files of hidden notes (PDFs, pictures, recordings) that every device must drop (synced). */
export const GONE_FILES = 'goneFiles';

/** Notebooks hidden on this device. Only this device removes their readable pages from Drive. */
export const HIDDEN_HERE = 'hiddenHere';

/** What is left of an item that was hidden: no name, colour or anything else that tells about it. */
export function hiddenTombstone(item: LibraryItem, now = Date.now()): LibraryItem {
  const base = { id: item.id, parentId: null, createdAt: 0, updatedAt: Math.max(now, item.updatedAt + 1), trashedAt: null, favorite: false, deleted: true, name: '' };
  return item.kind === 'folder'
    ? { ...base, kind: 'folder', color: '' }
    : { ...base, kind: 'notebook', coverColor: '', template: 'blank', pageIds: [], deletedPageIds: [], tags: [], lastOpenedAt: null };
}

/** Deleted because it was hidden (an ordinary deletion keeps the name). */
export const isHiddenTombstone = (item: LibraryItem) => item.deleted && item.name === '';

export function filesOf(pages: Page[], notebooks: Notebook[]): Set<ID> {
  const ids = new Set<ID>();
  for (const p of pages) {
    if (p.background) ids.add(p.background.fileId);
    for (const s of p.strokes) if (s.image) ids.add(s.image.fileId);
  }
  for (const n of notebooks) for (const r of n.recordings ?? []) ids.add(r.fileId);
  return ids;
}

/** Which of these files are used by pages or notebooks of this database (except `without`)? */
export async function filesInUse(db: NoteboardDB, fileIds: Iterable<ID>, without: ReadonlySet<ID> = new Set()): Promise<Set<ID>> {
  const wanted = new Set(fileIds);
  const used = new Set<ID>();
  if (!wanted.size) return used;
  const pageNotebook = new Map<ID, ID>();
  await db.pages.each((p) => {
    pageNotebook.set(p.id, p.notebookId);
    if (p.background && wanted.has(p.background.fileId) && !without.has(p.notebookId)) used.add(p.background.fileId);
  });
  await db.strokes.each((s) => {
    if (s.image && wanted.has(s.image.fileId) && !without.has(pageNotebook.get(s.pageId) ?? '')) used.add(s.image.fileId);
  });
  for (const item of await db.items.toArray()) {
    if (item.kind !== 'notebook' || item.deleted || without.has(item.id)) continue;
    for (const r of item.recordings ?? []) if (wanted.has(r.fileId)) used.add(r.fileId);
  }
  return used;
}

/**
 * A notebook was hidden on another device while pages here had changes that were not synced yet.
 * Those pages are kept in a new notebook, so no ink is lost; they can be hidden by hand.
 */
export async function rescueUnsynced(db: NoteboardDB, notebookId: ID): Promise<void> {
  const dirty = await db.pages.where('notebookId').equals(notebookId).filter((p) => p.dirty === 1).primaryKeys();
  await rescuePages(db, (await loadPages(db, dirty as ID[])).filter((p): p is Page => !!p));
}

/** Copies pages into a new notebook in the library. */
export async function rescuePages(db: NoteboardDB, found: Page[]): Promise<void> {
  const pages = found.filter((p) => p.strokes.length > 0);
  if (!pages.length) return;
  const notebook = await createNotebook(db, 'Unsynced notes', null);
  const blank = notebook.pageIds;
  const copies = pages.map((p): Page => ({
    ...p,
    id: newId(),
    notebookId: notebook.id,
    strokes: p.strokes.map((s) => ({ ...s, id: newId() })),
    deletedStrokeIds: [],
    updatedAt: Date.now(),
    dirty: 1,
  }));
  await insertPages(db, copies);
  await removePages(db, blank);
  await db.items.put({ ...notebook, pageIds: copies.map((p) => p.id) });
}

/** The items themselves and everything inside them. */
function gather(items: LibraryItem[], ids: ID[]): { inside: LibraryItem[]; roots: Set<ID> } {
  const byId = new Map(items.map((i) => [i.id, i]));
  const inside = items.filter((i) => !i.deleted && ids.some((id) => isWithin(byId, i.id, id)));
  const roots = new Set(ids.filter((id) => !ids.some((other) => other !== id && isWithin(byId, id, other))));
  return { inside, roots };
}

/** Moves items, with everything inside them, from the normal library into the hidden one. */
export async function hideInto(db: NoteboardDB, open: OpenKeys, ids: ID[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await tryHide(db, open, ids);
    } catch (error) {
      if (!(error instanceof StaleRow) || attempt >= 4) throw error;
    }
  }
}

async function tryHide(db: NoteboardDB, open: OpenKeys, ids: ID[]): Promise<void> {
  const all = await db.items.toArray();
  const byId = new Map(all.map((i) => [i.id, i]));
  const { inside, roots } = gather(all, ids);
  if (!inside.length) throw new LibraryError('Item not found.');
  const notebooks = inside.filter((i): i is Notebook => i.kind === 'notebook');
  const notebookIds = new Set(notebooks.map((n) => n.id));

  const shares = (await db.getMeta<{ itemId: ID; name: string }[]>('shares')) ?? [];
  const share = shares.find((s) => inside.some((i) => i.id === s.itemId));
  if (share) throw new LibraryError(`“${share.name}” has an active view-only link. Stop sharing it first, then hide it.`);

  const pageIds = notebooks.flatMap((n) => n.pageIds);
  const loaded = await loadPages(db, pageIds);
  const pages = loaded.filter((p): p is Page => !!p);
  if (pages.length < pageIds.length) {
    throw new LibraryError('Some pages have not been downloaded from Google Drive yet. Please sync first, then hide it.');
  }
  const fileIds = filesOf(pages, notebooks);
  const files = (await db.files.bulkGet([...fileIds])).filter((f): f is StoredFile => !!f);
  if (files.length < fileIds.size) {
    // A picture or PDF missing for good must not block hiding; one still downloading must.
    const missing = [...fileIds].filter((id) => !files.some((f) => f.id === id));
    if ((await db.getMeta<string>('driveRootId')) && missing.length) {
      throw new LibraryError('Some pictures, PDFs or recordings have not been downloaded from Google Drive yet. Please sync first, then hide it.');
    }
  }
  const stillUsed = await filesInUse(db, fileIds, notebookIds);

  // Encrypt everything, and check it, before touching anything.
  const now = Date.now();
  const library = await readLibrary(db, open);
  // Where they were is kept only here, encrypted, so that they can go back there.
  const from = (i: LibraryItem) => ancestors(byId, i.parentId).map((f) => f.id).reverse();
  const moved = inside.map((i) => (roots.has(i.id) ? { ...i, parentId: null, hiddenFrom: from(i) } : i));
  const rows: VaultRow[] = [];
  const row = (id: ID, data: Uint8Array): VaultRow => ({ id, data, v: 1, dirty: 1, incoming: [] });
  for (const page of pages) rows.push(row(page.id, await sealPayload(open, page.id, { type: 'page', page: { ...compactPage(page), dirty: 0 } })));
  for (const { data, uploaded: _uploaded, ...file } of files) {
    rows.push(row(file.id, await sealPayload(open, file.id, { type: 'file', file }, new Uint8Array(await data.arrayBuffer()))));
  }
  const items = mergeLibrary(library.items, moved).merged;
  const sealedLibrary = await sealPayload(open, open.primary, { type: 'library', items });

  await db.transaction('rw', [db.items, db.pages, db.strokes, db.files, db.pageText, db.meta, db.sync, db.vault], async () => {
    // Anything written meanwhile? Then start over with the new content.
    const itemsNow = new Map((await db.items.bulkGet(inside.map((i) => i.id))).map((i) => [i?.id, i]));
    for (const i of inside) if (itemsNow.get(i.id)?.updatedAt !== i.updatedAt) throw new StaleRow();
    const pagesNow = new Map((await db.pages.bulkGet(pageIds)).map((p) => [p?.id, p]));
    for (const p of pages) if (pagesNow.get(p.id)?.updatedAt !== p.updatedAt) throw new StaleRow();
    if (((await db.vault.get(open.primary))?.v ?? 0) !== library.v) throw new StaleRow();

    // A file used by two hidden notebooks is already there: same id, same content.
    await db.vault.bulkPut(rows);
    await db.vault.put({ id: open.primary, data: sealedLibrary, v: library.v + 1, dirty: 1, incoming: [] });

    const allPages = (await db.pages.where('notebookId').anyOf([...notebookIds]).primaryKeys()) as ID[];
    await db.strokes.where('pageId').anyOf(allPages).delete();
    await db.pages.bulkDelete(allPages);
    await db.pageText.where('notebookId').anyOf([...notebookIds]).delete();
    const gone = files.map((f) => f.id).filter((id) => !stillUsed.has(id));
    await db.files.bulkDelete(gone);
    await db.setMeta(GONE_FILES, [...new Set([...((await db.getMeta<ID[]>(GONE_FILES)) ?? []), ...gone])]);
    await db.items.bulkPut(inside.map((i) => hiddenTombstone(i, now)));
    await db.setMeta(HIDDEN_HERE, [...new Set([...((await db.getMeta<ID[]>(HIDDEN_HERE)) ?? []), ...notebookIds])]);
    const hidden = new Set(inside.map((i) => i.id));
    const localOnly = ((await db.getMeta<ID[]>('localOnlyIds')) ?? []).filter((id) => !hidden.has(id));
    await db.setMeta('localOnlyIds', localOnly);
    await markLibraryChanged(db);
  });
}

/** The folders an item was in before it was hidden; inside a hidden folder, those of that folder. */
function cameFrom(items: Map<ID, LibraryItem>, id: ID): ID[] {
  const seen = new Set<ID>();
  for (let item = items.get(id); item && !seen.has(item.id); item = items.get(item.parentId ?? '')) {
    if (item.hiddenFrom) return item.hiddenFrom;
    seen.add(item.id);
  }
  return [];
}

/**
 * Moves items from the open hidden library back into the normal one, into the folder they were
 * in (if that is gone, the nearest folder above it that is still there). They get new ids: the
 * old ones are marked as deleted on every device.
 */
export async function unhideInto(hidden: NoteboardDB, main: NoteboardDB, ids: ID[]): Promise<void> {
  const all = await hidden.items.toArray();
  const byId = new Map(all.map((i) => [i.id, i]));
  const { inside, roots } = gather(all, ids);
  if (!inside.length) throw new LibraryError('Item not found.');
  const notebooks = inside.filter((i): i is Notebook => i.kind === 'notebook');
  const pageIds = notebooks.flatMap((n) => n.pageIds);
  const pages = (await loadPages(hidden, pageIds)).filter((p): p is Page => !!p);
  if (pages.length < pageIds.length) {
    throw new LibraryError('Some pages have not been downloaded from Google Drive yet. Please sync first.');
  }
  const fileIds = filesOf(pages, notebooks);
  const files = (await hidden.files.bulkGet([...fileIds])).filter((f): f is StoredFile => !!f);

  const renamed = new Map<ID, ID>();
  for (const id of [...inside.map((i) => i.id), ...pageIds, ...fileIds]) renamed.set(id, newId());
  const to = (id: ID) => renamed.get(id) ?? id;
  const now = Date.now();
  const stroke = (s: Stroke): Stroke => ({
    ...s,
    id: newId(),
    ...(s.image ? { image: { fileId: to(s.image.fileId) } } : {}),
    ...(s.link?.kind === 'page' ? { link: { kind: 'page', pageId: to(s.link.pageId) } } : {}),
    ...(s.link?.kind === 'notebook' ? { link: { kind: 'notebook', notebookId: to(s.link.notebookId) } } : {}),
  });
  const newPages: Page[] = pages.map((p) => ({
    ...p,
    id: to(p.id),
    notebookId: to(p.notebookId),
    ...(p.background ? { background: { ...p.background, fileId: to(p.background.fileId) } } : {}),
    strokes: p.strokes.map(stroke),
    deletedStrokeIds: [],
    updatedAt: now,
    dirty: 1,
  }));
  const newItems: LibraryItem[] = inside.map(({ hiddenFrom: _hiddenFrom, ...i }) => {
    const common = { id: to(i.id), parentId: roots.has(i.id) || !i.parentId ? null : to(i.parentId), updatedAt: now };
    if (i.kind === 'folder') return { ...i, ...common };
    return {
      ...i,
      ...common,
      pageIds: i.pageIds.map(to),
      deletedPageIds: [],
      ...(i.recordings ? { recordings: i.recordings.map((r) => ({ ...r, fileId: to(r.fileId) })) } : {}),
      ...(i.bookmarks ? { bookmarks: i.bookmarks.map((b) => ({ ...b, pageId: to(b.pageId) })) } : {}),
    };
  });

  await main.transaction('rw', [main.items, main.pages, main.strokes, main.files, main.meta], async () => {
    await main.files.bulkPut(files.map((f) => ({ ...f, id: to(f.id), uploaded: 0 as const })));
    await insertPages(main, newPages);
    const there = new Map((await main.items.toArray()).map((i) => [i.id, i]));
    for (const id of roots) {
      const item = newItems.find((i) => i.id === to(id))!;
      item.parentId = cameFrom(byId, id).find((f) => there.get(f)?.kind === 'folder' && isVisible(there, f)) ?? null;
    }
    await main.items.bulkAdd(newItems);
    await markLibraryChanged(main);
  });

  // Only now, with the copy saved, do the hidden ones go.
  const stillUsed = await filesInUse(hidden, fileIds, new Set(notebooks.map((n) => n.id)));
  await purgeItems(hidden, [...roots]);
  await hidden.files.bulkDelete([...fileIds].filter((id) => !stillUsed.has(id)));
  // Others that are still hidden may have been in one of these folders, which has a new id now.
  await hidden.transaction('rw', hidden.items, hidden.meta, async () => {
    const waiting = (await hidden.items.toArray()).filter((i) => !i.deleted && i.hiddenFrom?.some((f) => renamed.has(f)));
    if (!waiting.length) return;
    await hidden.items.bulkPut(waiting.map((i) => ({ ...i, hiddenFrom: i.hiddenFrom!.map(to), updatedAt: Math.max(now, i.updatedAt + 1) })));
    await markLibraryChanged(hidden);
  });
}
