import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MenuItem } from './Menu';
import { GOOGLE_API_KEY } from '../config';
import { db } from '../db/db';
import type { LibraryItem, Notebook } from '../model/types';
import { checkNotebookPasscode, sessionPasscode } from '../security/notebookLock';
import { createShare, listShares, lockedNotebooksIn, setShareDownload, stopShare, syncShares, type ShareRecord } from '../share/share';
import { getToken, signIn } from '../sync/auth';
import { DriveClient } from '../sync/drive';
import { Modal } from './Dialogs';
import { Icon } from './Icon';

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function DownloadSwitch({ on, busy, onChange }: { on: boolean; busy?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className="toggle-row share-download" role="switch" aria-checked={on} disabled={busy} onClick={() => onChange(!on)}>
      <span>
        Allow download
        <small>{on ? 'Viewers can save the notes as PDF' : 'Viewers see no download buttons'}</small>
      </span>
      <span className={`switch ${on ? 'on' : ''}`} />
    </button>
  );
}

/** The menu entry: says whether there is a link already. */
export function ShareMenuItem({ itemId, onClick }: { itemId: string; onClick: () => void }) {
  const shared = useLiveQuery(async () => (await listShares(db)).some((s) => s.itemId === itemId), [itemId]);
  return <MenuItem icon="link" label={shared ? 'Manage shared link' : 'Share by link'} onClick={onClick} />;
}

/** One link: copy, send, or stop sharing. */
function LinkRow({ record }: { record: ShareRecord }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="share-link">
      <input className="text-input" readOnly value={record.link} onFocus={(e) => e.target.select()} aria-label="Shared link" />
      <div className="share-link-actions">
        <button
          onClick={() =>
            void copy(record.link).then((ok) => {
              setCopied(ok);
              setTimeout(() => setCopied(false), 1800);
            })
          }
        >
          <Icon name={copied ? 'check' : 'link'} size={16} /> {copied ? 'Copied' : 'Copy link'}
        </button>
        {typeof navigator.share === 'function' && (
          <button onClick={() => void navigator.share({ title: record.name, url: record.link }).catch(() => undefined)}>
            <Icon name="share" size={16} /> Send
          </button>
        )}
        <button
          className="danger-text"
          disabled={busy}
          onClick={() => {
            if (!confirm(`Stop sharing “${record.name}”? The link stops working for everyone.`)) return;
            const token = getToken();
            if (!token) return alert('Connect Google Drive from the account menu, then try again.');
            setBusy(true);
            void stopShare(db, new DriveClient(token), record.manifestId)
              .catch(() => alert('Could not stop sharing. Check the internet connection and try again.'))
              .finally(() => setBusy(false));
          }}
        >
          Stop sharing
        </button>
      </div>
      <DownloadSwitch
        on={!!record.allowDownload}
        busy={busy}
        onChange={(on) => {
          const token = getToken();
          if (!token) return alert('Connect Google Drive from the account menu, then try again.');
          setBusy(true);
          void setShareDownload(db, new DriveClient(token), record.manifestId, on)
            .catch(() => alert('This could not be changed. Check the internet connection and try again.'))
            .finally(() => setBusy(false));
        }}
      />
      <small className="share-date">Shared {new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</small>
    </div>
  );
}

/**
 * Share a notebook or folder by link: a read-only snapshot anyone with the link can open.
 * Locked notebooks are encrypted with their passcode, so viewers must know it.
 */
export function ShareDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const shares = useLiveQuery(async () => (await listShares(db)).filter((s) => s.itemId === item.id), [item.id]);
  /** There is a link, and the user wants another one. */
  const [another, setAnother] = useState(false);
  const [locked, setLocked] = useState<Notebook[]>([]);
  const [passcodes, setPasscodes] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);

  useEffect(() => {
    // A link made or stopped on another device a moment ago.
    const token = getToken();
    if (token) void syncShares(db, new DriveClient(token)).catch(() => undefined);
    void lockedNotebooksIn(db, item.id).then((list) => {
      setLocked(list);
      setPasscodes(Object.fromEntries(list.map((n) => [n.id, sessionPasscode(n.id) ?? ''])));
    });
  }, [item.id]);

  const create = async () => {
    setError('');
    const token = getToken();
    if (!token) return setError('Connect Google Drive first: the shared copy is stored in your Drive.');
    const codes = new Map<string, string>();
    for (const nb of locked) {
      const code = passcodes[nb.id] ?? '';
      if (!nb.lock || !(await checkNotebookPasscode(nb.lock, code))) return setError(`The passcode for “${nb.name}” is wrong.`);
      codes.set(nb.id, code);
    }
    setProgress('Starting');
    try {
      await createShare(db, new DriveClient(token), item.id, codes, setProgress, allowDownload);
      setAnother(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sharing failed. Please try again.');
    } finally {
      setProgress(null);
    }
  };

  const what = item.kind === 'folder' ? 'this folder (every notebook in it)' : 'this notebook';
  return (
    <Modal title={`Share “${item.name}”`} onClose={onClose}>
      {!GOOGLE_API_KEY ? (
        <p className="settings-hint">
          Sharing by link needs a one-time setup (a free Google API key). Follow docs/SHARING_SETUP.md, then this button
          works.
        </p>
      ) : !shares ? null : shares.length > 0 && !another ? (
        <>
          <p className="settings-hint">
            {item.kind === 'folder' ? 'This folder' : 'This notebook'} is shared. Anyone with the link can view the copy made on the date shown below, but cannot edit it.
          </p>
          {shares
            .slice()
            .reverse()
            .map((r) => (
              <LinkRow key={r.manifestId} record={r} />
            ))}
          <p className="settings-hint">Changes made after that date are not included. To share them, create another link. The links above keep working until you stop them.</p>
          <button className="secondary wide-button" onClick={() => setAnother(true)}>
            <Icon name="plus" size={18} /> Create another link
          </button>
        </>
      ) : (
        <>
          <p className="settings-hint">
            Anyone with the link can view a copy of {what} as it is now. They cannot edit it, and later changes are not
            included.
          </p>
          {locked.length > 0 && (
            <div className="share-locked">
              <div className="field-label">
                <Icon name="lock" size={14} /> Locked notebooks stay locked
              </div>
              <p className="settings-hint">The copy is encrypted with the notebook passcode. Viewers must enter it to read the notebook.</p>
              {locked.map((nb) => (
                <label key={nb.id} className="share-passcode">
                  <span>{nb.name}</span>
                  <input
                    className="text-input"
                    type="password"
                    autoComplete="off"
                    placeholder="Notebook passcode"
                    value={passcodes[nb.id] ?? ''}
                    onChange={(e) => setPasscodes({ ...passcodes, [nb.id]: e.target.value })}
                  />
                </label>
              ))}
            </div>
          )}
          <DownloadSwitch on={allowDownload} busy={!!progress} onChange={setAllowDownload} />
          {error && <p className="form-error">{error}</p>}
          {!getToken() ? (
            <button className="primary wide-button" onClick={() => signIn()}>
              <Icon name="cloud" size={18} /> Connect Google Drive
            </button>
          ) : (
            <button className="primary wide-button" disabled={!!progress} onClick={() => void create()}>
              <Icon name="link" size={18} /> {progress ?? 'Create link'}
            </button>
          )}
        </>
      )}
      <div className="modal-actions">
        {another && (
          <button onClick={() => setAnother(false)} disabled={!!progress}>
            Back
          </button>
        )}
        <button onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
