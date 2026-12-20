import type { PDFDocumentProxy } from 'pdfjs-dist';
import { createContext } from 'react';
import type { AddLink, ID, Stroke, StrokeLink } from '../model/types';

/**
 * Links: on any item (web address, another page, another notebook), and the links that are
 * already inside imported PDFs (web links and jumps to other PDF pages).
 */

/** Cleans up a typed web address ("example.com" → "https://example.com"). Null if it isn't one. */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(text)) return text;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Short text for a link ("example.com/page", "Page 3", "Notebook"). */
export function describeLink(link: StrokeLink, pageNumber?: (id: ID) => number | undefined, notebookName?: (id: ID) => string | undefined): string {
  if (link.kind === 'url') {
    try {
      const u = new URL(link.url);
      return `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
    } catch {
      return link.url;
    }
  }
  if (link.kind === 'page') {
    const n = pageNumber?.(link.pageId);
    return n ? `Page ${n}` : 'A page';
  }
  if (link.kind === 'add') return 'Add a page';
  return notebookName?.(link.notebookId) ?? 'A notebook';
}

/** What exports and shared pages show: everything but the printed “+ Add …” buttons. */
export const forReading = (strokes: Stroke[]) => {
  const left = (s: Stroke) => s.link?.kind === 'add' || s.tool === 'audio';
  return strokes.some(left) ? strokes.filter((s) => !left(s)) : strokes;
};

/** Requests to follow a link (handled by the notebook editor). */
export const FOLLOW_LINK = 'noteboard-follow-link';
export type FollowRequest = Exclude<StrokeLink, AddLink> | (AddLink & { /** The page the button is on. */ pageId?: ID }) | { kind: 'pdfPage'; fileId: ID; pageIndex: number };

/** A printed “+ Add …” needs to know which page it is on. */
export const linkFrom = (link: StrokeLink, pageId: ID): FollowRequest => (link.kind === 'add' ? { ...link, pageId } : link);

/** `beside`: open it on the other side of the screen (or side by side, with one notebook open). */
export function followLink(link: FollowRequest, beside = false): void {
  window.dispatchEvent(new CustomEvent<FollowRequest & { beside: boolean }>(FOLLOW_LINK, { detail: { ...link, beside } }));
}

/** What opening a link beside this notebook is called here ("Open on the right"); null where it is not possible. */
export const OpenBeside = createContext<string | null>(null);

/** A change to a row of a template page, or "Edit template" for the whole page (handled by the notebook editor). */
export const FORM_ACTION = 'noteboard-form-action';
export interface FormAction {
  action: 'rename' | 'delete' | 'edit';
  pageId: ID;
  index: number;
}
export const askFormAction = (detail: FormAction) => void window.dispatchEvent(new CustomEvent<FormAction>(FORM_ACTION, { detail }));

/** A link area of an imported PDF page, in page units. */
export interface PdfLinkArea {
  x: number;
  y: number;
  width: number;
  height: number;
  url?: string;
  /** 0-based PDF page the link jumps to. */
  pageIndex?: number;
}

const cache = new Map<string, Promise<PdfLinkArea[]>>();

/** The links on one PDF page, scaled to a Noteboard page of the given size. Cached. */
export function pdfLinks(doc: PDFDocumentProxy, fileId: ID, pageIndex: number, width: number, height: number): Promise<PdfLinkArea[]> {
  const key = `${fileId}|${pageIndex}|${width}|${height}`;
  let found = cache.get(key);
  if (!found) {
    found = (async () => {
      const pdfPage = await doc.getPage(pageIndex + 1);
      const base = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: width / base.width });
      const out: PdfLinkArea[] = [];
      for (const a of await pdfPage.getAnnotations()) {
        if (a.subtype !== 'Link' || !Array.isArray(a.rect)) continue;
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect as number[]) as number[];
        const sy = height / viewport.height || 1;
        const area: PdfLinkArea = {
          x: Math.min(x1!, x2!),
          y: Math.min(y1!, y2!) * sy,
          width: Math.abs(x2! - x1!),
          height: Math.abs(y2! - y1!) * sy,
        };
        if (typeof a.url === 'string' && normalizeUrl(a.url)) area.url = normalizeUrl(a.url)!;
        else if (a.dest) {
          try {
            const dest = typeof a.dest === 'string' ? await doc.getDestination(a.dest) : (a.dest as unknown[]);
            const ref = dest?.[0];
            if (ref && typeof ref === 'object') area.pageIndex = await doc.getPageIndex(ref as { num: number; gen: number });
            else if (typeof ref === 'number') area.pageIndex = ref;
          } catch {
            continue;
          }
        } else continue;
        out.push(area);
      }
      return out;
    })().catch(() => []);
    cache.set(key, found);
  }
  return found;
}
