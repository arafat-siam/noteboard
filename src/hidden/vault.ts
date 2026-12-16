import type { NoteboardDB, VaultRow } from '../db/db';
import type { ID, LibraryItem, Page, StoredFile } from '../model/types';
import { mergeLibrary } from '../sync/merge';
import { createVaultKey, headerBytes, openRecord, parseHeader, sealRecord, unwrapKey, vaultOf, wrapKey, type VaultHeader } from './crypto';

/**
 * The encrypted store of hidden notes (table `vault`): for each hidden space a header row
 * (`<space id>.key`) and a library row (`<space id>`: its folders and notebooks), and one row
 * per page and per file, under the page's or file's own id.
 *
 * Two devices can each create a hidden space before they have synced. Both stay: a passcode
 * opens every space it fits, and new content goes into the oldest of those.
 */
export type HiddenPayload =
  | { type: 'library'; items: LibraryItem[] }
  | { type: 'page'; page: Page }
  | { type: 'file'; file: Omit<StoredFile, 'data' | 'uploaded'> };

export interface OpenKeys {
  /** Spaces this passcode opens. */
  keys: Map<string, CryptoKey>;
  /** Where new content goes. */
  primary: string;
}

export const keyRowId = (vaultId: string) => `${vaultId}.key`;
export const isKeyRow = (id: string) => id.endsWith('.key');

export class WrongHiddenPasscode extends Error {}
/** A row changed underneath (another tab, or sync): look again and retry. */
export class StaleRow extends Error {}

async function headers(db: NoteboardDB): Promise<VaultHeader[]> {
  const rows = (await db.vault.toArray()).filter((r) => isKeyRow(r.id) && !r.removed);
  return rows.map((r) => parseHeader(r.data)).filter((h): h is VaultHeader => !!h);
}

/** Has a hidden space been set up (here, or on another device and synced)? */
export async function hasHiddenSpace(db: NoteboardDB): Promise<boolean> {
  return (await headers(db)).length > 0;
}

export async function unlockKeys(db: NoteboardDB, passcode: string): Promise<OpenKeys> {
  const all = (await headers(db)).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const keys = new Map<string, CryptoKey>();
  let primary = '';
  for (const header of all) {
    const key = await unwrapKey(header, passcode);
    if (!key) continue;
    keys.set(header.id, key);
    primary ||= header.id;
  }
  if (!primary) throw new WrongHiddenPasscode('Wrong passcode.');
  return { keys, primary };
}

export async function createSpace(db: NoteboardDB, passcode: string): Promise<OpenKeys> {
  const { header, key } = await createVaultKey(passcode);
  await db.vault.add({ id: keyRowId(header.id), data: headerBytes(header), v: 1, dirty: 1, incoming: [] });
  return { keys: new Map([[header.id, key]]), primary: header.id };
}

/** Protects every open space with a new passcode (the notes themselves are not touched). */
export async function rewrapKeys(db: NoteboardDB, open: OpenKeys, passcode: string): Promise<void> {
  const next: VaultHeader[] = [];
  for (const header of await headers(db)) {
    const key = open.keys.get(header.id);
    if (key) next.push(await wrapKey(key, passcode, header));
  }
  // Tried before it replaces anything: a header that does not open would lose the notes.
  for (const header of next) if (!(await unwrapKey(header, passcode))) throw new Error('The passcode could not be changed. Please try again.');
  await db.transaction('rw', db.vault, async () => {
    for (const header of next) {
      const row = await db.vault.get(keyRowId(header.id));
      if (row) await db.vault.put({ ...row, data: headerBytes(header), v: row.v + 1, dirty: 1 });
    }
  });
}

/** Encrypts a record and checks that it can be read back before anyone relies on it. */
export async function sealPayload(open: OpenKeys, id: ID, payload: HiddenPayload, binary?: Uint8Array): Promise<Uint8Array> {
  const key = open.keys.get(open.primary)!;
  const data = await sealRecord(open.primary, key, id, payload, binary);
  const back = await openRecord<HiddenPayload>(key, id, data);
  if (JSON.stringify(back.json) !== JSON.stringify(payload) || back.binary.length !== (binary?.length ?? 0)) {
    throw new Error('The note could not be encrypted. Nothing was changed.');
  }
  return data;
}

/** Every version of a row (its own and those waiting to be merged) that these keys can read. */
export async function readRow(open: OpenKeys, row: VaultRow): Promise<{ payload: HiddenPayload; binary: Uint8Array }[]> {
  const out = [];
  for (const data of [row.data, ...row.incoming]) {
    const key = open.keys.get(vaultOf(data) ?? '');
    if (!key) continue;
    const { json, binary } = await openRecord<HiddenPayload>(key, row.id, data);
    out.push({ payload: json, binary });
  }
  return out;
}

/** The items of the hidden library as stored, with the row version they came from. */
export async function readLibrary(db: NoteboardDB, open: OpenKeys): Promise<{ items: LibraryItem[]; v: number }> {
  const row = await db.vault.get(open.primary);
  if (!row) return { items: [], v: 0 };
  let items: LibraryItem[] = [];
  for (const { payload } of await readRow(open, row)) if (payload.type === 'library') items = mergeLibrary(items, payload.items).merged;
  return { items, v: row.v };
}

/** Writes a row only if it is still at version `seen` (0 = new). Returns the new version. */
export async function putRow(db: NoteboardDB, id: ID, data: Uint8Array, seen: number): Promise<number> {
  return db.transaction('rw', db.vault, async () => {
    const row = await db.vault.get(id);
    if ((row?.v ?? 0) !== seen) throw new StaleRow();
    await db.vault.put({ id, data, v: seen + 1, dirty: 1, incoming: [] });
    return seen + 1;
  });
}
