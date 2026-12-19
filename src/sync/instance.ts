import { useEffect, useState } from 'react';
import { mainDb } from '../db/db';
import { hasOwnLibrary } from '../db/libraries';
import { SyncEngine, type SyncStatus } from './engine';
import { keptFiles } from './keep';
import { notify } from '../ui/tasks';
import { hoveredWithin, penActiveWithin } from '../ink/penState';

export const sync = new SyncEngine(mainDb, hasOwnLibrary);
// Sync never competes with the Pencil: it waits while you write (and 3 s after) and while the
// Pencil hovers (sync work on the main thread made the hover pointer stutter and look doubled).
sync.deferWhile(() => penActiveWithin(3_000) || hoveredWithin(1_500));

sync.keepFiles(keptFiles);
sync.notify = notify;

export function useSyncStatus(): SyncStatus {
  const [status, setStatus] = useState(sync.current);
  useEffect(() => sync.subscribe(setStatus), []);
  return status;
}
