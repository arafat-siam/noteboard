import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatBytes } from '../sync/account';
import type { Cleaned } from '../sync/cleanup';
import { sync } from '../sync/instance';
import { Modal } from './Dialogs';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "4 files and 2 pages" */
function what(c: Cleaned): string {
  return [c.files ? count(c.files, 'file', 'files') : '', c.pages ? count(c.pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');
}

/** Removes what deleted notes left behind in Google Drive, without waiting 30 days. */
export function FreeSpaceDialog({ onClose }: { onClose: () => void }) {
  const [found, setFound] = useState<Cleaned | null>(null);
  const [freed, setFreed] = useState<Cleaned | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);

  const run = async (dryRun: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      (dryRun ? setFound : setFreed)(await sync.freeSpace(dryRun));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run(true);
  }, []);

  const nothing = !!found && !found.files && !found.pages;
  return createPortal(
    <Modal title="Free up space" onClose={busy ? () => undefined : onClose}>
      {busy ? (
        <p className="dialog-text" role="status">
          {found ? 'Removing deleted items from Google Drive.' : 'Syncing, then looking for deleted items that still use space.'}
        </p>
      ) : freed ? (
        <p className="dialog-text" role="status">
          {formatBytes(freed.driveBytes)} in Google Drive has been freed. Google may need some time to show it.
        </p>
      ) : nothing ? (
        <p className="dialog-text">There is nothing to remove. Deleted notes do not use any space in Google Drive.</p>
      ) : found ? (
        <>
          <p className="dialog-text">
            <b>{formatBytes(found.driveBytes)}</b> in Google Drive{found.deviceBytes > 0 && ` and ${formatBytes(found.deviceBytes)} on this iPad`} can be freed. This is {what(found)} from notes, pictures and recordings you deleted.
          </p>
          <p className="dialog-text muted">
            Your notes and everything in the Trash of Noteboard are kept. The deleted items are removed for good, and this cannot be undone. If you use Noteboard on another device, please sync it first.
          </p>
        </>
      ) : null}
      {failed && (
        <p className="dialog-text danger-text" role="alert">
          This did not work. Please check the connection and try again.
        </p>
      )}
      <div className="modal-actions">
        {freed || nothing ? (
          <button className="primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button onClick={onClose} disabled={busy}>
              Cancel
            </button>
            {found ? (
              <button className="danger" onClick={() => void run(false)} disabled={busy}>
                Free up space
              </button>
            ) : (
              <button className="primary" onClick={() => void run(true)} disabled={busy}>
                Try again
              </button>
            )}
          </>
        )}
      </div>
    </Modal>,
    document.body,
  );
}
