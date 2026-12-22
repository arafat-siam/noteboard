/**
 * Earlier versions of pages, on this device only (not synced, not in backups). A version is the
 * page as it was before somebody went on writing on it, before much of it was erased, and before
 * another device's erasing arrived. Restoring one is an ordinary edit, so it can be undone.
 */
import type { ID, Page, Stroke } from '../model/types';
import { newId } from '../model/types';
import { compactPage, gzipJson, readJson } from '../sync/compact';
import type { NoteboardDB } from './db';

export interface VersionRow {
  id: ID;
  pageId: ID;
  notebookId: ID;
  /** When the page looked like this. */
  at: number;
  strokes: number;
  /** Pictures and PDFs it needs: kept by the clean-up. */
  files: ID[];
  size: number;
  data: ArrayBuffer;
}

const EVERY_MS = 10 * 60_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
export const VERSION_DAYS = 30;
const MAX_BYTES = 150 * 1024 * 1024;

const lastKept = new WeakMap<NoteboardDB, Map<ID, number>>();

/** Is the page, as it is before this edit, worth keeping? */
export function worthKeeping(before: Page, removing: number, last: number | undefined, now: number): boolean {
  if (!before.strokes.length) return false;
  if (last === undefined || now - last >= EVERY_MS) return true;
  return now - last >= 20_000 && removing >= 5 && (removing >= 15 || removing >= before.strokes.length * 0.3);
}

/** Call with the page as shown just before an edit. Saving waits until the Pencil rests. */
export function noteBefore(db: NoteboardDB, before: Page, removing: number, quiet: () => Promise<void> = async () => undefined): Promise<void> {
  const known = lastKept.get(db) ?? new Map<ID, number>();
  lastKept.set(db, known);
  const now = Date.now();
  if (!worthKeeping(before, removing, known.get(before.id), now)) return Promise.resolve();
  known.set(before.id, now);
  return quiet().then(() => keepVersion(db, before));
}

export async function keepVersion(db: NoteboardDB, page: Page): Promise<void> {
  if (!page.strokes.length) return;
  const known = await db.versions.where('pageId').equals(page.id).filter((v) => v.at === page.updatedAt).count();
  if (known) return;
  const data = await (await gzipJson({ ...compactPage(page), dirty: 0, deletedStrokeIds: [] })).arrayBuffer();
  const files = new Set<ID>();
  if (page.background) files.add(page.background.fileId);
  for (const s of page.strokes) if (s.image) files.add(s.image.fileId);
  await db.versions.put({ id: newId(), pageId: page.id, notebookId: page.notebookId, at: page.updatedAt, strokes: page.strokes.length, files: [...files], size: data.byteLength, data });
  const rows = await listVersions(db, page.id);
  const drop = thin(rows, Date.now());
  if (drop.length) await db.versions.bulkDelete(drop);
}

/** Newest first. */
export async function listVersions(db: NoteboardDB, pageId: ID): Promise<VersionRow[]> {
  return (await db.versions.where('pageId').equals(pageId).toArray()).sort((a, b) => b.at - a.at);
}

/** The 8 newest stay; then one per hour for a day, and one per day for 30 days. */
export function thin(rows: Pick<VersionRow, 'id' | 'at'>[], now: number): ID[] {
  const seen = new Set<string>();
  return rows.flatMap((r, i) => {
    const age = now - r.at;
    if (i < 8) return [];
    if (age > VERSION_DAYS * DAY) return [r.id];
    const slot = age < DAY ? `h${Math.floor(r.at / HOUR)}` : `d${Math.floor(r.at / DAY)}`;
    if (seen.has(slot)) return [r.id];
    seen.add(slot);
    return [];
  });
}

export const readVersion = (row: VersionRow): Promise<Page> => readJson<Page>(row.data);

/** What has to change on the page to make it look like the version. */
export function restoreChange(now: Page, version: Page): { added: Stroke[]; removedIds: ID[] } {
  const there = new Set(now.strokes.map((s) => s.id));
  const wanted = new Set(version.strokes.map((s) => s.id));
  return {
    // Erased ids stay erased on every device, so what comes back gets a new one.
    added: version.strokes.filter((s) => !there.has(s.id)).map((s) => ({ ...s, id: newId() })),
    // What cannot be erased by hand (flattened) belongs to the page for good.
    removedIds: now.strokes.filter((s) => !wanted.has(s.id) && !s.flat).map((s) => s.id),
  };
}

/** Versions of pages that are gone, very old ones, and the oldest when there are too many. */
export async function pruneVersions(db: NoteboardDB, now = Date.now()): Promise<void> {
  const pages = new Set((await db.pages.toCollection().primaryKeys()) as ID[]);
  const rows: { id: ID; at: number; size: number }[] = [];
  const drop: ID[] = [];
  await db.versions.each((v) => {
    if (!pages.has(v.pageId) || now - v.at > 2 * VERSION_DAYS * DAY) drop.push(v.id);
    else rows.push({ id: v.id, at: v.at, size: v.size });
  });
  let total = 0;
  for (const v of rows.sort((a, b) => b.at - a.at)) if ((total += v.size) > MAX_BYTES) drop.push(v.id);
  if (drop.length) await db.versions.bulkDelete(drop);
}
