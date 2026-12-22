/**
 * A recording is saved every few seconds while it is made, so that nothing is lost when iPadOS
 * closes the app. The parts are put together at the next launch.
 */
import type { ID, Recording } from '../model/types';
import type { AudioPart, NoteboardDB } from './db';
import { addRecording } from './library';

/** A recording with a part this new may still be running (in another window). */
const RUNNING_MS = 30_000;

export const savePart = (db: NoteboardDB, part: AudioPart): Promise<unknown> => db.audioParts.put(part);

export const dropParts = (db: NoteboardDB, rec: ID): Promise<number> => db.audioParts.where('rec').equals(rec).delete();

const running = new WeakSet<NoteboardDB>();

export async function recoverRecordings(db: NoteboardDB, now = Date.now()): Promise<{ notebookId: ID; recording: Recording }[]> {
  if (running.has(db)) return [];
  running.add(db);
  try {
    return await recover(db, now);
  } finally {
    running.delete(db);
  }
}

async function recover(db: NoteboardDB, now: number): Promise<{ notebookId: ID; recording: Recording }[]> {
  const out: { notebookId: ID; recording: Recording }[] = [];
  const ids = new Set((await db.audioParts.toCollection().primaryKeys()).map((k) => k[0]));
  for (const rec of ids) {
    const parts = (await db.audioParts.where('rec').equals(rec).toArray()).sort((a, b) => a.n - b.n);
    const [first, last] = [parts[0]!, parts[parts.length - 1]!];
    if (now - last.at < RUNNING_MS) continue;
    const notebook = await db.items.get(first.notebookId);
    // Hidden or deleted meanwhile, or saved after all.
    if (notebook?.kind === 'notebook' && !notebook.deleted && !notebook.recordings?.some((r) => r.id === rec) && !notebook.deletedRecordingIds?.includes(rec)) {
      const name = `${first.note ? 'Voice note' : 'Recording'} ${new Date(first.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} (recovered)`;
      const audio = new Blob(parts.map((p) => p.data), { type: first.mime });
      const recording = await addRecording(db, notebook.id, audio, last.at - first.startedAt, name, rec, first.note);
      out.push({ notebookId: notebook.id, recording });
    }
    await dropParts(db, rec);
  }
  return out;
}
