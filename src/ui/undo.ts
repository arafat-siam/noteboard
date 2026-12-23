import { db, type NoteboardDB } from '../db/db';
import { moveItems, placesOf, putBack, restoreItems, trashItems } from '../db/library';
import { deletePages, movePages, setPageOrder } from '../db/pages';
import { restorePages } from '../db/pageTrash';
import type { ID } from '../model/types';
import { offerUndo } from './tasks';
import { act } from './useLibrary';

/** Deleting and moving with an "Undo" button on a small card, for a few seconds. */

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

function offer(text: string, on: NoteboardDB, undo: () => Promise<unknown>): void {
  offerUndo(text, () => {
    // The hidden notes were opened or closed meanwhile.
    if (db === on) void act(undo);
  });
}

export async function trashWithUndo(ids: ID[]): Promise<void> {
  const on = db;
  await act(async () => {
    await trashItems(on, ids);
    offer(`${ids.length === 1 ? 'Moved' : `${count(ids.length, 'item')} moved`} to the Trash`, on, () => restoreItems(on, ids));
  });
}

export async function moveWithUndo(ids: ID[], target: ID | null): Promise<void> {
  const on = db;
  await act(async () => {
    const before = await placesOf(on, ids);
    await moveItems(on, ids, target);
    const moved = before.filter((p) => p.parentId !== target);
    if (moved.length) offer(`${count(moved.length, 'item')} moved`, on, () => putBack(on, moved, target));
  });
}

/** Returns how many were deleted. */
export async function deletePagesWithUndo(notebookId: ID, ids: ID[]): Promise<number> {
  const on = db;
  const deleted = await deletePages(on, notebookId, ids);
  if (deleted) offer(`${count(deleted, 'page')} moved to the Trash`, on, () => restorePages(on, notebookId, ids));
  return deleted;
}

export async function movePagesWithUndo(notebookId: ID, ids: ID[], toIndex: number): Promise<void> {
  const on = db;
  const before = await on.items.get(notebookId);
  await movePages(on, notebookId, ids, toIndex);
  const after = await on.items.get(notebookId);
  if (before?.kind !== 'notebook' || after?.kind !== 'notebook' || before.pageIds.join() === after.pageIds.join()) return;
  offer(`${count(ids.length, 'page')} moved`, on, () => setPageOrder(on, notebookId, before.pageIds));
}
