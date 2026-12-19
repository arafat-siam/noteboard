import { useSyncExternalStore } from 'react';
import { formatBytes } from '../sync/account';
import type { Cleaned } from '../sync/cleanup';
import { sync } from '../sync/instance';
import { Modal } from './Dialogs';
import { runTask } from './tasks';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "4 files and 2 pages" */
function what(c: Cleaned): string {
  return [c.files ? count(c.files, 'file', 'files') : '', c.pages ? count(c.pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');
}

/**
 * "Free up space". Looking and removing both go on when the window is closed, so this state
 * belongs to the app and not to the window.
 */
export interface FreeSpace {
  phase: 'closed' | 'looking' | 'found' | 'failed';
  /** The window is on screen; otherwise BackgroundTasks shows how far it is. */
  open: boolean;
  found: Cleaned | null;
}

let state: FreeSpace = { phase: 'closed', open: false, found: null };
const listeners = new Set<() => void>();
function set(part: Partial<FreeSpace>): void {
  state = { ...state, ...part };
  for (const l of listeners) l();
}

export function useFreeSpace(): FreeSpace {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
  );
}

function look(): void {
  set({ phase: 'looking', found: null });
  sync.freeSpace(true).then(
    (found) => set({ phase: 'found', found }),
    () => set({ phase: 'failed' }),
  );
}

export function openFreeSpace(): void {
  set({ open: true });
  if (state.phase === 'closed' || state.phase === 'failed') look();
}

export const closeFreeSpace = () => set({ phase: 'closed', open: false, found: null });

function remove(found: Cleaned): void {
  closeFreeSpace();
  runTask('Freeing up space', undefined, async (onProgress) => {
    const freed = await sync.freeSpace(false, { only: new Set(found.keys), onProgress }).catch(() => {
      throw new Error('Not all deleted items could be removed. Please check the connection and try again.');
    });
    return `${formatBytes(freed.driveBytes)} in Google Drive has been freed.`;
  });
}

/** Removes what deleted notes left behind in Google Drive, without waiting 30 days. */
export function FreeSpaceDialog() {
  const { phase, open, found } = useFreeSpace();
  if (!open || phase === 'closed') return null;
  const later = () => set({ open: false });
  const nothing = !!found && !found.files && !found.pages;
  return (
    <Modal title="Free up space" onClose={phase === 'looking' ? later : closeFreeSpace}>
      {phase === 'looking' && (
        <p className="dialog-text" role="status">
          Syncing, then looking for deleted items that still use space. You can continue to use Noteboard meanwhile.
        </p>
      )}
      {phase === 'failed' && (
        <p className="dialog-text danger-text" role="alert">
          This did not work. Please check the connection and try again.
        </p>
      )}
      {phase === 'found' && nothing && <p className="dialog-text">There is nothing to remove. Deleted notes do not use any space in Google Drive.</p>}
      {phase === 'found' && found && !nothing && (
        <>
          <p className="dialog-text">
            <b>{formatBytes(found.driveBytes)}</b> in Google Drive{found.deviceBytes > 0 && ` and ${formatBytes(found.deviceBytes)} on this iPad`} can be freed. This is {what(found)} from notes, pictures and recordings you deleted.
          </p>
          <p className="dialog-text muted">
            Your notes and everything in the Trash of Noteboard are kept. The deleted items are removed for good, and this cannot be undone. If you use Noteboard on another device, please sync it first.
          </p>
        </>
      )}
      <div className="modal-actions">
        {phase === 'looking' ? (
          <button className="primary" onClick={later}>
            Continue in background
          </button>
        ) : nothing ? (
          <button className="primary" onClick={closeFreeSpace}>
            Done
          </button>
        ) : (
          <>
            <button onClick={closeFreeSpace}>Cancel</button>
            {found ? (
              <button className="danger" onClick={() => remove(found)}>
                Free up space
              </button>
            ) : (
              <button className="primary" onClick={look}>
                Try again
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
