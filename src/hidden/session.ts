import Dexie from 'dexie';
import { NoteboardDB, type VaultRow } from '../db/db';
import { purgeExpiredTrash } from '../db/library';
import { loadPage, removePages, writePage } from '../db/pages';
import type { ID, Page } from '../model/types';
import { compactPage } from '../sync/compact';
import { mergeLibrary, mergePage, samePageContent } from '../sync/merge';
import { onHiddenReceived } from './sync';
import { isKeyRow, putRow, readRow, sealPayload, StaleRow, type HiddenPayload, type OpenKeys } from './vault';

/**
 * The hidden notes while they are open: an ordinary Noteboard database, but in memory only, so
 * the whole app works on it unchanged and nothing readable is ever written to the iPad. Every
 * change is encrypted and saved to the `vault` table straight away (milliseconds after a line
 * is written), not only when the notes are closed.
 */
export class HiddenSession {
  private readonly name = `hidden-${crypto.randomUUID()}`;
  db!: NoteboardDB;
  /** Row versions this session has merged: a row that moved on is read again before writing. */
  private seen = new Map<ID, number>();
  private kinds = new Map<ID, HiddenPayload['type']>();
  private savedRev = 0;
  private work: Promise<void> | null = null;
  private again = false;
  private stops: (() => void)[] = [];
  onError: (error: unknown) => void = () => undefined;

  private constructor(
    private readonly main: NoteboardDB,
    readonly open: OpenKeys,
  ) {}

  static async start(main: NoteboardDB, open: OpenKeys): Promise<HiddenSession> {
    const session = new HiddenSession(main, open);
    session.db = await memoryDatabase(session.name);
    for (const row of await main.vault.toArray()) await session.absorb(row);
    await session.dropDeleted();
    await purgeExpiredTrash(session.db);

    const prefix = `idb://${session.name}/`;
    const onMutated = (parts: object) => {
      if (Object.keys(parts).some((k) => k.startsWith(prefix))) session.save();
    };
    Dexie.on('storagemutated', onMutated);
    session.stops.push(() => Dexie.on.storagemutated.unsubscribe(onMutated));
    session.stops.push(onHiddenReceived((ids) => void session.refresh(ids)));
    await session.flush();
    return session;
  }

  /** Reads a stored row into the open notes, merging it with what is there. */
  private async absorb(row: VaultRow): Promise<void> {
    if (isKeyRow(row.id) || row.removed || this.seen.get(row.id) === row.v) return;
    const versions = await readRow(this.open, row);
    if (!versions.length) return; // another space, with another passcode
    const db = this.db;
    for (const { payload, binary } of versions) {
      this.kinds.set(row.id, payload.type);
      if (payload.type === 'library') {
        await db.transaction('rw', db.items, db.meta, async () => {
          const { merged, remoteChanged } = mergeLibrary(await db.items.toArray(), payload.items);
          await db.items.bulkPut(merged);
          if (remoteChanged) await db.setMeta('libraryRev', ((await db.getMeta<number>('libraryRev')) ?? 0) + 1);
        });
      } else if (payload.type === 'page') {
        await db.transaction('rw', db.pages, db.strokes, async () => {
          const local = await loadPage(db, payload.page.id);
          const merged = local ? mergePage(local, payload.page) : payload.page;
          const same = !local || samePageContent(merged, payload.page);
          await writePage(db, { ...merged, dirty: same && !local?.dirty ? 0 : 1 });
        });
      } else if (!(await db.files.get(payload.file.id))) {
        await db.files.put({ ...payload.file, data: new Blob([binary as BlobPart], { type: payload.file.mime }), uploaded: 1 });
      }
    }
    if (row.incoming.length) {
      // Merged versions must be written back, even if they happen to be the same.
      if (this.kinds.get(row.id) === 'page') await db.pages.update(row.id, { dirty: 1 });
      else if (this.kinds.get(row.id) === 'library') await db.setMeta('libraryRev', ((await db.getMeta<number>('libraryRev')) ?? 0) + 1);
    }
    this.seen.set(row.id, row.v);
  }

  private async refresh(ids: ID[]): Promise<void> {
    try {
      for (const row of await this.main.vault.bulkGet(ids)) if (row) await this.absorb(row);
      await this.dropDeleted();
      this.save();
    } catch (error) {
      this.onError(error);
    }
  }

  /** Pages of notebooks that were deleted on another device. */
  private async dropDeleted(): Promise<void> {
    const deleted = (await this.db.items.toArray()).filter((i) => i.deleted && i.kind === 'notebook').map((i) => i.id);
    if (!deleted.length) return;
    await removePages(this.db, (await this.db.pages.where('notebookId').anyOf(deleted).primaryKeys()) as ID[]);
  }

  /** Saves in the background; changes made meanwhile are saved right after. */
  private save(): void {
    void this.flush().catch((error) => this.onError(error));
  }

  /** Encrypts and stores everything that changed. Resolves when nothing is left to save. */
  flush(): Promise<void> {
    if (this.work) {
      this.again = true;
      return this.work;
    }
    this.work = (async () => {
      do {
        this.again = false;
        await this.saveChanges();
      } while (this.again);
    })().finally(() => {
      this.work = null;
    });
    return this.work;
  }

  private async put(id: ID, payload: HiddenPayload, binary?: Uint8Array): Promise<boolean> {
    const data = await sealPayload(this.open, id, payload, binary);
    try {
      this.seen.set(id, await putRow(this.main, id, data, this.seen.get(id) ?? 0));
      this.kinds.set(id, payload.type);
      return true;
    } catch (error) {
      if (!(error instanceof StaleRow)) throw error;
      // Sync or another tab changed it: merge that first, then save the result.
      const row = await this.main.vault.get(id);
      if (row && !row.removed) await this.absorb(row);
      else this.seen.set(id, row?.v ?? 0);
      this.again = true;
      return false;
    }
  }

  private async saveChanges(): Promise<void> {
    const { db } = this;
    for (const file of await db.files.where('uploaded').equals(0).toArray()) {
      const { data, uploaded: _uploaded, ...info } = file;
      if (await this.put(file.id, { type: 'file', file: info }, new Uint8Array(await data.arrayBuffer()))) await db.files.update(file.id, { uploaded: 1 });
    }
    for (const record of await db.pages.where('dirty').equals(1).toArray()) {
      const page = await loadPage(db, record.id);
      if (!page) continue;
      const stored: Page = { ...compactPage(page), dirty: 0 };
      if (!(await this.put(page.id, { type: 'page', page: stored }))) continue;
      await db.transaction('rw', db.pages, db.strokes, async () => {
        // Clean only if nothing was written meanwhile.
        const now = await loadPage(db, page.id);
        if (now && now.updatedAt === page.updatedAt && samePageContent(now, page)) await db.pages.update(page.id, { dirty: 0 });
        else this.again = true;
      });
    }
    const rev = (await db.getMeta<number>('libraryRev')) ?? 0;
    if (rev !== this.savedRev && (await this.put(this.open.primary, { type: 'library', items: await db.items.toArray() }))) {
      this.savedRev = rev;
      await this.removeGone();
    }
  }

  /** Rows of pages and files that were deleted for good (after the library no longer lists them). */
  private async removeGone(): Promise<void> {
    const { db, main } = this;
    const here = new Set([...(await db.pages.toCollection().primaryKeys()), ...(await db.files.toCollection().primaryKeys())] as ID[]);
    const gone = [...this.kinds].filter(([id, type]) => type !== 'library' && !here.has(id)).map(([id]) => id);
    if (!gone.length) return;
    await main.transaction('rw', main.vault, async () => {
      for (const id of gone) {
        const row = await main.vault.get(id);
        if (row) await main.vault.put({ id, data: new Uint8Array(), v: row.v + 1, dirty: 1, incoming: [], removed: true });
      }
    });
    for (const id of gone) {
      this.kinds.delete(id);
      this.seen.delete(id);
    }
  }

  /** Saves what is left and forgets the notes. Throws (and stays open) if saving fails. */
  async end(): Promise<void> {
    await this.flush();
    for (const stop of this.stops) stop();
    this.stops = [];
    this.db.close();
  }
}

/** A Noteboard database that exists only in memory. */
async function memoryDatabase(name: string): Promise<NoteboardDB> {
  // The in-memory store runs one step per task; without this Safari waits 4 ms between steps.
  const g = globalThis as { setImmediate?: unknown };
  if (!g.setImmediate) {
    const channel = new MessageChannel();
    const queue: (() => void)[] = [];
    channel.port1.onmessage = () => queue.shift()?.();
    g.setImmediate = (fn: () => void) => {
      queue.push(fn);
      channel.port2.postMessage(0);
    };
  }
  const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb');
  const db = new NoteboardDB(name, { indexedDB: new IDBFactory(), IDBKeyRange });
  db.inMemory = true;
  await db.open();
  return db;
}
