import { collectionFiles } from '../db/collections';
import type { NoteboardDB } from '../db/db';
import { removePages } from '../db/pages';
import { inPageTrash } from '../db/pageTrash';
import { filesInUse, HIDDEN_HERE, isHiddenTombstone } from '../hidden/transfer';
import type { ID } from '../model/types';
import type { DriveClient, DriveFile } from './drive';
import { inParallel } from './pool';
import { expandLocalOnly, getLocalOnlyRoots } from './localOnly';

/**
 * Gives back the space of things that were deleted: PDFs, pictures and recordings no page or
 * notebook uses any more, and pages deleted from a notebook. Each device notes since when
 * something is unused (meta `unusedSince`) and removes it after 30 days, here and in Drive, so
 * undo and devices that were offline still find it. "Free up space" does it at once.
 *
 * If another device still uses a file that was removed, that device uploads it again (`heal`).
 */
export const GRACE_MS = 30 * 86_400_000;
/** Every page of ink is read for this, so it runs once a day. */
const EVERY_MS = 24 * 3600_000;
/** A file just added may not be on its page yet (also one from another device). */
const NEW_FILE_MS = 3600_000;
export const UNUSED_SINCE = 'unusedSince';
const CLEANED_AT = 'cleanedAt';

const PAGE = 'page_';
const FILE = 'file_';
const TRASH = 'trash_';
const PAGES_AT_ONCE = 12;
const PARALLEL = 6;

export interface Cleaned {
  files: number;
  pages: number;
  /** Freed in Google Drive. */
  driveBytes: number;
  /** Freed on this device (files only; ink is small). */
  deviceBytes: number;
  /** What exactly, for `only`. */
  keys: string[];
}

export interface CleanupOptions {
  /** Without Drive: only this device is cleaned. `files` is what is in the Noteboard folder. */
  drive?: { client: DriveClient; files: DriveFile[]; trashed?: DriveFile[] };
  /** Remove everything unused now, not only what has been unused for 30 days. */
  now?: boolean;
  /** Nothing but these (the `keys` the user has seen the size of). */
  only?: ReadonlySet<string>;
  onProgress?: (done: number, total: number) => void;
  /** Only count. */
  dryRun?: boolean;
  /** Files in use outside the notes (the clipboard). */
  keep?: Iterable<ID>;
  pause?: () => Promise<void>;
  /** Called with the Drive id of every file removed. */
  onRemoved?: (driveId: string) => void;
  time?: number;
}

const fileIdOf = (f: DriveFile): ID | undefined => (f.name.startsWith(FILE) ? f.appProperties?.fileId : undefined);
const pageIdOf = (f: DriveFile): ID | undefined => (f.name.startsWith(PAGE) ? f.name.slice(PAGE.length).replace(/\.json$/, '') : undefined);

/** True once a day. */
export async function cleanupDue(db: NoteboardDB, time = Date.now()): Promise<boolean> {
  return Math.abs(time - ((await db.getMeta<number>(CLEANED_AT)) ?? 0)) >= EVERY_MS;
}

/** Files used by pages and notebooks that are still there (also in the app's trash), and deleted pages. */
async function survey(db: NoteboardDB, pause: () => Promise<void>, time: number): Promise<{ used: Set<ID>; deadPages: Set<ID>; deleted: Set<ID>; /** Can still be put back: pages in the Trash, and what they and earlier versions of pages need. */ waiting: Set<string> }> {
  const items = await db.items.toArray();
  const deleted = new Set(items.filter((i) => i.deleted).map((i) => i.id));
  const deadPages = new Set<ID>();
  const used = new Set<ID>(await collectionFiles(db));
  const listed = new Set<ID>();
  const inTrash = new Set<ID>();
  const waiting = new Set<string>();
  for (const i of items) {
    if (i.kind !== 'notebook' || i.deleted) continue;
    for (const id of i.pageIds) listed.add(id);
    for (const id of i.deletedPageIds) deadPages.add(id);
    for (const t of i.trashedPages ?? []) if (inPageTrash(t, time)) inTrash.add(t.id);
    for (const r of i.recordings ?? []) used.add(r.fileId);
  }
  for (const id of listed) deadPages.delete(id);
  const live: ID[] = [];
  await db.pages.each((p) => {
    if (deleted.has(p.notebookId)) deadPages.add(p.id);
    if (deadPages.has(p.id)) return;
    live.push(p.id);
    if (p.background) used.add(p.background.fileId);
  });
  for (let i = 0; i < live.length; i += PAGES_AT_ONCE) {
    await pause();
    for (const s of await db.strokes.where('pageId').anyOf(live.slice(i, i + PAGES_AT_ONCE)).toArray()) if (s.image) used.add(s.image.fileId);
  }
  for (const id of inTrash) waiting.add(PAGE + id);
  for (const p of await db.pages.bulkGet([...inTrash])) if (p?.background) waiting.add(FILE + p.background.fileId);
  if (inTrash.size) for (const s of await db.strokes.where('pageId').anyOf([...inTrash]).toArray()) if (s.image) waiting.add(FILE + s.image.fileId);
  await db.versions.each((v) => {
    for (const id of v.files) waiting.add(FILE + id);
  });
  return { used, deadPages, deleted, waiting };
}

export async function cleanUp(db: NoteboardDB, options: CleanupOptions = {}): Promise<Cleaned & { used: Set<ID> }> {
  const time = options.time ?? Date.now();
  const pause = options.pause ?? (async () => undefined);
  const { drive } = options;
  const remote = drive?.files ?? [];
  const { used, deadPages, deleted, waiting } = await survey(db, pause, time);
  const keep = new Set(options.keep ?? []);

  // Notes hidden on another device, which has not finished yet: it may still need their files.
  const items = await db.items.toArray();
  const hiddenHere = new Set((await db.getMeta<ID[]>(HIDDEN_HERE)) ?? []);
  const hidden = new Set(items.filter((i) => isHiddenTombstone(i) && !hiddenHere.has(i.id)).map((i) => i.id));
  const hidingElsewhere = remote.some((f) => pageIdOf(f) && hidden.has(f.appProperties?.notebookId ?? ''));

  const remoteOf = new Map<string, DriveFile[]>();
  const addRemote = (key: string, f: DriveFile) => void remoteOf.set(key, [...(remoteOf.get(key) ?? []), f]);

  const localPages = new Set((await db.pages.toCollection().primaryKeys()) as ID[]);
  const unused = new Set<string>();
  for (const id of deadPages) if (localPages.has(id)) unused.add(PAGE + id);
  for (const f of remote) {
    const page = pageIdOf(f);
    if (!page || !deadPages.has(page)) continue;
    unused.add(PAGE + page);
    addRemote(PAGE + page, f);
  }
  if (!hidingElsewhere) {
    const isUnused = (id: ID) => !used.has(id) && !keep.has(id);
    const tooNew = new Set<ID>();
    for (const f of remote) {
      const id = fileIdOf(f);
      if (!id || !isUnused(id)) continue;
      if (time - Date.parse(f.modifiedTime) < NEW_FILE_MS) tooNew.add(id);
      unused.add(FILE + id);
      addRemote(FILE + id, f);
    }
    // By id, so that large files are not read into memory.
    for (const id of (await db.files.toCollection().primaryKeys()) as ID[]) {
      if (!isUnused(id)) continue;
      // Already in Drive: its time there counts (here it is when this device downloaded it).
      const row = remoteOf.has(FILE + id) ? undefined : await db.files.get(id);
      if (row && time - row.createdAt < NEW_FILE_MS) tooNew.add(id);
      unused.add(FILE + id);
    }
    for (const id of tooNew) unused.delete(FILE + id);
  }

  const before = (await db.getMeta<Record<string, number>>(UNUSED_SINCE)) ?? {};
  const since: Record<string, number> = {};
  // A time in the future means that the clock was wrong: count again from now.
  for (const key of unused) since[key] = before[key] !== undefined && before[key] <= time ? before[key] : time;
  const due = [...unused].filter((key) => !waiting.has(key) && (!options.only || options.only.has(key))).filter((key) => options.now || time - since[key]! >= GRACE_MS);

  const out: Cleaned = { files: 0, pages: 0, driveBytes: 0, deviceBytes: 0, keys: [] };
  const count = async (key: string) => {
    const files = remoteOf.get(key) ?? [];
    out.driveBytes += files.reduce((sum, f) => sum + Number(f.size ?? 0), 0);
    if (key.startsWith(FILE)) {
      out.files++;
      out.deviceBytes += (await db.files.get(key.slice(FILE.length)))?.size ?? 0;
    } else out.pages++;
    out.keys.push(key);
  };
  // What went to the Drive trash when a notebook was deleted: Google still counts it for 30 days.
  const inTrash = (options.now ? (drive?.trashed ?? []) : []).filter((f) => {
    if (options.only && !options.only.has(TRASH + f.id)) return false;
    const page = pageIdOf(f);
    if (waiting.has(page ? PAGE + page : FILE + fileIdOf(f))) return false;
    if (page) return deadPages.has(page) || deleted.has(f.appProperties?.notebookId ?? '');
    const file = fileIdOf(f);
    return !!file && !hidingElsewhere && !used.has(file) && !keep.has(file);
  });

  if (options.dryRun) {
    for (const key of due) await count(key);
    for (const f of inTrash) out.driveBytes += Number(f.size ?? 0);
    out.pages += inTrash.filter(pageIdOf).length;
    out.files += inTrash.filter(fileIdOf).length;
    out.keys.push(...inTrash.map((f) => TRASH + f.id));
    return { ...out, used };
  }
  await db.setMeta(UNUSED_SINCE, since);

  const removeRemote = async (key: string) => {
    for (const f of remoteOf.get(key) ?? []) {
      await drive!.client.deleteFile(f.id);
      options.onRemoved?.(f.id);
    }
    await db.sync.delete(key.startsWith(PAGE) ? `${key}.json` : key);
    delete since[key];
  };
  let done = 0;
  const step = () => options.onProgress?.(++done, due.length + inTrash.length);

  try {
  await inParallel(due.filter((k) => k.startsWith(PAGE)), PARALLEL, async (key) => {
    await pause();
    await count(key);
    const id = key.slice(PAGE.length);
    await removeRemote(key);
    await removePages(db, [id]);
    await db.pageText.delete(id);
    step();
  });
  const dueFiles = due.filter((k) => k.startsWith(FILE)).map((k) => k.slice(FILE.length));
  if (dueFiles.length) {
    await pause();
    // Looked up once more, together with the removal here: something may have been undone or pasted meanwhile.
    const going = await db.transaction('rw', [db.files, db.pages, db.strokes, db.items, db.meta], async () => {
      const again = await filesInUse(db, dueFiles);
      const ids = dueFiles.filter((id) => !again.has(id));
      for (const id of ids) await count(FILE + id);
      await db.files.bulkDelete(ids);
      return ids;
    });
    await inParallel(going, PARALLEL, async (id) => {
      await removeRemote(FILE + id);
      step();
    });
  }
  await inParallel(inTrash, PARALLEL, async (f) => {
    await drive!.client.deleteFile(f.id);
    out.driveBytes += Number(f.size ?? 0);
    if (pageIdOf(f)) out.pages++;
    else out.files++;
    step();
  });
  } finally {
    // What failed keeps its mark and is tried again.
    await db.setMeta(UNUSED_SINCE, since);
  }
  await db.setMeta(CLEANED_AT, time);
  return { ...out, used };
}

/** Files known to be in Drive that are not in the folder any more (another device cleaned up, for example). */
export async function filesMissing(db: NoteboardDB, remote: DriveFile[]): Promise<boolean> {
  const there = new Set(remote.map((f) => f.id));
  return (await db.sync.toArray()).some((r) => r.key.startsWith(FILE) && !there.has(r.fileId));
}

/** Files still used here that are gone from Drive are uploaded again. Returns whether there are any. */
export async function heal(db: NoteboardDB, drive: DriveClient, remote: DriveFile[], used: ReadonlySet<ID>): Promise<boolean> {
  const localOnly = expandLocalOnly(await db.items.toArray(), await getLocalOnlyRoots(db));
  const there = new Set(remote.map(fileIdOf));
  const local = new Set((await db.files.where('uploaded').equals(1).primaryKeys()) as ID[]);
  const rows = new Map((await db.sync.toArray()).filter((r) => r.key.startsWith(FILE)).map((r) => [r.key.slice(FILE.length), r.fileId]));
  const missing = new Set([...rows.keys(), ...[...local].filter((id) => used.has(id))].filter((id) => !there.has(id)));
  if (!missing.size) return false;
  // Used by notes that are in Drive, not only by ones kept on this device.
  const shared = await filesInUse(db, [...missing].filter((id) => local.has(id)), localOnly);
  let again = false;
  for (const id of missing) {
    const known = rows.get(id);
    // The list can be a little behind: ask for the file itself before uploading it twice.
    if (known && (await drive.exists(known))) continue;
    await db.sync.delete(FILE + id);
    if (!shared.has(id)) continue;
    await db.files.update(id, { uploaded: 0 });
    again = true;
  }
  return again;
}

/** Notes that are not in Google Drive: only this device is tidied. */
export async function cleanUpOffline(db: NoteboardDB): Promise<void> {
  if ((await db.getMeta<string>('driveRootId')) || !(await cleanupDue(db))) return;
  await cleanUp(db);
}
