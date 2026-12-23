import { cutPicture } from '../ink/images';
import type { Crop } from '../ink/crop';
import type { NoteboardDB } from '../db/db';
import { notebookPages } from '../db/pages';
import type { ID, LibraryItem, Notebook, Page, Stroke } from '../model/types';
import { compactPage, gzipJson, readJson } from '../sync/compact';
import { DriveClient, DriveError, propertyText } from '../sync/drive';
import { fromBase64, seal, toBase64, unseal } from './seal';

/**
 * Sharing by link (a read-only copy, like "Anyone with the link can view").
 *
 * A copy of the notebook (or of the chosen notebooks in a folder) is uploaded to a separate
 * "Noteboard shared links" folder in the owner's Google Drive and made viewable by anyone with
 * the link. The link opens Noteboard's viewer, which reads it without any sign-in. The copy
 * changes only when the owner presses "Update link" (updateShare); the address stays the same.
 * Notebooks that were not chosen never go into it, not even their names.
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
  /** Which version of the notebook this is (see versionsOf). Missing in older links. */
  rev?: string;
} & (
  | { locked: false; content: NotebookContent }
  /** `files`: Drive ids of the encrypted pictures and PDFs, which only the sealed part names otherwise. */
  | { locked: true; sealed: string; files?: string[] }
);

export interface ShareManifest {
  app: 'noteboard-share';
  format: 1;
  kind: 'notebook' | 'folder';
  name: string;
  sharedAt: number;
  /** When "Update link" was last used. Missing = never. */
  updatedAt?: number;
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

/**
 * What a link holds of one notebook, to tell what changed since. No names: a hash is enough, and
 * this list stays on the device when a notebook is hidden later.
 */
export interface SharedVersion {
  /** Pages and ink. Missing for locked notebooks in older links: then the time decides. */
  rev?: string;
  /** Name, cover and place in the folder. */
  look: string;
  locked: boolean;
}

/** A share link of this account (kept so it can be updated and stopped later). */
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
  /** The owner's own name for the link ("Class 9 students"); viewers cannot see it. */
  label?: string;
  /** When the copy was last made. */
  updatedAt?: number;
  /** Notebooks in the link. Missing until the link was read once (records of older versions). */
  contents?: Record<ID, SharedVersion>;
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

/** A short fingerprint (cyrb53); not for secrets. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const revOf = (pages: { id: ID; updatedAt: number }[], salt = '') => hash([salt, ...pages.map((p) => `${p.id}:${p.updatedAt}`)].join('|'));
const lookOf = (n: { name: string; coverColor: string; path: string }) => hash(JSON.stringify([n.name, n.coverColor, n.path]));

/** A notebook that can be put into a link, as it is on this device now. */
export interface ShareCandidate {
  notebook: Notebook;
  path: string;
  folderId?: ID;
  version: SharedVersion;
  /** Last change of the notebook or one of its pages. */
  at: number;
  /** Every page is on this device (otherwise its version cannot be compared). */
  complete: boolean;
}

/** The notebooks of an item with their versions; reads no ink. */
export async function shareCandidates(db: NoteboardDB, items: LibraryItem[], root: LibraryItem): Promise<ShareCandidate[]> {
  const list = notebooksIn(items, root);
  const rows = new Map((await db.pages.bulkGet(list.flatMap((n) => n.notebook.pageIds))).flatMap((p) => (p ? [[p.id, p] as const] : [])));
  return list.map((n) => {
    const pages = n.notebook.pageIds.flatMap((id) => rows.get(id) ?? []);
    return {
      ...n,
      version: { rev: revOf(pages, n.notebook.lock?.salt), look: lookOf({ ...n.notebook, path: n.path }), locked: !!n.notebook.lock },
      at: pages.reduce((at, p) => Math.max(at, p.updatedAt), n.notebook.updatedAt),
      complete: pages.length === n.notebook.pageIds.length,
    };
  });
}

/** Do its pages differ from the ones in the link? */
export function inkChanged(c: ShareCandidate, known: SharedVersion, sharedAt: number): boolean {
  if (c.version.locked !== known.locked) return true;
  if (!known.rev) return c.at > sharedAt;
  return c.complete && c.version.rev !== known.rev;
}

/** Does the link show anything of this notebook differently (also its name or folder)? */
export const isChanged = (c: ShareCandidate, known: SharedVersion, sharedAt: number): boolean => c.version.look !== known.look || inkChanged(c, known, sharedAt);

const versionIn = (n: SharedNotebook): SharedVersion => ({
  rev: n.rev ?? (n.locked ? undefined : revOf(n.content.pages)),
  look: lookOf(n),
  locked: n.locked,
});

const contentsOf = (m: ShareManifest) => Object.fromEntries(m.notebooks.map((n) => [n.id, versionIn(n)]));

/** Drive copies of the pictures and PDFs of a shared notebook, as far as the link says. */
const copiesOf = (n: SharedNotebook): string[] => (n.locked ? (n.files ?? []) : Object.values(n.content.assets).map((a) => a.driveId));

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

export interface ShareChoice {
  /** Notebooks to put into the link. Missing = all of them. */
  chosen?: ReadonlySet<ID>;
  /** Notebook id -> its passcode, for locked notebooks that are new in the link or changed. */
  passcodes?: ReadonlyMap<ID, string>;
  allowDownload?: boolean;
  onProgress?: (text: string) => void;
}

/** Makes the content of a link; what `before` (the link's present content) already has is used again. */
async function buildManifest(
  db: NoteboardDB,
  itemId: ID,
  choice: ShareChoice,
  upload: (name: string, data: Blob | Uint8Array, mime: string) => Promise<string>,
  before?: ShareManifest,
): Promise<ShareManifest> {
  const items = await db.items.toArray();
  const root = items.find((i) => i.id === itemId);
  if (!root || root.deleted) throw new Error('This item no longer exists.');
  const list = (await shareCandidates(db, items, root)).filter((c) => !choice.chosen || choice.chosen.has(c.notebook.id));
  if (choice.chosen && !list.length) throw new Error('Choose at least one notebook.');
  const beforeAt = before ? (before.updatedAt ?? before.sharedAt) : 0;

  const notebooks: SharedNotebook[] = [];
  for (const [index, c] of list.entries()) {
    const { notebook, path, folderId } = c;
    choice.onProgress?.(`Preparing ${notebook.name} (${index + 1} of ${list.length})`);
    const base = { id: notebook.id, name: notebook.name, coverColor: notebook.coverColor, path, rev: c.version.rev, ...(folderId ? { folderId } : {}) };
    const old = before?.notebooks.find((n) => n.id === notebook.id);
    if (old?.locked && notebook.lock && !inkChanged(c, versionIn(old), beforeAt)) {
      // Nothing written in it: the encrypted copy stays, and no passcode is needed.
      notebooks.push({ ...old, ...base, rev: old.rev });
      continue;
    }
    const passcode = notebook.lock ? choice.passcodes?.get(notebook.id) : undefined;
    if (notebook.lock && !passcode) throw new Error(`The passcode of “${notebook.name}” is needed to share it.`);
    // What the link has can be used again when it is encrypted the same way (or not at all).
    let had: NotebookContent | undefined;
    if (old && !old.locked && !passcode) had = old.content;
    else if (old?.locked && passcode) had = await openLocked(old, passcode).catch(() => undefined); // another passcode since
    const hadPages = new Map(had?.pages.map((p) => [p.id, p]));
    // Of a cropped picture only the part that shows leaves the app, as a picture of its own.
    const cuts = new Map<ID, { fileId: ID; crop: Crop }>();
    const cut = (s: Stroke): Stroke => {
      if (!s.image?.crop) return s;
      const { fileId, crop } = s.image;
      const id = `${fileId}-${[crop.x, crop.y, crop.w, crop.h].map((v) => Math.round(v * 1e4)).join('_')}`;
      cuts.set(id, { fileId, crop });
      return { ...s, image: { fileId: id } };
    };
    const here = new Map((await notebookPages(db, notebook.id)).map((p) => [p.id, { ...compactPage(p), strokes: compactPage(p).strokes.map(cut), dirty: 0 as const }]));
    // A page that is not on this device yet stays as it is in the link.
    const pages = notebook.pageIds.flatMap((id) => here.get(id) ?? hadPages.get(id) ?? []);
    const assetIds = new Set<ID>();
    for (const p of pages) {
      if (p.background) assetIds.add(p.background.fileId);
      for (const s of p.strokes) if (s.image) assetIds.add(s.image.fileId);
    }
    const assets: NotebookContent['assets'] = {};
    for (const fileId of assetIds) {
      const there = had?.assets[fileId]; // files never change, so its copy is still right
      if (there) {
        assets[fileId] = there;
        continue;
      }
      const part = cuts.get(fileId);
      const file = await db.files.get(part?.fileId ?? fileId);
      if (!file) continue; // not downloaded on this device: the viewer shows a placeholder
      // If it cannot be cut, the viewer shows a placeholder too, never the whole picture.
      const shown = part ? await cutPicture(file.data, part.crop).catch(() => null) : file.data;
      if (!shown) continue;
      const mime = part ? shown.type : file.mime;
      const raw = await bytesOf(shown);
      const data = passcode ? await seal(raw, passcode) : raw;
      assets[fileId] = { driveId: await upload(`asset_${fileId}`, data, passcode ? 'application/octet-stream' : mime), mime };
    }
    const content: NotebookContent = { pages, assets };
    if (passcode) {
      const packed = await bytesOf(await gzipJson(content));
      notebooks.push({ ...base, locked: true, sealed: toBase64(await seal(packed, passcode)), files: Object.values(assets).map((a) => a.driveId) });
    } else {
      notebooks.push({ ...base, locked: false, content });
    }
  }

  let folders = root.kind === 'folder' ? folderTree(items, root).folders : [];
  if (choice.chosen) {
    // Only the folders on the way to a chosen notebook: viewers do not learn of the others.
    const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
    const needed = new Set<ID>();
    for (const n of notebooks) for (let id = n.folderId; id && parentOf.has(id); id = parentOf.get(id)) needed.add(id);
    folders = folders.filter((f) => needed.has(f.id));
  }
  return {
    app: 'noteboard-share',
    format: 1,
    kind: root.kind,
    name: root.name,
    sharedAt: before?.sharedAt ?? Date.now(),
    ...(before ? { updatedAt: Date.now() } : {}),
    notebooks,
    allowDownload: choice.allowDownload ?? before?.allowDownload ?? false,
    ...(root.kind === 'folder' ? { rootId: root.id, folders } : {}),
  };
}

/** Uploads public copies into the shares folder and remembers them, so that they can be taken back. */
function uploader(drive: DriveClient, itemId: ID) {
  let folder: Promise<string> | undefined;
  const ids: string[] = [];
  const upload = async (name: string, data: Blob | Uint8Array, mime: string, more: Record<string, string> = {}) => {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    folder ??= drive.ensureSharesFolder();
    const file = await drive.createBinary(await folder, name, blob, mime, { kind: 'share', of: itemId, ...more });
    ids.push(file.id);
    await drive.makePublic(file.id);
    return file.id;
  };
  const takeBack = async () => {
    for (const id of ids) await drive.deleteFile(id).catch(() => undefined);
  };
  return { ids, upload: (name: string, data: Blob | Uint8Array, mime: string) => upload(name, data, mime), uploadManifest: upload, takeBack };
}

/** Makes a new link and returns its record. `label` is the owner's own name for it. */
export async function createShare(db: NoteboardDB, drive: DriveClient, itemId: ID, choice: ShareChoice & { label?: string } = {}): Promise<ShareRecord> {
  const up = uploader(drive, itemId);
  try {
    const manifest = await buildManifest(db, itemId, choice, up.upload);
    choice.onProgress?.('Creating the link');
    const label = propertyText(choice.label?.trim() ?? '');
    const manifestId = await up.uploadManifest(`share_${itemId}.json.gz`, await gzipJson(manifest), 'application/gzip', label ? { label } : {});
    const record: ShareRecord = {
      itemId,
      name: manifest.name,
      kind: manifest.kind,
      manifestId,
      driveIds: up.ids,
      createdAt: manifest.sharedAt,
      updatedAt: manifest.sharedAt,
      link: shareLink(manifestId),
      allowDownload: manifest.allowDownload,
      contents: contentsOf(manifest),
      ...(label ? { label } : {}),
    };
    await updateShares(db, (all) => [...all.filter((s) => s.manifestId !== manifestId), record]);
    return record;
  } catch (error) {
    // Don't leave half a share public.
    await up.takeBack();
    throw error;
  }
}

/** Links being updated right now. */
const updating = new Set<string>();

/**
 * "Update link": the link shows the chosen notebooks as they are now, under the same address.
 * Viewers have the old content until the very last step, which replaces it in one go.
 */
export async function updateShare(db: NoteboardDB, drive: DriveClient, manifestId: string, choice: ShareChoice): Promise<void> {
  const record = (await listShares(db)).find((s) => s.manifestId === manifestId);
  if (!record) throw new Error('This link was stopped.');
  if (updating.has(manifestId)) throw new Error('This link is being updated already.');
  updating.add(manifestId);
  const up = uploader(drive, record.itemId);
  try {
    const before = await drive.downloadJson<ShareManifest>(manifestId);
    let manifest: ShareManifest;
    try {
      manifest = await buildManifest(db, record.itemId, choice, up.upload, before);
    } catch (error) {
      await up.takeBack();
      throw error;
    }
    choice.onProgress?.('Updating the link');
    let modified: string | undefined;
    try {
      modified = (await drive.updateJson(manifestId, manifest)).modifiedTime;
    } catch (error) {
      // The answer may be lost although Drive took the update, so look before taking anything back.
      const there = await drive.downloadJson<ShareManifest>(manifestId).catch(() => null);
      if (there?.updatedAt !== manifest.updatedAt) {
        if (there || (error instanceof DriveError && error.status === 404)) await up.takeBack();
        throw error;
      }
    }
    // Pictures and PDFs that only the old content used. One that cannot be deleted now stays in
    // `driveIds` and goes with the link, like the copies an older link's encrypted part names.
    const used = new Set(manifest.notebooks.flatMap(copiesOf));
    const removed = new Set<string>();
    for (const id of new Set(before.notebooks.flatMap(copiesOf))) {
      if (used.has(id)) continue;
      await drive.deleteFile(id).then(() => removed.add(id), () => undefined);
    }
    await updateShares(db, (all) =>
      all.map((s) =>
        s.manifestId === manifestId
          ? {
              ...s,
              name: manifest.name,
              driveIds: [...new Set([...s.driveIds, ...up.ids, ...used])].filter((id) => !removed.has(id)),
              updatedAt: manifest.updatedAt,
              allowDownload: manifest.allowDownload,
              contents: contentsOf(manifest),
              modified,
            }
          : s,
      ),
    );
  } catch (error) {
    if (error instanceof DriveError && error.status === 404) {
      await updateShares(db, (all) => all.filter((s) => s.manifestId !== manifestId));
      throw new Error('This link was stopped on another device. You can create a new one.');
    }
    throw error;
  } finally {
    updating.delete(manifestId);
  }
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
    if (known?.contents && known.modified === file.modifiedTime) continue;
    const m = await drive.downloadJson<ShareManifest>(file.id).catch((error: unknown) => {
      if (error instanceof DriveError && error.status === 404) return null; // stopped just now
      throw error;
    });
    if (!m) continue;
    // The manifest names the copies of pictures and PDFs, except in locked notebooks of older
    // links. Those are found by the item they belong to, when this is its only link.
    const copies = m.notebooks.flatMap(copiesOf);
    const only = manifests.filter((x) => x.itemId === itemId).length === 1;
    const ofItem = only ? files.filter((f) => f.appProperties?.of === itemId).map((f) => f.id) : [];
    read.push({
      itemId,
      name: m.name,
      kind: m.kind,
      manifestId: file.id,
      driveIds: [...new Set([...(known?.driveIds ?? [file.id, ...ofItem]), ...copies])],
      createdAt: known?.createdAt ?? m.sharedAt,
      link: known?.link ?? shareLink(file.id),
      allowDownload: !!m.allowDownload,
      label: file.appProperties?.label,
      updatedAt: m.updatedAt ?? m.sharedAt,
      contents: contentsOf(m),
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
    const copies = (old?.notebooks ?? []).flatMap(copiesOf);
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
