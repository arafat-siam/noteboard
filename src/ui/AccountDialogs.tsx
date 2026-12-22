import { tell } from './ask';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { mainDb, NoteboardDB } from '../db/db';
import { claimLibrary, libraryFor, setActiveLibrary } from '../db/libraries';
import { clearClip } from '../ink/clipboard';
import { forgetAccount } from '../sync/account';
import { signOut } from '../sync/auth';
import { DRIVE_ACCOUNT, whereNotesAre, type NotesWhere } from '../sync/engine';
import { sync, useSyncStatus } from '../sync/instance';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { SaveCopy } from './SaveCopy';

const pages = (n: number) => `${n} page${n === 1 ? '' : 's'}`;
const OPEN_EVENT = 'noteboard-account-choice';

export function openAccountChoice(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Opens the library of `email` (a new, empty one at first). The notes of `previous` stay where they are. */
async function openLibraryOf(email: string, previous: string | null): Promise<void> {
  const name = libraryFor(email);
  const next = new NoteboardDB(name);
  await next.setMeta(DRIVE_ACCOUNT, email);
  next.close();
  setActiveLibrary(name, email, previous);
  clearClip();
  location.reload();
}

/** Signed in with another Google account than the one the notes on this iPad belong to. */
export function AccountChoice() {
  const status = useSyncStatus();
  const changed = status.state === 'account-changed' ? status : null;
  const email = changed?.email ?? null;
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [where, setWhere] = useState<NotesWhere | null>(null);
  const [busy, setBusy] = useState(false);

  // Chosen before: this account has its own notes on this iPad.
  useEffect(() => {
    if (changed?.kept) void openLibraryOf(changed.email, changed.previous);
  }, [changed?.kept, email]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (email) void whereNotesAre(mainDb).then(setWhere);
  }, [email, closedFor]);

  useEffect(() => {
    const open = () => setClosedFor(null);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);

  if (!changed || changed.kept || closedFor === email || !where) return null;
  const { previous } = changed;
  const onlyHere = where.waiting + where.localOnly;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      tell(`That did not work. Your notes have not changed. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Another Google account" onClose={() => setClosedFor(email)}>
      <div className="account-choice">
        <p>
          You are signed in as <b>{email}</b>. The notes on this iPad belong to <b>{previous ?? 'another account'}</b>.
        </p>
        <ul>
          {where.safe > 0 && (
            <li>
              <Icon name="cloudCheck" size={18} />
              <span>
                {pages(where.safe)} {where.safe === 1 ? 'is' : 'are'} safe in the Google Drive of {previous ?? 'that account'}.
              </span>
            </li>
          )}
          {onlyHere > 0 && (
            <li className="risk">
              <Icon name="warning" size={18} />
              <span>
                {pages(onlyHere)} {onlyHere === 1 ? 'is' : 'are'} only on this iPad. If Noteboard is removed from the Home Screen, {onlyHere === 1 ? 'it is' : 'they are'} lost.
              </span>
            </li>
          )}
        </ul>
        {onlyHere > 0 && <SaveCopy kind="backup" label="Save a copy first" />}

        <button className="choice" disabled={busy || !previous} onClick={() => void run(() => openLibraryOf(changed.email, previous))}>
          <b>Keep separate</b>
          <span>
            {previous
              ? `You see only the notes of ${email}. The other notes stay on this iPad, out of sight, until you sign in as ${previous} again.`
              : 'Not available, because it is not known which account these notes belong to.'}
          </span>
        </button>
        <button
          className="choice"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              claimLibrary(changed.email);
              await sync.useThisAccount();
            })
          }
        >
          <b>Add to this account</b>
          <span>
            These notes are also copied to the Google Drive of {email}, together with the notes already there.
            {where.localOnly > 0 && ' Notebooks marked “Keep on this iPad only” are not uploaded.'}
          </span>
        </button>
      </div>
      <div className="modal-actions">
        <button onClick={() => setClosedFor(email)}>Cancel</button>
      </div>
    </Modal>
  );
}

/** Disconnecting Google Drive: offers to upload what is still waiting first. */
export function DisconnectDialog({ onClose }: { onClose: () => void }) {
  const [where, setWhere] = useState<NotesWhere | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void whereNotesAre(mainDb).then(setWhere);
  }, []);
  if (!where) return null;
  // Signed in with an account these notes do not belong to: they cannot be uploaded now.
  const canSync = !['account-changed', 'needs-sign-in'].includes(sync.current.state);
  const waiting = canSync && (where.waiting > 0 || where.changes);

  const disconnect = () => {
    signOut();
    forgetAccount();
    onClose();
    void sync.syncNow();
  };
  const syncFirst = async () => {
    setBusy(true);
    setFailed(false);
    // The second round takes what was written during the first.
    let now = where;
    for (let i = 0; i < 2 && (now.waiting || now.changes); i++) {
      await sync.syncNow(true);
      now = await whereNotesAre(mainDb);
    }
    setBusy(false);
    setWhere(now);
    if (now.waiting || now.changes) setFailed(true);
    else disconnect();
  };

  return createPortal(
    <Modal title="Disconnect Google Drive" onClose={busy ? () => undefined : onClose}>
      <p className="dialog-text">
        {where.waiting > 0
          ? `${pages(where.waiting)} ${where.waiting === 1 ? 'is' : 'are'} not in Google Drive yet, only on this iPad.`
          : where.changes
            ? 'Some changes are not in Google Drive yet, only on this iPad.'
            : 'Your notes remain on this iPad and in Google Drive.'}
      </p>
      {failed && (
        <p className="dialog-text danger-text" role="alert">
          Not everything could be uploaded. Check the connection and try again.
        </p>
      )}
      <div className="modal-actions">
        <button onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button onClick={disconnect} disabled={busy} className={waiting ? undefined : 'primary'}>
          {waiting ? 'Disconnect now' : 'Disconnect'}
        </button>
        {waiting && (
          <button className="primary" onClick={() => void syncFirst()} disabled={busy}>
            {busy ? 'Syncing…' : 'Sync, then disconnect'}
          </button>
        )}
      </div>
    </Modal>,
    document.body,
  );
}
