import type { NoteboardDB } from '../db/db';
import { notebookPages } from '../db/pages';
import type { ID, LibraryItem, Notebook, Page } from '../model/types';
import { compactPage, gzipJson, readJson } from '../sync/compact';
import { DriveClient, DriveError } from '../sync/drive';
import { fromBase64, seal, toBase64, unseal } from './seal';

/**
 * Sharing by link (a read-only snapshot, like "Anyone with the link can view").
 *
 * A copy of the notebook (or of every notebook in a folder) is uploaded to a separate
 * "Noteboard shared links" folder in the owner's Google Drive and made viewable by anyone with
 * the link. The link opens Noteboard's viewer, which reads it without any sign-in.
 *
 * Locked notebooks stay locked: their pages and files are encrypted with the notebook passcode
 * (see seal.ts) before they leave the device, so the shared file is unreadable without it.
 */

export interface NotebookContent {
  pages: Page[];
  /** Pictures and PDFs used by the pages: local file id -> Drive copy. */
  assets: Record<ID, { driveId: string; mime: string }>;
}

export type SharedNotebook = {
  id: ID;
  name: string;
  coverColor: string;
  /** Folder path inside a shared folder ("" for the folder itself). */
  path: string;
  /** The folder it is in (the shared folder or one inside it). Missing in older links. */
  folderId?: ID;
} & ({ locked: false; content: NotebookContent } | { locked: true; sealed: string });

export interface ShareManifest {
  app: 'noteboard-share';
  format: 1;
  kind: 'notebook' | 'folder';
  name: string;
  sharedAt: number;
  notebooks: SharedNotebook[];
  /** A shared folder's tree (folders inside it, even empty ones). Missing in older links. */
  rootId?: ID;
  folders?: SharedFolder[];
  /** Viewers get buttons to download PDFs. Missing (also in older links) = no. */
  allowDownload?: boolean;
}

/** A folder inside a shared folder: its name, colour and the folder it is in. */
export interface SharedFolder {
  id: ID;
  name: string;
  color: string;
  parentId: ID;
}

/** A share made from this device (kept so it can be stopped later). */
export interface ShareRecord {
  itemId: ID;
  name: string;
  kind: 'notebook' | 'folder';
  manifestId: string;
  /** Every Drive file belonging to the share (manifest + copies of pictures / PDFs). */
  driveIds: string[];
  createdAt: number;
  link: string;
  allowDownload?: boolean;
  /** Drive's time of the manifest this record was read from (syncShares). */
  modified?: string;
}

export const SHARES_KEY = 'shares';

/** Changes the list in one go, as the sync may change it at the same time. */
const updateShares = (db: NoteboardDB, change: (shares: ShareRecord[]) => ShareRecord[]) =>
  db.transaction('rw', db.meta, async () => db.setMeta(SHARES_KEY, change(await listShares(db))));

export async function listShares(db: NoteboardDB): Promise<ShareRecord[]> {
  return (await db.getMeta<ShareRecord[]>(SHARES_KEY)) ?? [];
}

export function shareLink(manifestId: string): string {
  const origin = typeof location === 'undefined' ? 'https://arafat-siam.github.io' : location.origin;
  return `${origin}${import.meta.env.BASE_URL}#/s/${manifestId}`;
}

/** Notebooks to include: the notebook itself, or everything inside a folder (with their paths). */
function notebooksIn(items: LibraryItem[], root: LibraryItem): { notebook: Notebook; path: string; folderId?: ID }[] {
  if (root.kind === 'notebook') return [{ notebook: root, path: '' }];
  return folderTree(items, root).notebooks;
}

/** Everything inside a folder: its notebooks (with the folder each is in) and its folders. */
export function folderTree(items: LibraryItem[], root: LibraryItem): { notebooks: { notebook: Notebook; path: string; folderId: ID }[]; folders: SharedFolder[] } {
  const alive = items.filter((i) => !i.deleted && !i.trashedAt);
  const notebooks: { notebook: Notebook; path: string; folderId: ID }[] = [];
  const folders: SharedFolder[] = [];
  const walk = (folderId: ID, path: string) => {
    for (const item of alive.filter((i) => i.parentId === folderId).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (item.kind === 'notebook') notebooks.push({ notebook: item, path, folderId });
      else {
        folders.push({ id: item.id, name: item.name, color: item.color, parentId: folderId });
        walk(item.id, path ? `${path} / ${item.name}` : item.name);
      }
    }
  };
  walk(root.id, '');
  return { notebooks, folders };
}

/** Locked notebooks in what would be shared (their passcodes are needed to share them). */
export async function lockedNotebooksIn(db: NoteboardDB, itemId: ID): Promise<Notebook[]> {
  const items = await db.items.toArray();
  const root = items.find((i) => i.id === itemId);
  return root ? notebooksIn(items, root).map((n) => n.notebook).filter((n) => !!n.lock) : [];
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/**
 * Uploads a snapshot and returns its record (with the link). `passcodes`: notebook id -> its
 * passcode, for every locked notebook in the share.
 */
export async function createShare(
  db: NoteboardDB,
  drive: DriveClient,
  itemId: ID,
  passcodes: Map<ID, string>,
  onProgress?: (text: string) => void,
  allowDownload = false,
): Promise<ShareRecord> {
  const items = await db.items.toArray();
  const root = items.find((i) => i.id === itemId);
  if (!root || root.deleted) throw new Error('This item no longer exists.');
  const folderId = await drive.ensureSharesFolder();
  const driveIds: string[] = [];
  const upload = async (name: string, data: Blob | Uint8Array, mime: string) => {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    const file = await drive.createBinary(folderId, name, blob, mime, { kind: 'share', of: root.id });
    driveIds.push(file.id);
    await drive.makePublic(file.id);
    return file.id;
  };

  try {
    const notebooks: SharedNotebook[] = [];
    const list = notebooksIn(items, root);
    for (const [index, { notebook, path, folderId }] of list.entries()) {
      onProgress?.(`Preparing ${notebook.name} (${index + 1} of ${list.length})`);
      const passcode = notebook.lock ? passcodes.get(notebook.id) : undefined;
      if (notebook.lock && !passcode) throw new Error(`The passcode of “${notebook.name}” is needed to share it.`);
      const pages = (await notebookPages(db, notebook.id)).map((p) => ({ ...compactPage(p), dirty: 0 as const }));
      const assetIds = new Set<ID>();
      for (const p of pages) {
        if (p.background) assetIds.add(p.background.fileId);
        for (const s of p.strokes) if (s.image) assetIds.add(s.image.fileId);
      }
      const assets: NotebookContent['assets'] = {};
      for (const fileId of assetIds) {
        const file = await db.files.get(fileId);
        if (!file) continue; // not downloaded on this device: the viewer shows a placeholder
        const raw = await bytesOf(file.data);
        const data = passcode ? await seal(raw, passcode) : raw;
        assets[fileId] = { driveId: await upload(`asset_${fileId}`, data, passcode ? 'application/octet-stream' : file.mime), mime: file.mime };
      }
      const content: NotebookContent = { pages, assets };
      const base = { id: notebook.id, name: notebook.name, coverColor: notebook.coverColor, path, ...(folderId ? { folderId } : {}) };
      if (passcode) {
        const packed = await bytesOf(await gzipJson(content));
        notebooks.push({ ...base, locked: true, sealed: toBase64(await seal(packed, passcode)) });
      } else {
        notebooks.push({ ...base, locked: false, content });
      }
    }
    onProgress?.('Creating the link');
    const manifest: ShareManifest = {
      app: 'noteboard-share',
      format: 1,
      kind: root.kind,
      name: root.name,
      sharedAt: Date.now(),
      notebooks,
      allowDownload,
      ...(root.kind === 'folder' ? { rootId: root.id, folders: folderTree(items, root).folders } : {}),
    };
    const manifestId = await upload(`share_${root.id}.json.gz`, await gzipJson(manifest), 'application/gzip');
    const record: ShareRecord = { itemId, name: root.name, kind: root.kind, manifestId, driveIds, createdAt: Date.now(), link: shareLink(manifestId), allowDownload };
    await updateShares(db, (all) => [...all.filter((s) => s.manifestId !== manifestId), record]);
    return record;
  } catch (error) {
    // Don't leave half a share public.
    for (const id of driveIds) await drive.deleteFile(id).catch(() => undefined);
    throw error;
  }
}

/** Turns downloading on or off for a link that is already shared; the link stays the same. */
export async function setShareDownload(db: NoteboardDB, drive: DriveClient, manifestId: string, allowDownload: boolean): Promise<void> {
  const manifest = await drive.downloadJson<ShareManifest>(manifestId);
  await drive.updateJson(manifestId, { ...manifest, allowDownload });
  await updateShares(db, (all) => all.map((s) => (s.manifestId === manifestId ? { ...s, allowDownload } : s)));
}

/** Stops a share: its files are deleted from Drive, so the link stops working at once. */
export async function stopShare(db: NoteboardDB, drive: DriveClient, manifestId: string): Promise<void> {
  const shares = await listShares(db);
  const record = shares.find((s) => s.manifestId === manifestId);
  for (const id of record?.driveIds ?? [manifestId]) await drive.deleteFile(id);
  await updateShares(db, (all) => all.filter((s) => s.manifestId !== manifestId));
}

const MANIFEST = /^share_(.+)\.json\.gz$/;

/**
 * Links made, changed or stopped on other devices: the list is compared with the files in Drive,
 * so that every device shows what is shared and can stop it. One small request when nothing changed.
 */
export async function syncShares(db: NoteboardDB, drive: DriveClient): Promise<void> {
  const started = Date.now();
  const before = new Map((await listShares(db)).map((s) => [s.manifestId, s]));
  const files = await drive.listShareFiles();
  const manifests = files.flatMap((f) => {
    const itemId = f.appProperties?.of ?? MANIFEST.exec(f.name)?.[1];
    return MANIFEST.test(f.name) && itemId ? [{ file: f, itemId }] : [];
  });
  const read: ShareRecord[] = [];
  for (const { file, itemId } of manifests) {
    const known = before.get(file.id);
    if (known?.modified === file.modifiedTime) continue;
    const m = await drive.downloadJson<ShareManifest>(file.id).catch((error: unknown) => {
      if (error instanceof DriveError && error.status === 404) return null; // stopped just now
      throw error;
    });
    if (!m) continue;
    // The manifest names the copies of pictures and PDFs, except in locked notebooks. Those are
    // found by the item they belong to, when this is its only link.
    const copies = m.notebooks.flatMap((n) => (n.locked ? [] : Object.values(n.content.assets).map((a) => a.driveId)));
    const only = manifests.filter((x) => x.itemId === itemId).length === 1;
    const ofItem = only ? files.filter((f) => f.appProperties?.of === itemId).map((f) => f.id) : [];
    read.push({
      itemId,
      name: m.name,
      kind: m.kind,
      manifestId: file.id,
      driveIds: known?.driveIds ?? [...new Set([file.id, ...copies, ...ofItem])],
      createdAt: known?.createdAt ?? m.sharedAt,
      link: known?.link ?? shareLink(file.id),
      allowDownload: !!m.allowDownload,
      modified: file.modifiedTime,
    });
  }
  const there = new Set(manifests.map((x) => x.file.id));
  // Stopped elsewhere. One made while this was running is not in the answer yet.
  const gone = (s: ShareRecord) => !there.has(s.manifestId) && before.has(s.manifestId) && s.createdAt < started;
  if (!read.length && ![...before.values()].some(gone)) return;
  const fresh = new Map(read.map((r) => [r.manifestId, r]));
  await updateShares(db, (all) => {
    const here = new Set(all.map((s) => s.manifestId));
    // One that this device stopped meanwhile does not come back.
    const added = read.filter((r) => !here.has(r.manifestId) && !before.has(r.manifestId));
    return [...all.filter((s) => !gone(s)).map((s) => fresh.get(s.manifestId) ?? s), ...added];
  });
}

/** Deleted items whose share links were already looked for. */
const CHECKED_KEY = 'sharesOfDeletedChecked';

/** A notebook or folder deleted for good takes its share links with it, also ones made on another device. */
export async function stopSharesOfDeleted(db: NoteboardDB, drive: DriveClient): Promise<void> {
  const deleted = (await db.items.filter((i) => i.deleted).primaryKeys()) as ID[];
  const gone = new Set(deleted);
  for (const record of (await listShares(db)).filter((s) => gone.has(s.itemId))) await stopShare(db, drive, record.manifestId);
  const checked = new Set((await db.getMeta<ID[]>(CHECKED_KEY)) ?? []);
  if (deleted.every((id) => checked.has(id))) return;
  for (const file of await drive.listShareFiles()) {
    const manifestOf = /^share_(.+)\.json\.gz$/.exec(file.name)?.[1];
    const item = file.appProperties?.of ?? manifestOf;
    if (!item || !gone.has(item)) continue;
    // Links from older versions: only the list inside says which copies belong to them.
    const old = !file.appProperties?.of && manifestOf ? await drive.downloadJson<ShareManifest>(file.id).catch((error: unknown) => {
      if (error instanceof DriveError) throw error; // tried again next time
      return null;
    }) : null;
    const copies = (old?.notebooks ?? []).flatMap((n) => (n.locked ? [] : Object.values(n.content.assets).map((a) => a.driveId)));
    await drive.deleteFile(file.id);
    for (const id of copies) await drive.deleteFile(id);
  }
  await db.setMeta(CHECKED_KEY, deleted);
}

// ---- Viewer side ---------------------------------------------------------------------------

export async function readManifest(bytes: Uint8Array): Promise<ShareManifest> {
  const manifest = await readJson<ShareManifest>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  if (manifest?.app !== 'noteboard-share' || !Array.isArray(manifest.notebooks)) throw new Error('This is not a Noteboard shared link.');
  return manifest;
}

/** Opens a locked notebook of a share (throws WrongPasscodeError for a wrong passcode). */
export async function openLocked(entry: SharedNotebook & { locked: true }, passcode: string): Promise<NotebookContent> {
  const packed = await unseal(fromBase64(entry.sealed), passcode);
  return readJson<NotebookContent>(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength) as ArrayBuffer);
}
