import { db } from '../db/db';
import type { ID } from '../model/types';
import { expandLocalOnly, getLocalOnlyRoots } from '../sync/localOnly';
import { askConfirm } from './ask';

/** Stickers and papers are synced. Asks first when their content is from a notebook kept on this iPad only. */
export async function leaveDevice(notebookId: ID): Promise<boolean> {
  if (!expandLocalOnly(await db.items.toArray(), await getLocalOnlyRoots(db)).has(notebookId)) return true;
  return askConfirm('Copy this out of a notebook that is kept on this iPad only?', { text: 'Stickers and papers are uploaded to your Google Drive with your other notes. The notebook itself stays on this iPad.', action: 'Save it' });
}
