import { useState, useSyncExternalStore } from 'react';
import { db } from '../db/db';
import { loadPage } from '../db/pages';
import { onUnsaved, retryUnsaved, unsavedCount, unsavedPages, unsavedProblem } from '../db/unsaved';
import { exportNotebookPdf, safeFilename, shareOrDownload } from '../export/exporters';
import type { Page } from '../model/types';
import { Icon } from './Icon';

/** Stays on the screen while something written could not be saved (db/unsaved.ts). */
export function SaveWarning() {
  const count = useSyncExternalStore(onUnsaved, unsavedCount);
  const [busy, setBusy] = useState(false);
  if (!count) return null;
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work()
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const exportPages = async () => {
    // With the ink that is not saved yet (loadPage adds it).
    const pages = (await Promise.all(unsavedPages().map((id) => loadPage(db, id)))).filter((p): p is Page => !!p);
    if (pages.length) await shareOrDownload(await exportNotebookPdf({ name: 'Unsaved pages' }, pages), `${safeFilename('Unsaved pages')}.pdf`);
  };
  return (
    <div className="save-warning" role="alert">
      <Icon name="warning" size={20} />
      <div>
        <b>Your latest changes are not saved yet</b>
        <p>{unsavedProblem() || 'Noteboard keeps trying.'} Please keep Noteboard open.</p>
      </div>
      <button className="primary" disabled={busy} onClick={() => run(retryUnsaved)}>
        Try again
      </button>
      <button className="secondary" disabled={busy} onClick={() => run(exportPages)}>
        Export as PDF
      </button>
    </div>
  );
}
