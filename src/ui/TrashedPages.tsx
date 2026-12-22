import { askConfirm } from './ask';
import { db } from '../db/db';
import { purgePages, restorePages, type TrashEntry } from '../db/pageTrash';
import { isNotebookUnlocked } from '../security/notebookLock';
import { useState } from 'react';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { MenuItem } from './Menu';
import { PageThumbnail } from './PageManager';
import { act } from './useLibrary';

/** Deleted pages in the Trash: tap one to put it back or delete it for good. */
export function TrashedPages({ entries, label, isNight }: { entries: TrashEntry[]; label: (time: number) => string; isNight: (notebook: TrashEntry['notebook']) => boolean }) {
  const [open, setOpen] = useState<TrashEntry | null>(null);
  if (!entries.length) return null;
  const place = (t: TrashEntry) => `“${t.notebook.name}”`;
  return (
    <section className="library-section">
      <div className="section-head">
        <h2 className="section-title">Pages</h2>
      </div>
      <div className="trashed-pages">
        {entries.map((t) => (
          <button key={t.id} className="trashed-page" onClick={() => setOpen(t)} aria-label={`Page ${t.index + 1} of ${t.notebook.name}`}>
            <span className="trashed-page-art">{t.notebook.lock && !isNotebookUnlocked(t.notebook) ? <Icon name="lock" size={26} /> : <PageThumbnail pageId={t.id} width={120} fillHeight={160} night={isNight(t.notebook)} />}</span>
            <span className="trashed-page-name">{t.notebook.name}</span>
            <small>
              Page {t.index + 1}, deleted {label(t.at)}
            </small>
          </button>
        ))}
      </div>
      {open && (
        <Modal title={`Page ${open.index + 1} of ${place(open)}`} onClose={() => setOpen(null)}>
          <div className="item-menu">
            <MenuItem
              icon="undo"
              label="Restore to its notebook"
              onClick={() => {
                setOpen(null);
                void act(async () => {
                  if (!(await restorePages(db, open.notebook.id, [open.id])).length) throw new Error('This page has not been downloaded from Google Drive yet. Please sync first.');
                });
              }}
            />
            <MenuItem
              icon="trash"
              label="Delete permanently"
              danger
              onClick={() => {
                setOpen(null);
                void askConfirm('Delete this page permanently?', { text: 'This cannot be undone.', action: 'Delete', danger: true }).then((yes) => {
                  if (yes) void act(() => purgePages(db, [{ notebookId: open.notebook.id, id: open.id }]));
                });
              }}
            />
          </div>
        </Modal>
      )}
    </section>
  );
}
