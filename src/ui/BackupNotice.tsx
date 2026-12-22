import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import { hiddenIsOpen } from '../hidden';
import { signIn } from '../sync/auth';
import { whereNotesAre } from '../sync/engine';
import { useSyncStatus } from '../sync/instance';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { SaveCopy } from './SaveCopy';

export const LAST_BACKUP = 'lastBackupAt';
const LATER = 'backupNoticeLater';
const DAY = 86_400_000;
export const BACKUP_DAYS = 14;

/** Should the notice be shown? `only`: pages that are nowhere else. */
export function backupDue(only: number, lastBackup: number | undefined, later: number | undefined, now = Date.now()): boolean {
  return only > 0 && now - (lastBackup ?? 0) >= BACKUP_DAYS * DAY && now >= (later ?? 0);
}

/** At the top of the library while there are notes that exist only on this device. */
export function BackupNotice() {
  const { state } = useSyncStatus();
  const [saving, setSaving] = useState(false);
  const connected = !['signed-out', 'not-configured', 'needs-sign-in'].includes(state);
  const found = useLiveQuery(async () => {
    if (hiddenIsOpen()) return null;
    const [where, last, later, ink] = [await whereNotesAre(db), await db.getMeta<number>(LAST_BACKUP), await db.getMeta<number>(LATER), await db.strokes.limit(1).count()];
    // Changes that are only waiting for the next sync need no backup.
    const only = !ink ? 0 : connected ? where.localOnly : where.localOnly + where.waiting;
    return { only, last, due: backupDue(only, last, later) };
  }, [connected]);
  if (!found || !found.only) return null;
  if (!found.due && !saving) {
    // Put off, or backed up lately: one line stays for as long as Google Drive is not connected.
    if (connected || state === 'not-configured') return null;
    return (
      <div className="backup-line" role="status">
        <Icon name="cloudOff" size={18} />
        <span>
          Google Drive is not connected. {found.last ? `Last backup: ${new Date(found.last).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.` : 'Your notes are not backed up.'}
        </span>
        <button className="link" onClick={() => signIn()}>
          Connect
        </button>
      </div>
    );
  }
  const pages = `${found.only} page${found.only === 1 ? ' is' : 's are'}`;
  return (
    <div className="backup-notice" role="status">
      <Icon name="cloudOff" size={22} />
      <div>
        <b>{pages} only on this device</b>
        <p>
          {found.last ? `Your last backup is from ${new Date(found.last).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}. ` : ''}
          If this iPad is lost or its data is cleared, these notes cannot be recovered.
        </p>
      </div>
      <div className="backup-notice-actions">
        {!connected && state !== 'not-configured' && (
          <button className="primary" onClick={() => signIn()}>
            {state === 'needs-sign-in' ? 'Sign in again' : 'Connect Google Drive'}
          </button>
        )}
        <button className="secondary" onClick={() => setSaving(true)}>
          Back up
        </button>
        <button className="link" onClick={() => void db.setMeta(LATER, Date.now() + 7 * DAY)}>
          Later
        </button>
      </div>
      {saving && (
        <Modal title="Back up your notes" onClose={() => setSaving(false)}>
          <p className="settings-hint">One file with all your notes, PDFs, pictures and recordings. Save it outside this iPad, for example in iCloud Drive or on a computer. You can bring it back with Settings, “Restore from a backup”.</p>
          <div className="menu-list">
            <SaveCopy kind="backup" label="Prepare the backup" className="" onSaved={() => setSaving(false)} />
          </div>
          <div className="modal-actions">
            <button onClick={() => setSaving(false)}>Close</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
