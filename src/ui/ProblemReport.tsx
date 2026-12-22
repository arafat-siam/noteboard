import { useEffect, useState } from 'react';
import { db, mainDb } from '../db/db';
import { storageState } from '../db/storage';
import { unsavedCount } from '../db/unsaved';
import { hiddenIsOpen } from '../hidden';
import { clearProblems, readProblems } from '../problems';
import { formatBytes } from '../sync/account';
import { sync } from '../sync/instance';
import { APP_VERSION } from '../version';
import { Modal } from './Dialogs';
import { Icon } from './Icon';

const at = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ');

/** Facts about the app and the device. No names, no note content, no e-mail address. */
async function facts(): Promise<string> {
  const normal = !hiddenIsOpen() || db === mainDb;
  const [notebooks, pages, waiting, storage] = await Promise.all([
    mainDb.items.filter((i) => i.kind === 'notebook' && !i.deleted).count(),
    mainDb.pages.count(),
    mainDb.pages.where('dirty').equals(1).count(),
    storageState(),
  ]);
  const problems = readProblems();
  return [
    `Noteboard ${APP_VERSION}`,
    `Date: ${at(Date.now())} UTC`,
    `Device: ${navigator.userAgent}`,
    `Screen: ${innerWidth} x ${innerHeight} at ${devicePixelRatio}, ${matchMedia('(display-mode: standalone)').matches ? 'Home Screen app' : 'browser tab'}`,
    `Language: ${navigator.language}, ${navigator.onLine ? 'online' : 'offline'}`,
    ...(normal ? [`Notebooks: ${notebooks}, pages: ${pages}, waiting to upload: ${waiting}, not saved: ${unsavedCount()}`] : []),
    `Storage: ${storage.used === null ? 'unknown' : formatBytes(storage.used)} used, ${storage.free === null ? 'unknown' : formatBytes(storage.free)} free, kept: ${storage.kept ?? 'unknown'}`,
    `Sync: ${sync.current.state}`,
    '',
    problems.length ? 'Errors noted on this device:' : 'No errors were noted on this device.',
    ...problems.map((p) => `${at(p.at)}${p.times > 1 ? ` (${p.times} times)` : ''} ${p.text}`),
  ].join('\n');
}

/** Everything that would be sent is on the screen; only the user sends it. */
export function ProblemReport({ onClose }: { onClose: () => void }) {
  const [what, setWhat] = useState('');
  const [found, setFound] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => void facts().then(setFound, (e: unknown) => setFound(`Noteboard ${APP_VERSION}\n${String(e)}`)), []);
  const text = `${what.trim() ? `${what.trim()}\n\n` : ''}${found}`;
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  };
  const share = async () => {
    try {
      await navigator.share({ title: 'Noteboard problem report', text });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await copy().catch(() => undefined);
    }
  };
  return (
    <Modal title="Report a problem" onClose={onClose}>
      <label className="field-label" htmlFor="problem-what">
        What happened?
      </label>
      <textarea id="problem-what" className="report-what" rows={3} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="For example: the page stayed empty after I zoomed in." />
      <div className="field-label">What the report contains</div>
      <pre className="report-facts" tabIndex={0}>
        {found}
      </pre>
      <p className="settings-hint">The report holds no notes, names or addresses, and nothing is sent by itself. You choose where it goes.</p>
      <div className="modal-actions">
        <button onClick={onClose}>Close</button>
        <button className="secondary" onClick={() => void copy().catch(() => undefined)} disabled={!found}>
          <Icon name={copied ? 'check' : 'copy'} size={16} /> {copied ? 'Copied' : 'Copy'}
        </button>
        {'share' in navigator && (
          <button className="primary" onClick={() => void share()} disabled={!found}>
            <Icon name="share" size={16} /> Share
          </button>
        )}
      </div>
      {readProblems().length > 0 && (
        <button
          className="link report-clear"
          onClick={() => {
            clearProblems();
            void facts().then(setFound);
          }}
        >
          Clear the noted errors
        </button>
      )}
    </Modal>
  );
}
