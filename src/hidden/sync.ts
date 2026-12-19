import type { NoteboardDB } from '../db/db';
import { DriveError, type DriveClient, type DriveFile } from '../sync/drive';
import { inParallel } from '../sync/pool';
import { parseHeader } from './crypto';
import { isKeyRow, keyRowId } from './vault';

/**
 * Hidden notes in Google Drive: each encrypted record is a file `data_<id>.bin`. This works
 * without the passcode, so nothing can be merged here: when a record changed on two devices,
 * the other version is kept next to ours (`incoming`) until the hidden notes are next opened.
 */
const PREFIX = 'data_';
const nameOf = (id: string) => `${PREFIX}${id}.bin`;
const idOf = (name: string) => (name.startsWith(PREFIX) && name.endsWith('.bin') ? name.slice(PREFIX.length, -4) : null);

const listeners = new Set<(ids: string[]) => void>();
/** Called after records arrived from another device. */
export function onHiddenReceived(listener: (ids: string[]) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Records changed on this device, outside the open hidden notes: those read them again. */
export function announceHidden(ids: string[]): void {
  for (const l of listeners) l(ids);
}

/** Files moved at the same time. */
const PARALLEL = 6;

export interface HiddenProgress {
  expect: (count: number) => void;
  step: () => void;
  pause: () => Promise<void>;
}
const SILENT: HiddenProgress = { expect: () => undefined, step: () => undefined, pause: async () => undefined };

/** Records that can go up now. Ones with a version still to be merged wait for the passcode. */
const ready = (row: { incoming: unknown[]; removed?: boolean }) => row.removed || !row.incoming.length;

export async function hiddenChangesWaiting(db: NoteboardDB): Promise<boolean> {
  return (await db.vault.where('dirty').equals(1).filter(ready).count()) > 0;
}

async function receive(db: NoteboardDB, id: string, data: Uint8Array): Promise<void> {
  await db.transaction('rw', db.vault, async () => {
    const row = await db.vault.get(id);
    if (row?.removed) return;
    if (!row) {
      await db.vault.put({ id, data, v: 1, dirty: 0, incoming: [] });
    } else if (isKeyRow(id)) {
      // Passcode changed on one device: the newest one counts.
      const [mine, theirs] = [parseHeader(row.data), parseHeader(data)];
      if (theirs && (!mine || theirs.updatedAt > mine.updatedAt)) await db.vault.put({ ...row, data, v: row.v + 1, dirty: 0 });
    } else if (row.dirty || row.incoming.length) {
      await db.vault.put({ ...row, v: row.v + 1, incoming: [...row.incoming, data] });
    } else {
      await db.vault.put({ ...row, data, v: row.v + 1 });
    }
  });
}

/** A record from a backup: added, or kept next to ours until the passcode is entered (`incoming`). */
export async function restoreHidden(db: NoteboardDB, id: string, data: Uint8Array): Promise<void> {
  await db.transaction('rw', db.vault, async () => {
    const row = await db.vault.get(id);
    const same = (other: Uint8Array) => other.length === data.length && other.every((b, i) => b === data[i]);
    if (row && !row.removed && [row.data, ...row.incoming].some(same)) return;
    if (!row || row.removed) await db.vault.put({ id, data, v: (row?.v ?? 0) + 1, dirty: 1, incoming: [] });
    else if (isKeyRow(id)) {
      const [mine, theirs] = [parseHeader(row.data), parseHeader(data)];
      if (theirs && (!mine || theirs.updatedAt > mine.updatedAt)) await db.vault.put({ ...row, data, v: row.v + 1, dirty: 1 });
    } else await db.vault.put({ ...row, v: row.v + 1, dirty: 1, incoming: [...row.incoming, data] });
  });
}

export async function syncHidden(db: NoteboardDB, drive: DriveClient, rootId: string, remoteFiles: DriveFile[], progress: HiddenProgress = SILENT): Promise<void> {
  const { expect, step, pause } = progress;
  const remote = new Map<string, DriveFile>();
  for (const file of remoteFiles) {
    const id = idOf(file.name);
    if (id) remote.set(id, file);
  }

  // 1. Deleted here: delete for good (the Drive trash would keep a copy).
  const removed = await db.vault.where('dirty').equals(1).filter((r) => !!r.removed).toArray();
  expect(removed.length);
  await inParallel(removed, PARALLEL, async (row) => {
    const fileId = remote.get(row.id)?.id ?? (await db.sync.get(nameOf(row.id)))?.fileId;
    if (fileId) await drive.deleteFile(fileId);
    remote.delete(row.id);
    await db.sync.delete(nameOf(row.id));
    await db.vault.delete(row.id);
    step();
  });

  // 2. Changed on another device.
  const received: string[] = [];
  const known = new Map((await db.sync.where('key').startsWith(PREFIX).toArray()).map((r) => [r.key, r.remoteModified]));
  const changed = [...remote].filter(([, file]) => known.get(file.name) !== file.modifiedTime);
  expect(changed.length);
  await inParallel(changed, PARALLEL, async ([id, file]) => {
    await pause();
    await receive(db, id, new Uint8Array(await (await drive.downloadBlob(file.id)).arrayBuffer()));
    await db.sync.put({ key: file.name, fileId: file.id, remoteModified: file.modifiedTime });
    received.push(id);
    step();
  });
  if (received.length) for (const l of listeners) l(received);

  // 3. Changed here. Keys first and lists of notebooks last, so another device never sees a
  // list whose pages or key are still missing.
  // By id, so that large files are in memory only while they are sent.
  const ids = (await db.vault.where('dirty').equals(1).primaryKeys()) as string[];
  const keys = new Set((await db.vault.toCollection().primaryKeys()) as string[]);
  const rank = (id: string) => (isKeyRow(id) ? 0 : keys.has(keyRowId(id)) ? 2 : 1);
  expect(ids.length);
  const send = async (id: string) => {
    await pause();
    const row = await db.vault.get(id);
    if (!row || !row.dirty || row.removed || !ready(row)) return step();
    const name = nameOf(row.id);
    const known = await db.sync.get(name);
    const body = new Blob([row.data as BlobPart], { type: 'application/octet-stream' });
    const create = () => drive.createBinary(rootId, name, body, 'application/octet-stream', { kind: 'data' });
    const saved = known
      ? await drive.updateBinary(known.fileId, body).catch((error: unknown) => {
          // Gone in Drive: make it again.
          if (error instanceof DriveError && error.status === 404) return create();
          throw error;
        })
      : await create();
    await db.sync.put({ key: name, fileId: saved.id, remoteModified: saved.modifiedTime });
    await db.vault
      .where('id')
      .equals(row.id)
      .modify((r) => {
        if (r.v === row.v) r.dirty = 0;
      });
    step();
  };
  for (const turn of [0, 1, 2]) await inParallel(ids.filter((id) => rank(id) === turn), PARALLEL, send);
}
