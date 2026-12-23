import type { NoteboardDB } from '../db/db';
import type { LibraryItem, Page } from '../model/types';
import { DriveAuthError, DriveClient, DriveError, propertyText, type DriveFile } from './drive';
import { isShared, takeIn, type ReadPdf } from './inbox';
import { mergeLibrary, mergePage, samePageContent } from './merge';
import { collectionFiles, COLLECTIONS_KEY, mergeCollections, readCollections, type Collections } from '../db/collections';
import { EMPTY_PRESETS, mergePresets, readPresets, writePresets, type PresetState } from '../ink/presets';
import { compactPage } from './compact';
import { loadPage, writePage, removePages } from '../db/pages';
import { keepVersion, pruneVersions } from '../db/versions';
import { clearRemovalQueue, expandLocalOnly, getLocalOnlyRoots, takeRemovalQueue } from './localOnly';
import { hiddenChangesWaiting, syncHidden } from '../hidden/sync';
import { filesInUse, GONE_FILES, HIDDEN_HERE, isHiddenTombstone, rescuePages, rescueUnsynced } from '../hidden/transfer';
import { cleanUp, cleanupDue, filesMissing, heal, type Cleaned, type CleanupOptions } from './cleanup';
import { stopSharesOfDeleted, syncShares } from '../share/share';
import { inParallel } from './pool';
import { ensureToken, forgetToken, getToken, hasSession, isConfigured, wasConnected } from './auth';

/**
 * Google Drive is Noteboard's database. Layout inside the visible "Noteboard" Drive folder:
 *   library.json            all folders and notebooks (small)
 *   page_<pageId>.json      one file per page (ink), so syncing one page never re-uploads a notebook
 *   data_<id>.bin           hidden notes, encrypted (src/hidden)
 *   shared_<id>_<name>.pdf  a PDF from the "Add to Noteboard" shortcut, not taken in yet (inbox.ts)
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
  | { state: 'syncing'; done?: number; total?: number }
  /** Signed in with another Google account than the one these notes are in: waits for the user. */
  | { state: 'account-changed'; email: string; previous: string | null; /** That account has its own library on this device. */ kept?: true }
  | { state: 'offline'; lastSyncedAt: number | null }
  | { state: 'error'; message: string; lastSyncedAt: number | null };

interface LibraryFile {
  format: 1;
  items: LibraryItem[];
  /** Toolbar presets (added later; older files have none). */
  presets?: PresetState;
  /** Favourite colours, stickers, papers and smart folders (added later). */
  collections?: Partial<Collections>;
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
  if (mime === 'application/json') return '.json';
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
/** Share links made on other devices are looked for this often, and at launch. */
const SHARES_EVERY_MS = 10 * 60_000;
/** Files transferred at the same time. */
const PARALLEL = 6;
const PERIODIC_SYNC_MS = 60_000;
/** The Google account (e-mail) the bookkeeping below belongs to. */
export const DRIVE_ACCOUNT = 'driveAccount';

class AccountChangedError extends Error {
  constructor(readonly email: string, readonly previous: string | null, readonly kept: boolean) {
    super('Signed in with another Google account.');
  }
}

/** Files that never leave this device; what a sticker or paper has is synced with it. */
async function filesKept(db: NoteboardDB, localOnly: ReadonlySet<string>): Promise<Set<string>> {
  const files = await filesOf(db, localOnly);
  if (files.size) for (const id of await collectionFiles(db)) files.delete(id);
  return files;
}

/** PDFs, pictures and recordings of these notebooks. */
async function filesOf(db: NoteboardDB, notebooks: ReadonlySet<string>): Promise<Set<string>> {
  const out = new Set<string>();
  if (!notebooks.size) return out;
  const pages = await db.pages.where('notebookId').anyOf([...notebooks]).toArray();
  for (const p of pages) if (p.background) out.add(p.background.fileId);
  if (pages.length) {
    const ink = await db.strokes.where('pageId').anyOf(pages.map((p) => p.id)).toArray();
    for (const s of ink) if (s.image) out.add(s.image.fileId);
  }
  for (const item of await db.items.bulkGet([...notebooks])) {
    if (item?.kind === 'notebook') for (const r of item.recordings ?? []) out.add(r.fileId);
  }
  return out;
}

/** Where the notes on this device are, so nobody loses the ones that are nowhere else. */
export interface NotesWhere {
  /** Pages that are in Google Drive as well. */
  safe: number;
  /** Pages (also hidden ones) and files not uploaded yet. */
  waiting: number;
  /** Pages of notebooks marked "Keep on this iPad only". */
  localOnly: number;
  /** Other changes not uploaded yet: names, folders, settings. */
  changes: boolean;
}

export async function whereNotesAre(db: NoteboardDB): Promise<NotesWhere> {
  const items = await db.items.toArray();
  const localOnly = expandLocalOnly(items, await getLocalOnlyRoots(db));
  const notebooks = new Set(items.filter((i) => !i.deleted).map((i) => i.id));
  const out: NotesWhere = { safe: 0, waiting: 0, localOnly: 0, changes: false };
  await db.pages.each((p) => {
    if (!notebooks.has(p.notebookId)) return;
    if (localOnly.has(p.notebookId)) out.localOnly++;
    else if (p.dirty) out.waiting++;
    else out.safe++;
  });
  const keep = await filesKept(db, localOnly);
  const files = (await db.files.where('uploaded').equals(0).primaryKeys()) as string[];
  out.waiting += files.filter((id) => !keep.has(id)).length;
  out.waiting += await db.vault.where('dirty').equals(1).filter((r) => !r.removed).count();
  out.changes = items.length > 0 && ((await db.getMeta<number>('libraryRev')) ?? 0) !== (await db.getMeta<number>('libraryPushedRev'));
  return out;
}

export class SyncEngine {
  private status: SyncStatus;
  private listeners = new Set<(s: SyncStatus) => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSyncedAt: number | null = null;
  /** While this returns true (e.g. the user is writing), syncing waits so it never steals frames. */
  private busy: () => boolean = () => false;
  /** Files in use outside the notes (on the clipboard): never cleaned up. */
  private keep: () => Iterable<string> = () => [];
  /** Work waiting for its turn (`afterPull`): a running sync leaves its uploads for later. */
  private waiting = 0;
  /** Notebooks being encrypted: their readable pages and files are not uploaded any more. */
  private held = new Set<string>();
  /** Automatic syncing switched off by the user (kept across launches). */
  private paused = readPaused();
  /** When the last complete sync finished (a full one is still done every so often). */
  private lastFullSync = 0;
  private sharesSeen = 0;
  /** What is in the Noteboard folder: listed once, then kept up to date from the changes feed. */
  private listing: Map<string, DriveFile> | null = null;
  /** The sign-in whose Google account was already checked. */
  private checkedToken: string | null = null;

  /** Reads a PDF from the shortcut (pdf.js is loaded only then). */
  readPdf: ReadPdf = async (data, fileId) => (await import('../pdf/pdf')).readPdfPages(data, fileId);
  /** Tells the user about PDFs from the shortcut. */
  notify: (notice: { text: string; failed: boolean }) => void = () => undefined;

  /** `keptElsewhere`: this account's notes are in another library on this device (db/libraries.ts). */
  constructor(private readonly db: NoteboardDB, private readonly keptElsewhere: (email: string) => boolean = () => false) {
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
    if (!getToken() && !hasSession()) return wasConnected() ? { state: 'needs-sign-in' } : { state: 'signed-out' };
    if (this.paused) return { state: 'paused', lastSyncedAt: this.lastSyncedAt };
    if (!navigator.onLine) return { state: 'offline', lastSyncedAt: this.lastSyncedAt };
    return { state: 'idle', lastSyncedAt: this.lastSyncedAt };
  }

  /** Starts background syncing: on launch, after edits, periodically, and when coming back online. */
  start(): () => void {
    const onOnline = () => this.syncSoon(0);
    // The token is renewed even while syncing is paused, as sharing and search use it too.
    const tick = () => {
      void ensureToken().catch(() => undefined);
      this.syncSoon(0);
    };
    const onVisible = () => document.visibilityState === 'visible' && tick();
    const onHidden = () => document.visibilityState === 'hidden' && !this.paused && void this.syncNow();
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    document.addEventListener('visibilitychange', onHidden);
    const interval = setInterval(tick, PERIODIC_SYNC_MS);
    tick();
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

  keepFiles(keep: () => Iterable<string>): void {
    this.keep = keep;
  }

  /**
   * "Free up space": removes everything deleted notes left behind, at once and for good.
   * `dryRun` only counts it. Syncs first, so that what other devices use is known.
   */
  async freeSpace(dryRun: boolean, options: Pick<CleanupOptions, 'only' | 'onProgress'> = {}): Promise<Cleaned> {
    return this.afterPull(async () => {
      const state = this.status.state;
      const token = state === 'idle' || state === 'paused' ? await ensureToken() : null;
      if (!token) throw new Error('Noteboard could not sync with Google Drive.');
      const client = new DriveClient(token);
      const rootId = await this.rootFolder(client);
      const [files, trashed] = [await client.listFolder(rootId), await client.listFolder(rootId, true)];
      // Read again by the next sync, as files are removed here.
      if (!dryRun) this.listing = null;
      return cleanUp(this.db, { drive: { client, files, trashed }, now: true, dryRun, keep: this.keep(), pause: () => this.pauseWhileBusy(), ...options });
    });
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
    if (!isConfigured() || (!getToken() && !hasSession())) {
      this.set(this.restingStatus());
      return;
    }
    if (!navigator.onLine) {
      this.set({ state: 'offline', lastSyncedAt: this.lastSyncedAt });
      return;
    }
    // The regular check for news stays quiet: "Syncing" shows only when there is something to do.
    if (manual || !this.lastSyncedAt) this.set({ state: 'syncing' });
    this.running = ensureToken()
      .then(async (token) => {
        if (token) {
          await this.run(new DriveClient(token));
          this.lastSyncedAt = Date.now();
        }
        this.set(this.restingStatus());
      })
      .catch((error: unknown) => {
        if (error instanceof DriveAuthError) {
          forgetToken();
          this.set({ state: 'needs-sign-in' });
        } else if (error instanceof AccountChangedError) {
          this.set({ state: 'account-changed', email: error.email, previous: error.previous, ...(error.kept ? { kept: true as const } : {}) });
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

  /**
   * Like `exclusive`, with the latest changes from other devices if they can be had. Uploads are
   * left for afterwards, so it does not wait for a long sync to finish.
   */
  async afterPull<T>(work: () => Promise<T>): Promise<T> {
    this.waiting++;
    try {
      await this.syncNow(true);
      return await this.exclusive(work);
    } finally {
      this.waiting--;
    }
  }

  /** Keeps these notebooks (readable) from being uploaded while they are encrypted. */
  hold(notebooks: Iterable<string>): () => void {
    const ids = [...notebooks];
    for (const id of ids) this.held.add(id);
    return () => {
      for (const id of ids) this.held.delete(id);
    };
  }

  /** Resolves when the Pencil is not in use. */
  whenQuiet = () => this.pauseWhileBusy();

  /** A sync already running steps aside between files while the Pencil is in use. */
  private async pauseWhileBusy(): Promise<void> {
    while (this.busy()) await new Promise((r) => setTimeout(r, 400));
  }

  /** Anything on this device waiting to go up to Drive? */
  private async hasLocalChanges(): Promise<boolean> {
    const db = this.db;
    // Pages that never go to Drive (kept on this iPad, or of deleted notebooks) do not count:
    // they stay marked as changed, and made every check a full sync.
    const items = await db.items.toArray();
    const localOnly = expandLocalOnly(items, await getLocalOnlyRoots(db));
    const deleted = new Set(items.filter((i) => i.deleted).map((i) => i.id));
    const waits = (p: { notebookId: string }) => !localOnly.has(p.notebookId) && !deleted.has(p.notebookId);
    if ((await db.pages.where('dirty').equals(1).filter(waits).count()) > 0) return true;
    const newFiles = (await db.files.where('uploaded').equals(0).primaryKeys()) as string[];
    if (newFiles.length) {
      const keep = await filesKept(this.db, localOnly);
      if (newFiles.some((id) => !keep.has(id))) return true;
    }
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
      // Files this device still knows about. Others that disappeared do not matter: they are ones
      // it deleted itself, or the temporary documents search makes to read handwriting (which
      // used to start a full sync each time, which started the search again, without end).
      const known = files.length || removed.length ? new Set((await db.sync.toArray()).map((r) => r.fileId)) : new Set<string>();
      let foreign = removed.some((id) => id === rootId || known.has(id));
      for (const id of removed) this.listing?.delete(id);
      if (removed.includes(rootId)) this.listing = null;
      for (const f of files) {
        if (f.id === rootId) {
          if (f.trashed) {
            foreign = true;
            this.listing = null;
          }
          continue;
        }
        if (!f.parents?.includes(rootId)) continue;
        if (f.trashed) {
          this.listing?.delete(f.id);
          if (known.has(f.id)) foreign = true;
          continue;
        }
        this.listing?.set(f.id, { id: f.id, name: f.name, modifiedTime: f.modifiedTime, appProperties: f.appProperties });
        const key = f.name.startsWith(FILE_PREFIX) && f.appProperties?.fileId ? `${FILE_PREFIX}${f.appProperties.fileId}` : f.name;
        const seen = await db.sync.get(key);
        if (!seen || seen.remoteModified !== f.modifiedTime) foreign = true;
      }
      if (!foreign && fresh && !(await this.hasLocalChanges())) {
        await db.setMeta(CHANGES_TOKEN, next);
        return { unchanged: true, next };
      }
      if (!fresh) this.listing = null;
      return { unchanged: false, next };
    } catch {
      // Token expired or the changes feed isn't available: do a full sync and start over.
      this.listing = null;
      return { unchanged: false, next: await drive.startPageToken().catch(() => null) };
    }
  }

  private async run(drive: DriveClient): Promise<void> {
    const db = this.db;
    await this.checkAccount(drive);
    const rootId = await this.rootFolder(drive);

    const check = await this.quickCheck(drive, rootId);
    if (check.unchanged) return;
    this.set({ state: 'syncing' });
    await this.fullSync(drive, rootId);
    // Only after a complete sync: the next check starts from here.
    if (check.next) await db.setMeta(CHANGES_TOKEN, check.next);
    this.lastFullSync = Date.now();
  }

  private async rootFolder(drive: DriveClient): Promise<string> {
    let rootId = await this.db.getMeta<string>('driveRootId');
    if (!rootId) {
      rootId = await drive.ensureRootFolder();
      await this.db.setMeta('driveRootId', rootId);
    }
    return rootId;
  }

  /**
   * File ids, the folder and the "already uploaded" marks belong to one Google account. With
   * another account they lead nowhere (error 404), and notes marked as uploaded would silently
   * be missing there. So every new sign-in is checked, and notes never move to another account
   * unless the user agrees (`useThisAccount`).
   */
  private async checkAccount(drive: DriveClient): Promise<void> {
    const token = getToken();
    if (token && token === this.checkedToken) return;
    const db = this.db;
    const { email } = await drive.about();
    const previous = (await db.getMeta<string>(DRIVE_ACCOUNT)) ?? null;
    if (previous !== email && this.keptElsewhere(email)) throw new AccountChangedError(email, previous, true);
    let changed = previous !== null && previous !== email;
    if (previous === null) {
      // Synced before accounts were remembered: see whether the known files are in this Drive.
      const rows = await db.sync.toArray();
      if (rows.length) {
        const rootId = await this.rootFolder(drive);
        const here = new Set(
          (await drive.listFolder(rootId).catch((error: unknown) => {
            if (error instanceof DriveError && error.status === 404) return [];
            throw error;
          })).map((f) => f.id),
        );
        const missing = rows.filter((r) => !here.has(r.fileId));
        changed = missing.length === rows.length;
        if (!changed && missing.length) await this.uploadAgain(missing.map((r) => r.key));
      }
    }
    if (changed) {
      const empty = (await db.items.filter((i) => !i.deleted).count()) === 0 && (await db.vault.count()) === 0;
      if (!empty) throw new AccountChangedError(email, previous, false);
      await this.forgetDrive();
    }
    await db.setMeta(DRIVE_ACCOUNT, email);
    this.checkedToken = token;
  }

  /** The user chose to keep the notes on this device in the Google account now signed in. */
  async useThisAccount(): Promise<void> {
    const status = this.status;
    if (status.state !== 'account-changed') return;
    await this.forgetDrive();
    await this.db.setMeta(DRIVE_ACCOUNT, status.email);
    await this.syncNow(true);
  }

  /** Starts over with Drive: everything on this device counts as not uploaded yet. */
  private async forgetDrive(): Promise<void> {
    const db = this.db;
    this.listing = null;
    this.lastFullSync = 0;
    this.sharesSeen = 0;
    await db.transaction('rw', [db.sync, db.meta, db.pages, db.files, db.vault], async () => {
      await db.sync.clear();
      await db.meta.bulkDelete(['driveRootId', CHANGES_TOKEN, 'libraryPushedRev', 'driveRemovalQueue']);
      await db.pages.toCollection().modify({ dirty: 1 });
      await db.files.toCollection().modify({ uploaded: 0 });
      await db.vault.filter((r) => !!r.removed).delete();
      await db.vault.toCollection().modify((r) => {
        r.dirty = 1;
        r.v++;
      });
    });
  }

  /** These files are not in Drive (any more): upload them again from this device. */
  private async uploadAgain(keys: string[]): Promise<void> {
    const db = this.db;
    await db.transaction('rw', [db.sync, db.meta, db.pages, db.files, db.vault], async () => {
      for (const key of keys) {
        await db.sync.delete(key);
        if (key === LIBRARY_FILE) await db.meta.delete('libraryPushedRev');
        else if (key.startsWith(PAGE_PREFIX)) await db.pages.update(key.slice(PAGE_PREFIX.length, -'.json'.length), { dirty: 1 });
        else if (key.startsWith(FILE_PREFIX)) await db.files.update(key.slice(FILE_PREFIX.length), { uploaded: 0 });
        else if (key.startsWith('data_')) {
          await db.vault.where('id').equals(key.slice('data_'.length, -'.bin'.length)).modify((r) => {
            r.dirty = 1;
            r.v++;
          });
        }
      }
    });
  }

  /** Replaces a Drive file, or makes it anew when it is gone (deleted in Drive, for example). */
  private async save(drive: DriveClient, known: string | undefined, rootId: string, name: string, data: unknown, properties: Record<string, string>): Promise<DriveFile> {
    if (known) {
      try {
        return await drive.updateJson(known, data);
      } catch (error) {
        if (!(error instanceof DriveError && error.status === 404)) throw error;
      }
    }
    return drive.createJson(rootId, name, data, properties);
  }

  private async fullSync(drive: DriveClient, folderId: string): Promise<void> {
    const db = this.db;
    let rootId = folderId;
    let libraryForcePush = false;
    if (!this.listing) {
      let list: DriveFile[];
      try {
        list = await drive.listFolder(rootId);
      } catch (error) {
        if (!(error instanceof DriveError && error.status === 404)) throw error;
        list = [];
      }
      // The user deleted the Noteboard folder in Drive: make it again, with everything in it.
      if (!list.length && (await db.sync.count()) > 0) {
        await this.forgetDrive();
        rootId = await this.rootFolder(drive);
        list = await drive.listFolder(rootId);
      }
      this.listing = new Map(list.map((f) => [f.id, f]));
    }
    const remoteFiles = [...this.listing.values()];
    let total = 0;
    let done = 0;
    const expect = (count: number) => void (total += count);
    const step = () => {
      done++;
      if (total > 3) this.set({ state: 'syncing', done, total });
    };
    const remoteByName = new Map(remoteFiles.map((f) => [f.name, f]));

    // "Keep on this iPad only": these items (and everything inside them) never leave this device.
    const localOnly = expandLocalOnly(await db.items.toArray(), await getLocalOnlyRoots(db));
    const shared = (i: LibraryItem) => !localOnly.has(i.id);
    // Pictures and PDFs placed on those pages stay on this iPad too.
    const localOnlyFiles = await filesKept(this.db, localOnly);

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

    // Recordings of notebooks kept on this iPad used to be uploaded by mistake: take them out.
    const voices = new Set(
      (await db.items.bulkGet([...localOnly])).flatMap((i) => (i?.kind === 'notebook' ? (i.recordings ?? []).map((r) => r.fileId) : [])),
    );
    const stray = remoteFiles.filter((f) => f.name.startsWith(FILE_PREFIX) && voices.has(f.appProperties?.fileId ?? ''));
    if (stray.length) {
      const shared = await filesInUse(db, voices, localOnly);
      for (const file of stray) {
        const id = file.appProperties!.fileId!;
        if (shared.has(id) || !(await db.sync.get(`${FILE_PREFIX}${id}`))) continue;
        await drive.trash(file.id);
        await db.sync.delete(`${FILE_PREFIX}${id}`);
      }
    }

    // 0. Hidden notes, first: the readable copies in Drive are only removed (below) once the
    // encrypted ones are there. If this fails, the sync stops here.
    await syncHidden(db, drive, rootId, remoteFiles, { expect, step, pause: () => this.pauseWhileBusy() });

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
        // Also earlier versions of notes that were hidden or deleted on another device.
        await pruneVersions(db);
        // Toolbar presets travel in the same file.
        const presetMerge = mergePresets(await readPresets(db), remote.presets ?? EMPTY_PRESETS);
        if (presetMerge.localChanged) await writePresets(presetMerge.merged, db, false);
        if (presetMerge.remoteChanged) libraryNeedsPush = true;
        await db.transaction('rw', db.meta, async () => {
          const merge = mergeCollections(await readCollections(db), remote.collections ?? {});
          if (merge.localChanged) await db.setMeta(COLLECTIONS_KEY, merge.merged);
          if (merge.remoteChanged) libraryNeedsPush = true;
        });
        await db.sync.put({ key: LIBRARY_FILE, fileId: libraryRemote.id, remoteModified: libraryRemote.modifiedTime });
      }
    }

    // 2. Pages: pull + merge everything that changed on Drive since we last looked.
    const deletedItems = (await db.items.toArray()).filter((i) => i.kind === 'notebook' && i.deleted);
    const deletedNotebooks = new Set(deletedItems.map((i) => i.id));
    const hiddenNotebooks = new Set(deletedItems.filter(isHiddenTombstone).map((i) => i.id));
    const hiddenHere = new Set((await db.getMeta<string[]>(HIDDEN_HERE)) ?? []);
    const toPull: DriveFile[] = [];
    const toRemove: { file: DriveFile; forGood: boolean }[] = [];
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
          toRemove.push({ file, forGood: true });
        } else toRemove.push({ file, forGood: false });
        continue;
      }
      const seen = await db.sync.get(file.name);
      if (seen?.remoteModified !== file.modifiedTime) toPull.push(file);
    }
    expect(toRemove.length);
    await inParallel(toRemove, PARALLEL, async ({ file, forGood }) => {
      await (forGood ? drive.deleteFile(file.id) : drive.trash(file.id));
      this.listing?.delete(file.id);
      await db.sync.delete(file.name);
      step();
    });
    expect(toPull.length);
    await inParallel(toPull, PARALLEL, async (file) => {
      await this.pauseWhileBusy();
      const remote = await drive.downloadJson<Page>(file.id);
      const before = await db.transaction('rw', db.pages, db.strokes, async () => {
        const local = await loadPage(db, remote.id);
        if (!local) {
          await writePage(db, { ...remote, dirty: 0 });
          return null;
        }
        const merged = mergePage(local, remote);
        await writePage(db, { ...merged, dirty: samePageContent(merged, remote) ? 0 : 1 });
        const left = new Set(merged.strokes.map((s) => s.id));
        return local.strokes.some((s) => !left.has(s.id)) ? local : null;
      });
      // Ink was erased on another device: the page as it was here can be brought back.
      if (before) await keepVersion(db, before).catch(() => undefined);
      await db.sync.put({ key: file.name, fileId: file.id, remoteModified: file.modifiedTime });
      step();
    });

    // 2b. PDFs sent with the "Add to Noteboard" shortcut become notebooks. One that fails waits
    // for the next full sync and does not hold up the notes.
    const incoming = this.waiting ? [] : remoteFiles.filter(isShared);
    expect(incoming.length);
    for (const file of incoming) {
      await this.pauseWhileBusy();
      try {
        const taken = await takeIn(db, drive, file, this.readPdf);
        if (taken.file) this.listing?.set(file.id, taken.file);
        else this.listing?.delete(file.id);
        if (taken.notice) this.notify(taken.notice);
      } catch (error) {
        if (error instanceof DriveAuthError) throw error;
        console.error('Shared PDF', error);
      }
      step();
    }

    // 3. Push the library if it changed locally (revision counter guards against edits mid-upload).
    const rev = (await db.getMeta<number>('libraryRev')) ?? 0;
    const pushedRev = await db.getMeta<number>('libraryPushedRev');
    if (libraryNeedsPush || rev !== pushedRev) {
      await this.pauseWhileBusy();
      const data: LibraryFile = { format: 1, items: (await db.items.toArray()).filter(shared), presets: await readPresets(db), collections: await readCollections(db), goneFiles: (await db.getMeta<string[]>(GONE_FILES)) ?? [] };
      const known = await db.sync.get(LIBRARY_FILE);
      const saved = await this.save(drive, known?.fileId, rootId, LIBRARY_FILE, data, { kind: 'library' });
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
    const heldFiles = await filesOf(db, this.held);
    // By id, so that large files are in memory only while they are sent.
    const toSend = ((await db.files.where('uploaded').equals(0).primaryKeys()) as string[]).filter((id) => !localOnlyFiles.has(id) && !heldFiles.has(id));
    expect(toSend.length);
    await inParallel(toSend, 3, async (id) => {
      await this.pauseWhileBusy();
      if (this.waiting) return;
      const file = await db.files.get(id);
      if (!file) return;
      const saved = await drive.createBinary(rootId, `${FILE_PREFIX}${file.id}${extensionFor(file.mime)}`, file.data, file.mime, {
        kind: 'file',
        fileId: file.id,
        name: propertyText(file.name),
      });
      this.listing?.set(saved.id, saved);
      await db.sync.put({ key: `${FILE_PREFIX}${file.id}`, fileId: saved.id, remoteModified: saved.modifiedTime });
      await db.files.update(file.id, { uploaded: 1 });
      step();
    });
    const toFetch = remoteFiles.filter((f) => {
      const fileId = f.appProperties?.fileId;
      return f.name.startsWith(FILE_PREFIX) && fileId && !localFiles.has(fileId) && !gone.has(fileId);
    });
    expect(toFetch.length);
    await inParallel(toFetch, 3, async (remote) => {
      await this.pauseWhileBusy();
      const fileId = remote.appProperties!.fileId!;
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
      step();
    });

    // 4. Push dirty pages.
    const dirty = (await db.pages.where('dirty').equals(1).toArray()).filter(
      (record) => !deletedNotebooks.has(record.notebookId) && !localOnly.has(record.notebookId),
    );
    expect(dirty.length);
    await inParallel(dirty, PARALLEL, async (record) => {
      await this.pauseWhileBusy();
      if (this.waiting || this.held.has(record.notebookId)) return;
      const page = await loadPage(db, record.id);
      if (!page) return;
      const name = `${PAGE_PREFIX}${page.id}.json`;
      const known = await db.sync.get(name);
      // Older pages get compacted on their next upload.
      const upload: Page = { ...compactPage(page), dirty: 0 };
      const saved = await this.save(drive, known?.fileId, rootId, name, upload, { kind: 'page', notebookId: page.notebookId });
      await db.sync.put({ key: name, fileId: saved.id, remoteModified: saved.modifiedTime });
      // Only mark clean if nothing was written to the page while it uploaded.
      await db.pages
        .where('id')
        .equals(page.id)
        .modify((p) => {
          if (p.updatedAt === page.updatedAt) p.dirty = 0;
        });
      step();
    });

    if (this.waiting) return;
    // 5. Give back the space of what was deleted. The notes themselves are synced by now, so a
    // failure here only means that it is tried again next time.
    try {
      await stopSharesOfDeleted(db, drive);
      if (Date.now() - this.sharesSeen > SHARES_EVERY_MS) {
        await syncShares(db, drive);
        this.sharesSeen = Date.now();
      }
      await this.tidy(drive);
    } catch (error) {
      if (error instanceof DriveAuthError) throw error;
    }
  }

  private async tidy(drive: DriveClient): Promise<void> {
    const db = this.db;
    const files = () => [...(this.listing?.values() ?? [])];
    const missing = await filesMissing(db, files());
    if (!missing && !(await cleanupDue(db))) return;
    const pause = () => this.pauseWhileBusy();
    const { used } = await cleanUp(db, { drive: { client: drive, files: files() }, keep: this.keep(), pause, onRemoved: (id) => this.listing?.delete(id) });
    const uploadAgain = await heal(db, drive, files(), used);
    if (uploadAgain) this.again = true;
  }
}
