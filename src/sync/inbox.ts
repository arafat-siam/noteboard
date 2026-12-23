import type { NoteboardDB } from '../db/db';
import { createFolder, createNotebookFromPages, type PageSpec } from '../db/library';
import type { ID, LibraryItem } from '../model/types';
import { propertyText, type DriveClient, type DriveFile } from './drive';
import { expandLocalOnly, getLocalOnlyRoots } from './localOnly';

/**
 * PDFs sent by the "Add to Noteboard" shortcut. They wait in the Noteboard folder in Drive as
 * shared_<id>_<name>.pdf until a device takes them in as notebooks.
 *
 * Two devices may do that at the same moment. So all ids come from the id in the file name: both
 * make the same notebook, which the normal merge joins into one. The Drive file is then renamed
 * to what the sync calls imported PDFs, so nothing is uploaded a second time.
 */
const SHARED = /^shared_([0-9a-f-]{36})_(.*)\.pdf$/s;
export const SHARED_FOLDER = 'Shared to Noteboard';
const FOLDER_ID = 'shared-to-noteboard';

export const isShared = (f: DriveFile) => SHARED.test(f.name);

/** Page sizes of a PDF; null = not a PDF that can be opened (broken, or it needs a password). */
export type ReadPdf = (data: Blob, fileId: ID) => Promise<PageSpec[] | null>;

/** The folder for shared PDFs. Renaming or moving it is fine; after deleting it a new one is made. */
async function sharedFolder(db: NoteboardDB): Promise<ID> {
  const items = await db.items.toArray();
  const byId = new Map(items.map((i) => [i.id, i]));
  const localOnly = expandLocalOnly(items, await getLocalOnlyRoots(db));
  const usable = (item: LibraryItem | undefined) => {
    for (let i = item, depth = 0; i && depth < 100; i = i.parentId ? byId.get(i.parentId) : undefined, depth++) if (i.deleted || i.trashedAt) return false;
    return !localOnly.has(item!.id);
  };
  for (let n = 1; ; n++) {
    const id = n === 1 ? FOLDER_ID : `${FOLDER_ID}-${n}`;
    const found = byId.get(id);
    if (!found) return (await createFolder(db, SHARED_FOLDER, null, id)).id;
    if (usable(found)) return id;
  }
}

/**
 * Takes one shared PDF in. Returns the Drive file as it is now (null: moved to the Drive trash)
 * and what to tell the user, if anything.
 */
export async function takeIn(db: NoteboardDB, drive: DriveClient, file: DriveFile, readPdf: ReadPdf): Promise<{ file: DriveFile | null; notice?: { text: string; failed: boolean } }> {
  const [, id, title] = SHARED.exec(file.name)!;
  const name = title!.trim() || 'Shared PDF';
  const fileId = `${id}-pdf`;
  const known = await db.items.get(id!);
  // Another device is taking it in right now: its pages are here, the notebook comes with the next sync.
  if (!known && (await db.pages.get(`${id}-1`))) return { file };
  let notice;
  if (!known?.deleted && !(await db.files.get(fileId))) {
    const data = new Blob([await drive.downloadBlob(file.id)], { type: 'application/pdf' });
    const pages = known ? [] : await readPdf(data, fileId);
    if (!pages) {
      await drive.trash(file.id);
      return { file: null, notice: { text: `“${name}” could not be added. It is damaged, or protected with a password. A PDF with a password can be added in Noteboard with New, “Import PDF”.`, failed: true } };
    }
    const time = Date.parse(file.modifiedTime) || Date.now();
    await db.files.put({ id: fileId, name: `${name}.pdf`, mime: 'application/pdf', size: data.size, data, createdAt: time, uploaded: 1 });
    if (!known) {
      const folder = await sharedFolder(db);
      await createNotebookFromPages(db, name, folder, pages, undefined, { id: id!, now: time });
      notice = { text: `“${name}” was added to “${(await db.items.get(folder))!.name}”.`, failed: false };
    }
  }
  const renamed = await drive.rename(file.id, `file_${fileId}.pdf`, { kind: 'file', fileId, name: propertyText(`${name}.pdf`) });
  await db.sync.put({ key: `file_${fileId}`, fileId: renamed.id, remoteModified: renamed.modifiedTime });
  return { file: renamed, notice };
}
