import { renewAudioLinks } from './audioLinks';
import { samePiece } from './render';
import { db, mainDb } from '../db/db';
import { newId, type Page, type Stroke } from '../model/types';
import { boundsOf, strokePoints, type Point } from './geometry';

/**
 * Noteboard's own clipboard: copied ink / pictures, or copied pages. It works across notebooks
 * (copy here, open another notebook, paste) and survives a reload for this browser tab.
 * Pictures on the clipboard refer to files already stored on this device.
 */
export type Clip = { kind: 'ink'; strokes: Stroke[] } | { kind: 'pages'; pages: Page[] };

const KEY = 'noteboard.clipboard';
let current: Clip | null = null;
const listeners = new Set<() => void>();

try {
  const saved = sessionStorage.getItem(KEY);
  if (saved) current = JSON.parse(saved) as Clip;
} catch {
  current = null;
}

export function getClip(): Clip | null {
  return current;
}

/** Pictures and PDFs that the clipboard refers to. */
export function clipFiles(): string[] {
  if (!current) return [];
  const pages = current.kind === 'pages' ? current.pages : [];
  const strokes = current.kind === 'ink' ? current.strokes : pages.flatMap((p) => p.strokes);
  return [...strokes.map((s) => s.image?.fileId), ...pages.map((p) => p.background?.fileId)].filter((id): id is string => !!id);
}

export function setClip(clip: Clip): void {
  current = clip;
  try {
    // Copies of hidden notes are kept in memory only.
    if (db !== mainDb) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(clip));
  } catch {
    // Too big for session storage (many pages): still works until the app is reloaded.
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* storage unavailable */
    }
  }
  for (const l of listeners) l();
}

/** Empties the clipboard (when hidden notes open or close: pictures belong to one or the other). */
export function clearClip(): void {
  current = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
  for (const l of listeners) l();
}

export function onClipChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Copies of the clipboard ink for pasting: new ids, on top of everything (keeping their own
 * order), centred on `at` — or offset a little from where they were copied if `at` is null.
 */
export function inkForPaste(strokes: Stroke[], at: Point | null, now = Date.now()): Stroke[] {
  if (!strokes.length) return [];
  const b = boundsOf(strokes.flatMap(strokePoints));
  const dx = at ? at.x - (b.x + b.width / 2) : 24;
  const dy = at ? at.y - (b.y + b.height / 2) : 24;
  const ordered = [...strokes].sort((a, c) => a.createdAt - c.createdAt || a.id.localeCompare(c.id));
  // Pieces of one erased highlighter line stay one line (render.ts).
  const times: number[] = [];
  ordered.forEach((s, i) => times.push(i && samePiece(ordered[i - 1]!, s) ? times[i - 1]! : now + i / 1000));
  return renewAudioLinks(ordered).map((s, i) => {
    const points = s.points.slice();
    for (let j = 0; j + 1 < points.length; j += 3) {
      points[j] = points[j]! + dx;
      points[j + 1] = points[j + 1]! + dy;
    }
    return { ...s, id: newId(), points, createdAt: times[i]! };
  });
}
