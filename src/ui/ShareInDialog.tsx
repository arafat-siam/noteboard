import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createShareKey, removeShareKey, savedShareKey, shareKeyStatus, type ShareKeyStatus } from '../sync/shareKey';
import { Modal } from './Dialogs';
import { Icon } from './Icon';

function CopyRow({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="sharein-copy">
      <span>{label}</span>
      <code>{secret ? `${value.slice(0, 9)}…${value.slice(-4)}` : value}</code>
      <button
        className="secondary"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => window.prompt('Copy this text:', value))}
      >
        <Icon name={copied ? 'check' : 'copy'} size={16} /> {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "Add from other apps": the personal key for the shortcut in the iPad's share menu. */
export function ShareInDialog({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<ShareKeyStatus | null>(null);
  const [key, setKey] = useState<string | null>(savedShareKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<{ status: ShareKeyStatus; key: string | null }>) => {
    setBusy(true);
    setError('');
    try {
      const now = await work();
      setStatus(now.status);
      setKey(now.key);
    } catch (e) {
      setError(e instanceof Error && e.name === 'Error' ? e.message : 'The server could not be reached. Check the internet connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(shareKeyStatus), []);

  const create = () => {
    if (status?.on && !window.confirm('Create a new key? The old key stops working, and the shortcut needs the new one.')) return;
    void run(createShareKey);
  };
  const turnOff = () => {
    if (!window.confirm('Turn off “Add to Noteboard”? The shortcut stops working on all devices. PDFs that were already added remain.')) return;
    void run(async () => {
      await removeShareKey();
      return { status: { on: false }, key: null };
    });
  };
  const address = `${location.origin}/api/share`;

  return createPortal(
    <Modal title="Add from other apps" onClose={onClose}>
      <p className="dialog-text">
        Send PDFs to Noteboard from the share menu of other apps. They are placed in the folder “Shared to Noteboard” at the next sync. This uses a shortcut in Apple's free Shortcuts
        app, which you set up once.
      </p>
      {status?.on && status.last && (
        <p className={`dialog-text${status.last.problem ? ' danger-text' : ''}`}>
          Last used {when(status.last.at)}.{status.last.problem && ` It did not work: ${status.last.problem}`}
        </p>
      )}
      {status?.on && key && (
        <div className="sharein-copies">
          <CopyRow label="Address" value={address} />
          <CopyRow label="Key" value={key} secret />
        </div>
      )}
      {status?.on && !key && <p className="dialog-text">The key was created on another device and can be copied only there.</p>}
      {status?.on && (
        <p className="dialog-text muted">
          Do not share the key: it lets others add PDFs to your Noteboard. They cannot read your notes with it. Disconnecting Google Drive on the device that created the key turns it off.
        </p>
      )}
      {status && !status.on && (
        <p className="dialog-text muted">
          To make this work while Noteboard is closed, the server keeps your Google permission, locked with your personal key. The server does not keep the key. You can turn this off at any
          time.
        </p>
      )}
      {status?.on && key && (
        <details className="sharein-steps">
          <summary>How to set up the shortcut</summary>
          <ol>
            <li>Open the Shortcuts app and tap +. Tap the name at the top, choose Rename and type “Add to Noteboard”.</li>
            <li>
              Tap the information button (i) and turn on “Show in Share Sheet”. Return, tap the input types in the first block, choose Clear, and select only “PDFs”.
            </li>
            <li>
              Add the action “Get Contents of URL” and paste the address. Open its options: Method “POST”, Request Body “JSON”. Add a text field <b>key</b> with your key, and a text field{' '}
              <b>name</b> with the variable “Shortcut Input”. Tap that variable and choose “Name”.
            </li>
            <li>
              Add the action “Get Dictionary Value”. Set it to get the value for <b>upload</b> in “Contents of URL”.
            </li>
            <li>Add “Get Contents of URL” again, with “Dictionary Value” as its address. Method “PUT”, Request Body “File”, and as the file “Shortcut Input”.</li>
            <li>Add the action “Show Notification” and type “Added to Noteboard”. Tap Done.</li>
          </ol>
        </details>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        {status?.on && (
          <button onClick={turnOff} disabled={busy} className="danger-text">
            Turn off
          </button>
        )}
        {status && (
          <button className={status.on ? 'secondary' : 'primary'} onClick={create} disabled={busy}>
            {status.on ? 'New key' : 'Create key'}
          </button>
        )}
        <button onClick={onClose}>Done</button>
      </div>
      {!status && !error && <p className="dialog-text muted">Loading</p>}
    </Modal>,
    document.body,
  );
}
