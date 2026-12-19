import { GOOGLE_API_KEY } from '../config';
import { exportNotebookPdf, safeFilename, type FileSource } from '../export/exporters';
import { forgetPdf } from '../pdf/pdf';
import { downloadPublic } from '../sync/drive';
import { unseal } from './seal';
import type { NotebookContent, SharedFolder, SharedNotebook } from './share';
import { makeZip, type ZipEntry } from './zip';

/** PDFs of shared notebooks, made on the viewer's device from the shared copy. */
export interface OpenNotebook {
  content: NotebookContent;
  /** For the files of a locked notebook. */
  passcode: string | null;
}

export type ReadAsset = (driveId: string) => Promise<Uint8Array>;
const readPublic: ReadAsset = (driveId) => downloadPublic(driveId, GOOGLE_API_KEY);

/** Throws if a picture or PDF cannot be downloaded: a PDF with parts missing would go unnoticed. */
export async function sharedNotebookPdf(name: string, { content, passcode }: OpenNotebook, read: ReadAsset = readPublic): Promise<Blob> {
  const files = new Map<string, { data: Blob; mime: string }>();
  for (const [id, asset] of Object.entries(content.assets)) {
    const bytes = await read(asset.driveId);
    files.set(id, { data: new Blob([(passcode ? await unseal(bytes, passcode) : bytes) as BlobPart], { type: asset.mime }), mime: asset.mime });
  }
  const source: FileSource = { files: { get: async (id) => files.get(id) } };
  try {
    return await exportNotebookPdf({ name }, content.pages, source);
  } finally {
    for (const id of files.keys()) forgetPdf(id);
  }
}

/** "Maths", "Maths (2)": no two files with the same name in a folder. */
function uniquePath(taken: Set<string>, folder: string, name: string, ending: string): string {
  for (let n = 1; ; n++) {
    const path = `${folder}${safeFilename(name)}${n > 1 ? ` (${n})` : ''}${ending}`;
    if (taken.has(path.toLowerCase())) continue;
    taken.add(path.toLowerCase());
    return path;
  }
}

export interface FolderTree {
  folders: SharedFolder[];
  folderOf: (n: SharedNotebook) => string;
}

/** Notebooks in a folder and in the folders inside it, with the path each gets in the ZIP. */
export function zipPaths(tree: FolderTree, notebooks: SharedNotebook[], folder: { id: string; name: string }): { notebook: SharedNotebook; path: string }[] {
  const taken = new Set<string>();
  const out: { notebook: SharedNotebook; path: string }[] = [];
  const seen = new Set<string>();
  const walk = (id: string, prefix: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const n of notebooks) if (tree.folderOf(n) === id) out.push({ notebook: n, path: uniquePath(taken, prefix, n.name, '.pdf') });
    for (const f of tree.folders) if (f.parentId === id) walk(f.id, `${uniquePath(taken, prefix, f.name, '')}/`);
  };
  walk(folder.id, `${safeFilename(folder.name)}/`);
  return out;
}

/** One ZIP with a PDF per notebook. Locked notebooks that were not opened are left out. */
export async function sharedFolderZip(
  list: { notebook: SharedNotebook; path: string }[],
  open: (n: SharedNotebook) => OpenNotebook | undefined,
  onProgress: (done: number, total: number) => void,
  read: ReadAsset = readPublic,
): Promise<{ zip: Blob; skipped: string[] }> {
  const ready = list.flatMap(({ notebook, path }) => {
    const opened = open(notebook);
    return opened ? [{ notebook, path, opened }] : [];
  });
  const skipped = list.filter((l) => !open(l.notebook)).map((l) => l.notebook.name);
  if (!ready.length) throw new Error('Every notebook here is locked. Open them with their passcode first.');
  const entries: ZipEntry[] = [];
  onProgress(0, ready.length);
  for (const { notebook, path, opened } of ready) {
    entries.push({ path, data: await sharedNotebookPdf(notebook.name, opened, read) });
    onProgress(entries.length, ready.length);
    await new Promise((r) => setTimeout(r)); // let the screen show it
  }
  return { zip: await makeZip(entries), skipped };
}
