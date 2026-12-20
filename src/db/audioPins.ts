import type { ID, Stroke } from '../model/types';
import { pinsFromLinks } from '../ink/audioPins';
import type { NoteboardDB, StoredStroke } from './db';
import { updateItem } from './library';
import { applyStrokeChange, loadPage } from './pages';

/** The audio pins on these pages. */
export async function pinsOn(db: NoteboardDB, pageIds: ID[]): Promise<StoredStroke[]> {
  const pages = new Set(pageIds);
  // The index holds only pins.
  return (await db.strokes.orderBy('pin.rec').toArray()).filter((s) => pages.has(s.pageId));
}

/** Links of the first version that are still on these pages: the pages they are on. */
export async function pagesWithLinks(db: NoteboardDB, pageIds: ID[]): Promise<ID[]> {
  const pages = new Set(pageIds);
  return [...new Set((await db.strokes.orderBy('audioLink.rec').toArray()).map((s) => s.pageId))].filter((id) => pages.has(id));
}

/** Turns links of the first version into pins. */
export async function convertLinks(db: NoteboardDB, pageIds: ID[]): Promise<void> {
  for (const id of pageIds) {
    const page = await loadPage(db, id);
    if (!page) continue;
    const { added, removedIds } = pinsFromLinks(page.strokes, page);
    if (removedIds.length) await applyStrokeChange(db, id, added, removedIds);
  }
}

/**
 * Pins that came here from another notebook (pasted, dragged across, a copied page) bring their
 * recording: this notebook lists it as well. The audio itself is stored once. True if any was added.
 */
export async function adoptRecordings(db: NoteboardDB, notebookId: ID, recIds: ID[]): Promise<boolean> {
  const wanted = new Set(recIds);
  const all = await db.items.toArray();
  const here = all.find((i) => i.id === notebookId);
  if (here?.kind !== 'notebook') return false;
  for (const r of here.recordings ?? []) wanted.delete(r.id);
  for (const id of here.deletedRecordingIds ?? []) wanted.delete(id);
  const found = all.flatMap((i) => (i.kind === 'notebook' && !i.deleted ? (i.recordings ?? []) : [])).filter((r) => wanted.delete(r.id));
  if (!found.length) return false;
  await updateItem(db, notebookId, (item) => {
    if (item.kind === 'notebook') item.recordings = [...(item.recordings ?? []), ...found];
  });
  return true;
}

/** The pins of a deleted recording go with it. */
export async function removePins(db: NoteboardDB, pageIds: ID[], rec: ID): Promise<void> {
  const byPage = new Map<ID, Stroke[]>();
  for (const s of await pinsOn(db, pageIds)) if (s.pin?.rec === rec) byPage.set(s.pageId, [...(byPage.get(s.pageId) ?? []), s]);
  for (const [pageId, pins] of byPage) await applyStrokeChange(db, pageId, [], pins.map((s) => s.id));
}
