import type { NoteboardDB } from '../db/db';
import type { LibraryItem, Page } from '../model/types';
import { DriveAuthError, DriveClient, type DriveFile } from './drive';
import { mergeLibrary, mergePage, samePageContent } from './merge';
import { EMPTY_PRESETS, mergePresets, readPresets, writePresets, type PresetState } from '../ink/presets';
import { compactPage } from './compact';
import { loadPage, writePage, removePages } from '../db/pages';
import { clearRemovalQueue, expandLocalOnly, getLocalOnlyRoots, takeRemovalQueue } from './localOnly';
import { hiddenChangesWaiting, syncHidden } from '../hidden/sync';
import { filesInUse, GONE_FILES, HIDDEN_HERE, isHiddenTombstone, rescuePages, rescueUnsynced } from '../hidden/transfer';
import { forgetToken, getToken, isConfigured, wasConnected } from './auth';

/**
 * Google Drive is Noteboard's database. Layout inside the visible "Noteboard" Drive folder:
 *   library.json            all folders and notebooks (small)
 *   page_<pageId>.json      one file per page (ink), so syncing one page never re-uploads a notebook
 *   data_<id>.bin           hidden notes, encrypted (src/hidden)
 *
 * Every sync: pull what changed on Drive -> merge into the local copy -> push local changes.
 * Merges never lose ink (see merge.ts), so two devices can write offline and sync later.
 */

export type SyncStatus =
  | { state: 'not-configured' }
  | { state: 'signed-out' }
  | { state: 'needs-sign-in' }
  | { state: 'idle'; lastSyncedAt: number | null }
  /** The user paused automatic syncing ("Sync now" still works). */
  | { state: 'paused'; lastSyncedAt: number | null }
  | { state: 'syncing' }
  | { state: 'offline'; lastSyncedAt: number | null }
  | { state: 'error'; message: string; lastSyncedAt: number | null };

interface LibraryFile {
  format: 1;
  items: LibraryItem[];
  /** Toolbar presets (added later; older files have none). */
  presets?: PresetState;
  /** Files of notes that were hidden: to be removed from every device and from Drive. */
  goneFiles?: string[];
}

const LIBRARY_FILE = 'library.json';
const PAUSED_KEY = 'noteboard.syncPaused';

function readPaused(): boolean {
  try {
    return localStorage.getItem(PAUSED_KEY) === '1';
  } catch {
    return false;
  }
}
const PAGE_PREFIX = 'page_';
const FILE_PREFIX = 'file_';

/** File name ending in Drive (imported PDFs and pictures placed on pages). */
function extensionFor(mime: string): string {
  if (mime === 'application/pdf') return '.pdf';
  if (mime === 'image/jpeg') return '.jpg';
  if (mime.startsWith('audio/mp4')) return '.m4a';
  if (mime.startsWith('audio/webm')) return '.webm';
  if (mime.startsWith('audio/ogg')) return '.ogg';
  const sub = /^image\/([a-z0-9.+-]+)$/.exec(mime)?.[1];
  return sub ? `.${sub.replace('svg+xml', 'svg')}` : '';
}
const AUTO_SYNC_DELAY_MS = 4_000;
/** Drive changes-feed bookmark (see quickCheck). */
const CHANGES_TOKEN = 'driveChangesToken';
/** Even when the changes feed says nothing changed, list the folder this often. */
const FULL_SYNC_EVERY_MS = 15 * 60_000;
/** Files transferred at the same time. */
const PARALLEL = 4;
const PERIODIC_SYNC_MS = 60_000;

export class SyncEngine {
  private status: SyncStatus;
  private listeners = new Set<(s: SyncStatus) => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSyncedAt: number | null = null;
  /** While this returns true (e.g. the user is writing), syncing waits so it never steals frames. */
  private busy: () => boolean = () => false;
  /** Automatic syncing switched off by the user (kept across launches). */
  private paused = readPaused();
  /** When the last complete sync finished (a full one is still done every so often). */
  private lastFullSync = 0;

  constructor(private readonly db: NoteboardDB) {
    this.status = this.restingStatus();
  }

  get current(): SyncStatus {
    return this.status;
  }

  subscribe(listener: (s: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  private set(status: SyncStatus) {
    this.status = status;
    for (const l of this.listeners) l(status);
  }

  private restingStatus(): SyncStatus {
    if (!isConfigured()) return { state: 'not-configured' };
    if (!getToken()) return wasConnected() ? { state: 'needs-sign-in' } : { state: 'signed-out' };
    if (this.paused) return { state: 'paused', lastSyncedAt: this.lastSyncedAt };
    if (!navigator.onLine) return { state: 'offline', lastSyncedAt: this.lastSyncedAt };
    return { state: 'idle', lastSyncedAt: this.lastSyncedAt };
  }

  /** Starts background syncing: on launch, after edits, periodically, and when coming back online. */
  start(): () => void {
    const onOnline = () => this.syncSoon(0);
    const onVisible = () => document.visibilityState === 'visible' && this.syncSoon(0);
    const onHidden = () => document.visibilityState === 'hidden' && !this.paused && void this.syncNow();
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    document.addEventListener('visibilitychange', onHidden);
    const interval = setInterval(() => this.syncSoon(0), PERIODIC_SYNC_MS);
    this.syncSoon(0);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('visibilitychange', onHidden);
      clearInterval(interval);
    };
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Pause or resume automatic syncing. Notes stay safe on this device while paused. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    try {
      localStorage.setItem(PAUSED_KEY, paused ? '1' : '0');
    } catch {
      /* private mode */
    }
    if (paused && this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Always notify, so the pause button updates even while a sync is still finishing.
    this.set(this.running ? { ...this.status } : this.restingStatus());
    if (!paused) this.syncSoon(0);
  }

  deferWhile(busy: () => boolean): void {
    this.busy = busy;
  }

  /** Call after any local edit; batches rapid edits into one sync. */
  syncSoon(delay = AUTO_SYNC_DELAY_MS): void {
    if (this.paused) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.busy()) {
        this.syncSoon(1_500);
        return;
      }
      void this.syncNow();
    }, delay);
  }

  /** Syncs right away. `manual` (the Sync now button) works even while syncing is paused. */
  async syncNow(manual = false): Promise<void> {
    if (this.paused && !manual) {
      this.set(this.restingStatus());
      return;
    }
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const token = getToken();
    if (!isConfigured() || !token) {
      this.set(this.restingStatus());
      return;
    }
    if (!navigator.onLine) {
      this.set({ state: 'offline', lastSyncedAt: this.lastSyncedAt });
      return;
    }
    this.set({ state: 'syncing' });
    this.running = this.run(new DriveClient(token))
      .then(() => {
        this.lastSyncedAt = Date.now();
        this.set(this.restingStatus());
      })
      .catch((error: unknown) => {
        if (error instanceof DriveAuthError) {
          forgetToken();
          this.set({ state: 'needs-sign-in' });
        } else if (!navigator.onLine || error instanceof TypeError) {
          this.set({ state: 'offline', lastSyncedAt: this.lastSyncedAt });
        } else {
          this.set({ state: 'error', message: error instanceof Error ? error.message : String(error), lastSyncedAt: this.lastSyncedAt });
        }
      })
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.syncSoon(0);
        }
      });
    return this.running;
  }

  /** Runs `work` while no sync is running and none can start (moving notes in or out of hiding). */
  async exclusive<T>(work: () => Promise<T>): Promise<T> {
    while (this.running) await this.running;
    let release = () => {};
    this.running = new Promise<void>((resolve) => (release = resolve));
    try {
      return await work();
    } finally {
      this.running = null;
      this.again = false;
      release();
      this.syncSoon(0);
    }
  }

  /** A sync already running steps aside between files while the Pencil is in use. */
  private async pauseWhileBusy(): Promise<void> {
    while (this.busy()) await new Promise((r) => setTimeout(r, 400));
  }

  /** Anything on this device waiting to go up to Drive? */
  private async hasLocalChanges(): Promise<boolean> {
    const db = this.db;
    if ((await db.pages.where('dirty').equals(1).count()) > 0) return true;
    if ((await db.files.where('uploaded').equals(0).count()) > 0) return true;
    if (((await db.getMeta<string[]>('driveRemovalQueue')) ?? []).length > 0) return true;
    if (await hiddenChangesWaiting(db)) return true;
    const rev = (await db.getMeta<number>('libraryRev')) ?? 0;
    return rev !== (await db.getMeta<number>('libraryPushedRev'));
  }

  /**
   * Cheap check before a full sync: asks Drive's changes feed whether any Noteboard file changed
   * (one small request). Returns 'unchanged' when there is nothing to do at all, otherwise the
   * bookmark to store after the full sync. Changes this device made itself are recognised (same
   * modified time as recorded) and ignored.
   */
  private async quickCheck(drive: DriveClient, rootId: string): Promise<{ unchanged: boolean; next: string | null }> {
    const db = this.db;
    const token = await db.getMeta<string>(CHANGES_TOKEN);
    const fresh = Date.now() - this.lastFullSync < FULL_SYNC_EVERY_MS;
    if (!token) return { unchanged: false, next: await drive.startPageToken().catch(() => null) };
    try {
      const { files, removed, next } = await drive.changesSince(token);
      let foreign = removed > 0;
      for (const f of files) {
        if (foreign) break;
        if (f.id === rootId) {
          if (f.trashed) foreign = true;
          continue;
        }
        if (!f.parents?.includes(rootId)) continue;
        const key = f.name.startsWith(FILE_PREFIX) && f.appProperties?.fileId ? `${FILE_PREFIX}${f.appProperties.fileId}` : f.name;
        const seen = await db.sync.get(key);
        if (!seen || seen.remoteModified !== f.modifiedTime || f.trashed) foreign = true;
      }
      if (!foreign && fresh && !(await this.hasLocalChanges())) {
        await db.setMeta(CHANGES_TOKEN, next);
        return { unchanged: true, next };
      }
      return { unchanged: false, next };
    } catch {
      // Token expired or the changes feed isn't available: do a full sync and start over.
      return { unchanged: false, next: await drive.startPageToken().catch(() => null) };
    }
  }

  /** Runs `work` on every item, at most `limit` at a time (Drive is much faster in parallel). */
  private async pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const item = items[next++]!;
        await work(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  }

  private async run(drive: DriveClient): Promise<void> {
    const db = this.db;
    let rootId = await db.getMeta<string>('driveRootId');
    if (!rootId) {
      rootId = await drive.ensureRootFolder();
      await db.setMeta('driveRootId', rootId);
    }

    const check = await this.quickCheck(drive, rootId);
    if (check.unchanged) return;
    await this.fullSync(drive, rootId);
    // Only after a complete sync: the next check starts from here.
    if (check.next) await db.setMeta(CHANGES_TOKEN, check.next);
    this.lastFullSync = Date.now();
  }

  private async fullSync(drive: DriveClient, rootId: string): Promise<void> {
    const db = this.db;
    let remoteFiles: DriveFile[];
    let libraryForcePush = false;
    try {
      remoteFiles = await drive.listFolder(rootId);
    } catch (error) {
      // The folder may have been deleted by the user; recreate it on the next run.
      await db.setMeta('driveRootId', undefined);
      throw error;
    }
    const remoteByName = new Map(remoteFiles.map((f) => [f.name, f]));

    // "Keep on this iPad only": these items (and everything inside them) never leave this device.
    const localOnly = expandLocalOnly(await db.items.toArray(), await getLocalOnlyRoots(db));
    const shared = (i: LibraryItem) => !localOnly.has(i.id);
    const localOnlyNotebooks = [...localOnly];
    const localOnlyFiles = new Set<string>();
    if (localOnlyNotebooks.length) {
      const pages = await db.pages.where('notebookId').anyOf(localOnlyNotebooks).toArray();
      for (const p of pages) {
        if (p.background) localOnlyFiles.add(p.background.fileId);
      }
      // Pictures placed on those pages stay on this iPad too.
      if (pages.length) {
        const ink = await db.strokes.where('pageId').anyOf(pages.map((p) => p.id)).toArray();
        for (const s of ink) if (s.image) localOnlyFiles.add(s.image.fileId);
      }
    }

    // Items just marked "this iPad only": take their pages and PDFs out of Google Drive.
    const removal = await takeRemovalQueue(db);
    if (removal.length) {
      const inside = expandLocalOnly(await db.items.toArray(), new Set(removal));
      for (const file of remoteFiles) {
        const nb = file.appProperties?.notebookId;
        const pdf = file.appProperties?.fileId;
        const isPage = file.name.startsWith(PAGE_PREFIX) && nb && inside.has(nb);
        const isPdf = file.name.startsWith(FILE_PREFIX) && pdf && localOnlyFiles.has(pdf);
        if (!isPage && !isPdf) continue;
        await drive.trash(file.id);
        await db.sync.delete(isPdf ? `${FILE_PREFIX}${pdf}` : file.name);
      }
      await clearRemovalQueue(db, removal);
      // The library list is re-uploaded below without them.
      libraryForcePush = true;
    }

    // 0. Hidden notes, first: the readable copies in Drive are only removed (below) once the
    // encrypted ones are there. If this fails, the sync stops here.
    await syncHidden(db, drive, rootId, remoteFiles);

    // 1. Library: pull + merge.
    const libraryRemote = remoteByName.get(LIBRARY_FILE);
    let libraryNeedsPush = !libraryRemote || libraryForcePush;
    if (libraryRemote) {
      const seen = await db.sync.get(LIBRARY_FILE);
      if (seen?.remoteModified !== libraryRemote.modifiedTime) {
        const remote = await drive.downloadJson<LibraryFile>(libraryRemote.id);
        const goneHere = (await db.getMeta<string[]>(GONE_FILES)) ?? [];
        const goneAll = [...new Set([...goneHere, ...(remote.goneFiles ?? [])])];
        if (goneAll.length > goneHere.length) await db.setMeta(GONE_FILES, goneAll);
        if (goneAll.length > (remote.goneFiles ?? []).length) libraryNeedsPush = true;
        await db.transaction('rw', [db.items, db.pages, db.strokes, db.meta, db.pageText], async () => {
          // Local-only items are neither sent nor overwritten by what's in Drive.
          const local = (await db.items.toArray()).filter(shared);
          const result = mergeLibrary(local, (remote.items ?? []).filter(shared));
          if (result.localChanged) {
            await db.items.bulkPut(result.merged);
            // Items purged on another device: drop their local pages too.
            for (const item of result.merged) {
              if (item.deleted && item.kind === 'notebook') {
                // Hidden on another device while ink written here was not in Drive yet: keep that.
                if (isHiddenTombstone(item)) {
                  await rescueUnsynced(db, item.id);
                  await db.pageText.where('notebookId').equals(item.id).delete();
                }
                await removePages(db, (await db.pages.where('notebookId').equals(item.id).primaryKeys()) as string[]);
              }
            }
          }
          if (result.remoteChanged) libraryNeedsPush = true;
        });
        // Toolbar presets travel in the same file.
        const presetMerge = mergePresets(await readPresets(db), remote.presets ?? EMPTY_PRESETS);
        if (presetMerge.localChanged) await writePresets(presetMerge.merged, db, false);
        if (presetMerge.remoteChanged) libraryNeedsPush = true;
        await db.sync.put({ key: LIBRARY_FILE, fileId: libraryRemote.id, remoteModified: libraryRemote.modifiedTime });
      }
    }

    // 2. Pages: pull + merge everything that changed on Drive since we last looked.
    const deletedItems = (await db.items.toArray()).filter((i) => i.kind === 'notebook' && i.deleted);
    const deletedNotebooks = new Set(deletedItems.map((i) => i.id));
    const hiddenNotebooks = new Set(deletedItems.filter(isHiddenTombstone).map((i) => i.id));
    const hiddenHere = new Set((await db.getMeta<string[]>(HIDDEN_HERE)) ?? []);
    const toPull: DriveFile[] = [];
    for (const file of remoteFiles) {
      if (!file.name.startsWith(PAGE_PREFIX)) continue;
      const notebookId = file.appProperties?.notebookId;
      if (notebookId && localOnly.has(notebookId)) continue;
      if (notebookId && deletedNotebooks.has(notebookId)) {
        if (hiddenNotebooks.has(notebookId)) {
          // Left to the device that hid it: only that one knows which version it hid.
          if (!hiddenHere.has(notebookId)) continue;
          // Written on another device and not seen here before hiding: keep it, then delete.
          if ((await db.sync.get(file.name))?.remoteModified !== file.modifiedTime) await rescuePages(db, [await drive.downloadJson<Page>(file.id)]);
          // For good, as the Drive trash would keep a readable copy.
          await drive.deleteFile(file.id);
        } else await drive.trash(file.id);
        await db.sync.delete(file.name);
        continue;
      }
      const seen = await db.sync.get(file.name);
      if (seen?.remoteModified !== file.modifiedTime) toPull.push(file);
    }
    await this.pool(toPull, PARALLEL, async (file) => {
      await this.pauseWhileBusy();
      const remote = await drive.downloadJson<Page>(file.id);
      await db.transaction('rw', db.pages, db.strokes, async () => {
        const local = await loadPage(db, remote.id);
        if (!local) {
          await writePage(db, { ...remote, dirty: 0 });
          return;
        }
        const merged = mergePage(local, remote);
        await writePage(db, { ...merged, dirty: samePageContent(merged, remote) ? 0 : 1 });
      });
      await db.sync.put({ key: file.name, fileId: file.id, remoteModified: file.modifiedTime });
    });

    // 3. Push the library if it changed locally (revision counter guards against edits mid-upload).
    const rev = (await db.getMeta<number>('libraryRev')) ?? 0;
    const pushedRev = await db.getMeta<number>('libraryPushedRev');
    if (libraryNeedsPush || rev !== pushedRev) {
      await this.pauseWhileBusy();
      const data: LibraryFile = { format: 1, items: (await db.items.toArray()).filter(shared), presets: await readPresets(db), goneFiles: (await db.getMeta<string[]>(GONE_FILES)) ?? [] };
      const known = await db.sync.get(LIBRARY_FILE);
      const saved = known
        ? await drive.updateJson(known.fileId, data)
        : await drive.createJson(rootId, LIBRARY_FILE, data, { kind: 'library' });
      await db.sync.put({ key: LIBRARY_FILE, fileId: saved.id, remoteModified: saved.modifiedTime });
      await db.setMeta('libraryPushedRev', rev);
    }

    // 3b. Imported PDFs: upload new ones (before the pages that use them), download missing ones.
    const localFiles = new Set((await db.files.toCollection().primaryKeys()) as string[]);
    // PDFs, pictures and recordings of hidden notes: out of Drive and off this device, unless
    // another notebook uses them too.
    const gone = new Set((await db.getMeta<string[]>(GONE_FILES)) ?? []);
    const goneFound = [...gone].filter((id) => localFiles.has(id) || remoteFiles.some((f) => f.name.startsWith(FILE_PREFIX) && f.appProperties?.fileId === id));
    for (const id of await filesInUse(db, goneFound)) gone.delete(id);
    for (const id of goneFound) {
      if (!gone.has(id)) continue;
      for (const f of remoteFiles) if (f.name.startsWith(FILE_PREFIX) && f.appProperties?.fileId === id) await drive.deleteFile(f.id);
      await db.sync.delete(`${FILE_PREFIX}${id}`);
      await db.files.delete(id);
      localFiles.delete(id);
    }
    for (const file of await db.files.where('uploaded').equals(0).toArray()) {
      if (localOnlyFiles.has(file.id)) continue;
      const saved = await drive.createBinary(rootId, `${FILE_PREFIX}${file.id}${extensionFor(file.mime)}`, file.data, file.mime, {
        kind: 'file',
        fileId: file.id,
        name: file.name.slice(0, 100),
      });
      await db.sync.put({ key: `${FILE_PREFIX}${file.id}`, fileId: saved.id, remoteModified: saved.modifiedTime });
      await db.files.update(file.id, { uploaded: 1 });
    }
    for (const remote of remoteFiles) {
      const fileId = remote.appProperties?.fileId;
      if (!remote.name.startsWith(FILE_PREFIX) || !fileId || localFiles.has(fileId) || gone.has(fileId)) continue;
      const data = await drive.downloadBlob(remote.id);
      await db.files.put({
        id: fileId,
        name: remote.appProperties?.name ?? remote.name,
        mime: data.type || 'application/pdf',
        size: data.size,
        data,
        createdAt: Date.now(),
        uploaded: 1,
      });
      await db.sync.put({ key: `${FILE_PREFIX}${fileId}`, fileId: remote.id, remoteModified: remote.modifiedTime });
    }

    // 4. Push dirty pages.
    const dirty = (await db.pages.where('dirty').equals(1).toArray()).filter(
      (record) => !deletedNotebooks.has(record.notebookId) && !localOnly.has(record.notebookId),
    );
    await this.pool(dirty, PARALLEL, async (record) => {
      await this.pauseWhileBusy();
      const page = await loadPage(db, record.id);
      if (!page) return;
      const name = `${PAGE_PREFIX}${page.id}.json`;
      const known = await db.sync.get(name);
      // Older pages get compacted on their next upload.
      const upload: Page = { ...compactPage(page), dirty: 0 };
      const saved = known
        ? await drive.updateJson(known.fileId, upload)
        : await drive.createJson(rootId, name, upload, { kind: 'page', notebookId: page.notebookId });
      await db.sync.put({ key: name, fileId: saved.id, remoteModified: saved.modifiedTime });
      // Only mark clean if nothing was written to the page while it uploaded.
      await db.pages
        .where('id')
        .equals(page.id)
        .modify((p) => {
          if (p.updatedAt === page.updatedAt) p.dirty = 0;
        });
    });
  }
}
