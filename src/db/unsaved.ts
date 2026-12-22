/**
 * Ink the database refused to save (storage full, or Safari lost its connection to it). It stays on
 * the page and is tried again until it is saved; until then a warning is shown (ui/SaveWarning).
 * A copy goes to localStorage, so that it survives when the app is closed meanwhile.
 */
import type { ID, Stroke } from '../model/types';
import type { NoteboardDB } from './db';

export interface UnsavedEdit {
  db: NoteboardDB;
  pageId: ID;
  added: Stroke[];
  removedIds: ID[];
  updatedAt: number;
}

const RETRY_MS = 3_000;
const KEY = 'noteboard.unsaved.';
let waiting: UnsavedEdit[] = [];
let problem = '';
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let write: (edit: UnsavedEdit) => Promise<void> = async () => undefined;
const listeners = new Set<() => void>();
const recovered = new WeakSet<NoteboardDB>();

/** pages.ts says how an edit is written (it imports this file, not the other way round). */
export function setUnsavedWriter(writer: typeof write): void {
  write = writer;
}

export const onUnsaved = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const unsavedCount = (): number => waiting.length;
export const unsavedProblem = (): string => problem;
export const unsavedPages = (): ID[] => [...new Set(waiting.map((e) => e.pageId))];
export const unsavedOf = (db: NoteboardDB, pageId: ID): UnsavedEdit[] => (waiting.length ? waiting.filter((e) => e.db === db && e.pageId === pageId) : []);

function changed(db: NoteboardDB): void {
  for (const l of listeners) l();
  // Hidden notes must never be written down readable.
  if (db.inMemory) return;
  try {
    const mine = waiting.filter((e) => e.db === db).map(({ db: _db, ...edit }) => edit);
    if (mine.length) localStorage.setItem(KEY + db.name, JSON.stringify(mine));
    else localStorage.removeItem(KEY + db.name);
  } catch {
    /* no room there either: it is still in memory */
  }
}

export function keepUnsaved(edit: UnsavedEdit, error?: unknown): void {
  waiting = [...waiting, edit];
  if (error) problem = saveErrorText(error);
  changed(edit.db);
  timer ??= setTimeout(() => void retryUnsaved(), RETRY_MS);
}

/** Saves what is waiting, in the order it was made. */
export function retryUnsaved(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  flushing ??= (async () => {
    while (waiting.length) {
      const edit = waiting[0]!;
      try {
        await write(edit);
      } catch (error) {
        problem = saveErrorText(error);
        // Safari can lose its connection to the database for good: open it again.
        if (!edit.db.inMemory && !isFull(error)) {
          edit.db.close({ disableAutoOpen: false });
          await edit.db.open().catch(() => undefined);
        }
        for (const l of listeners) l();
        timer ??= setTimeout(() => void retryUnsaved(), RETRY_MS);
        return;
      }
      waiting = waiting.filter((e) => e !== edit);
      changed(edit.db);
    }
    problem = '';
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** At launch: what was still waiting when the app was closed. Returns how many edits came back. */
export async function recoverUnsaved(db: NoteboardDB): Promise<number> {
  if (recovered.has(db)) return 0;
  recovered.add(db);
  let saved: Omit<UnsavedEdit, 'db'>[];
  try {
    saved = JSON.parse(localStorage.getItem(KEY + db.name) ?? '[]') as Omit<UnsavedEdit, 'db'>[];
  } catch {
    return 0;
  }
  if (!Array.isArray(saved) || !saved.length) return 0;
  waiting = [...saved.map((edit) => ({ ...edit, db })), ...waiting];
  await retryUnsaved();
  return saved.length;
}

function isFull(error: unknown): boolean {
  const e = error as { name?: string; inner?: { name?: string }; message?: string } | null;
  return [e?.name, e?.inner?.name].includes('QuotaExceededError') || /quota/i.test(e?.message ?? '');
}

/** An error of the database in words that help. */
export function saveErrorText(error: unknown): string {
  if (isFull(error)) return 'This iPad has no storage space left for Noteboard. Free up space on the iPad, then try again.';
  return error instanceof Error && error.message ? error.message : String(error);
}
