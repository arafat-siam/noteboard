import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { NoteboardDB } from '../db/db';
import { createNotebookFromPages, type PageSpec } from '../db/library';
import { appendPages } from '../db/pages';
import { newId, type ID, type Notebook } from '../model/types';
import type { CanvasRegion } from '../ink/render';

/** PDF points (1/72 in) to page units (CSS px at 96 dpi). */
export const PT_TO_UNITS = 96 / 72;

type PdfJs = typeof import('pdfjs-dist');
let pdfjsPromise: Promise<PdfJs> | null = null;

/** pdf.js is large, so it's loaded only when a PDF is first needed. */
export function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= (async () => {
    const [lib, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })();
  return pdfjsPromise;
}

const documents = new Map<ID, Promise<PDFDocumentProxy | null>>();

/**
 * The bytes of a stored file, or null when it is not on this device yet. Safari sometimes cannot
 * read a file for a moment ("The I/O read operation failed"): it is asked for again.
 */
export async function readStored(db: FileSource, fileId: ID, waits = [150, 600, 1500]): Promise<Uint8Array | null> {
  for (let i = 0; ; i++) {
    const file = await db.files.get(fileId);
    if (!file) return null;
    try {
      return new Uint8Array(await file.data.arrayBuffer());
    } catch (e) {
      const wait = waits[i];
      if (wait === undefined) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/** Frees a PDF that is not needed any more. */
export function forgetPdf(fileId: ID): void {
  const doc = documents.get(fileId);
  documents.delete(fileId);
  void doc?.then((d) => d?.destroy()).catch(() => undefined);
}

/** Where files are read from: the database, or the copies of a shared link. */
export interface FileSource {
  files: { get(id: ID): PromiseLike<{ data: Blob; mime: string } | undefined> };
}

/** Opens a stored PDF (cached). Null if the file isn't on this device yet (still syncing). */
export function getPdf(db: FileSource, fileId: ID): Promise<PDFDocumentProxy | null> {
  let doc = documents.get(fileId);
  if (!doc) {
    doc = (async () => {
      const data = await readStored(db, fileId);
      if (!data) return null;
      const lib = await loadPdfJs();
      return lib.getDocument({ data }).promise;
    })();
    documents.set(fileId, doc);
    // Don't cache "not downloaded yet": try again next time.
    void doc.then((d) => d ?? documents.delete(fileId)).catch(() => documents.delete(fileId));
  }
  return doc;
}

/** One page spec per PDF page, sized like the original. pdf.js takes the bytes over: hand it a copy. */
async function pageSpecs(bytes: Uint8Array, fileId: ID): Promise<PageSpec[]> {
  const lib = await loadPdfJs();
  const doc = await lib.getDocument({ data: bytes }).promise;
  try {
    const specs: PageSpec[] = [];
    for (let i = 0; i < doc.numPages; i++) {
      const page = await doc.getPage(i + 1);
      const viewport = page.getViewport({ scale: 1 });
      specs.push({
        width: Math.round(viewport.width * PT_TO_UNITS),
        height: Math.round(viewport.height * PT_TO_UNITS),
        background: { kind: 'pdf' as const, fileId, pageIndex: i },
      });
    }
    return specs;
  } finally {
    void doc.destroy();
  }
}

/** For the sync: null when the file is no PDF that can be opened. Other failures are thrown. */
export async function readPdfPages(data: Blob, fileId: ID): Promise<PageSpec[] | null> {
  const bytes = new Uint8Array(await data.arrayBuffer());
  try {
    return await pageSpecs(bytes, fileId);
  } catch (error) {
    if (error instanceof Error && ['InvalidPDFException', 'PasswordException', 'FormatError'].includes(error.name)) return null;
    throw error;
  }
}

/** The PDF without its password, or null when the password is wrong. What it holds is not changed. */
export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array | null> {
  const lib = await import('@cantoo/pdf-lib');
  let doc;
  try {
    doc = await lib.PDFDocument.load(bytes, { password, updateMetadata: false });
  } catch (error) {
    if (error instanceof Error && /password/i.test(error.message)) return null;
    throw error;
  }
  // What is left of the lock (it could be used to guess the password) and the old file's table.
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    const lock = object instanceof lib.PDFDict && ['V', 'R', 'O', 'U', 'P'].every((k) => object.has(lib.PDFName.of(k)));
    let table = false;
    if (object instanceof lib.PDFInvalidObject) {
      const raw = new Uint8Array(object.sizeInBytes());
      object.copyBytesInto(raw, 0);
      table = /\/Type\s*\/XRef\b/.test(new TextDecoder('latin1').decode(raw));
    }
    if (lock || table) doc.context.delete(ref);
  }
  return doc.save();
}

/** Asks for the password of a PDF; null = cancelled. */
export type AskPassword = (fileName: string, wrong: boolean) => Promise<string | null>;

/**
 * Reads a PDF, stores it (for sync) and returns its page specs. A protected one is stored without
 * its password, so that it opens on every device. Null when the user does not give the password.
 */
export async function readPdf(db: NoteboardDB, file: File, ask: AskPassword): Promise<PageSpec[] | null> {
  let bytes = new Uint8Array(await file.arrayBuffer());
  const fileId = newId();
  let specs: PageSpec[];
  try {
    specs = await pageSpecs(bytes.slice(), fileId);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'PasswordException') throw error;
    let open: Uint8Array | null = null;
    for (let wrong = false; !open; wrong = true) {
      const password = await ask(file.name, wrong);
      if (password === null) return null;
      open = await unlockPdf(bytes, password);
    }
    bytes = new Uint8Array(open);
    specs = await pageSpecs(bytes.slice(), fileId);
  }
  await db.files.put({
    id: fileId,
    name: file.name,
    mime: 'application/pdf',
    size: bytes.byteLength,
    data: new Blob([bytes], { type: 'application/pdf' }),
    createdAt: Date.now(),
    uploaded: 0,
  });
  return specs;
}

/** Imports a PDF as a new notebook: one page per PDF page, sized like the original. */
export async function importPdf(db: NoteboardDB, file: File, parentId: ID | null, ask: AskPassword): Promise<Notebook | null> {
  const specs = await readPdf(db, file, ask);
  if (!specs) return null;
  const name = file.name.replace(/\.pdf$/i, '') || 'Imported PDF';
  return createNotebookFromPages(db, name, parentId, specs);
}

/** Adds every page of another PDF to the end of an existing notebook. Returns the page count. */
export async function appendPdf(db: NoteboardDB, notebookId: ID, file: File, ask: AskPassword): Promise<number> {
  const specs = await readPdf(db, file, ask);
  if (!specs) return 0;
  return (await appendPages(db, notebookId, specs)).length;
}

/**
 * Renders the part of a PDF page that `region` covers into a fresh canvas at the region's
 * resolution (so PDFs stay sharp at any zoom). Cancel with the returned task.
 */
export async function renderPdfRegion(
  doc: PDFDocumentProxy,
  pageIndex: number,
  region: CanvasRegion,
  pixelWidth: number,
  pixelHeight: number,
): Promise<{ canvas: HTMLCanvasElement; task: RenderTask }> {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: region.k * PT_TO_UNITS });
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  const task = page.render({
    canvasContext: ctx,
    viewport,
    transform: [1, 0, 0, 1, -region.x * region.k, -region.y * region.k],
  });
  return { canvas, task };
}

/** The text of an imported PDF page, with each run's box in page units. */
export async function pdfPageText(doc: PDFDocumentProxy, pageIndex: number): Promise<{ text: string; runs: import('../db/db').PdfTextRun[] }> {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: PT_TO_UNITS });
  const content = await page.getTextContent();
  const [va, vb, vc, vd, ve, vf] = viewport.transform as number[];
  const runs: import('../db/db').PdfTextRun[] = [];
  let text = '';
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const [, , c, d, e, f] = item.transform as number[];
    // Text space → viewport (page units): viewport.transform × item.transform.
    const x = va! * e! + vc! * f! + ve!;
    const y = vb! * e! + vd! * f! + vf!;
    const height = Math.hypot(va! * c! + vc! * d!, vb! * c! + vd! * d!) || Math.hypot(c!, d!) * PT_TO_UNITS;
    if (item.str.trim()) runs.push({ str: item.str, x, y: y - height, width: item.width * PT_TO_UNITS, height });
    text += item.str + (item.hasEOL ? '\n' : ' ');
  }
  return { text: text.replace(/[ \t]+/g, ' ').trim(), runs };
}
