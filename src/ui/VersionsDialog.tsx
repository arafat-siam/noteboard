import { useEffect, useState } from 'react';
import { db } from '../db/db';
import { listVersions, readVersion, VERSION_DAYS, type VersionRow } from '../db/versions';
import type { ID, Page } from '../model/types';
import { Modal } from './Dialogs';
import { PagePicture } from './PageManager';

const when = (at: number) => new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Earlier versions of a page: choose one, look at it, put it back. */
export function VersionsDialog({ pageId, onRestore, onClose }: { pageId: ID; onRestore: (version: Page) => void; onClose: () => void }) {
  const [rows, setRows] = useState<VersionRow[] | null>(null);
  const [chosen, setChosen] = useState<ID | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    void listVersions(db, pageId).then((found) => {
      setRows(found);
      setChosen(found[0]?.id ?? null);
    }, () => setRows([]));
  }, [pageId]);
  useEffect(() => {
    const row = rows?.find((r) => r.id === chosen);
    if (!row) return;
    let cancelled = false;
    setPage(null);
    setBroken(false);
    readVersion(row).then((p) => !cancelled && setPage(p), () => !cancelled && setBroken(true));
    return () => {
      cancelled = true;
    };
  }, [rows, chosen]);

  return (
    <Modal title="Earlier versions" onClose={onClose}>
      {rows && !rows.length ? (
        <p className="settings-hint">There are no earlier versions of this page yet. Noteboard keeps one from time to time while you write, for {VERSION_DAYS} days.</p>
      ) : (
        <div className="versions">
          <div className="versions-list" role="radiogroup" aria-label="Versions">
            {rows?.map((r) => (
              <button key={r.id} role="radio" aria-checked={r.id === chosen} className={r.id === chosen ? 'on' : ''} onClick={() => setChosen(r.id)}>
                {when(r.at)}
              </button>
            ))}
          </div>
          <div className="versions-page">{broken ? <p className="settings-hint">This version cannot be read.</p> : page && <PagePicture page={page} width={240} />}</div>
        </div>
      )}
      {!!rows?.length && <p className="settings-hint">Versions are kept on this device only. Restoring one can be undone.</p>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        {!!rows?.length && (
          <button
            className="primary"
            disabled={!page}
            onClick={() => {
              onRestore(page!);
              onClose();
            }}
          >
            Restore this version
          </button>
        )}
      </div>
    </Modal>
  );
}
