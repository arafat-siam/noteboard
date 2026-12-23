import { useRef, useState } from 'react';
import { putEntry, removeEntry, useCollection, type SavedInk } from '../db/collections';
import { mainDb } from '../db/db';
import { pictureAsPaper, savePaper } from '../db/savedInk';
import { hiddenIsOpen } from '../hidden';
import { storeImage } from '../ink/images';
import { blankPage } from '../db/library';
import { readPdf } from '../pdf/pdf';
import { askConfirm, askPdfPassword, askText, tell } from './ask';
import { Icon } from './Icon';
import { SavedPicture } from './SavedPicture';
import { act } from './useLibrary';

/** Pages of one PDF that become papers; more would fill the list. */
const MAX_PDF_PAGES = 10;

/** One picture, or the first pages of a PDF, become papers. */
async function addFile(file: File): Promise<void> {
  const name = file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 60) || 'My paper';
  if (file.type.startsWith('image/')) {
    const { fileId, width, height } = await storeImage(file, file.name, mainDb);
    await pictureAsPaper(fileId, { width, height }, name);
    return;
  }
  const pages = await readPdf(mainDb, file, askPdfPassword);
  if (!pages) return;
  for (const [i, spec] of pages.slice(0, MAX_PDF_PAGES).entries()) {
    await savePaper({ ...blankPage('', 'blank', Date.now(), spec), background: spec.background }, pages.length > 1 ? `${name}, page ${i + 1}` : name);
  }
  if (pages.length > MAX_PDF_PAGES) tell(`The first ${MAX_PDF_PAGES} pages were added. For another page, open the PDF as a notebook and choose “Save as my paper” in its page options.`);
}

/** The user's own papers, in the window with the templates. */
export function MyPapers({ busy, onChoose }: { busy: boolean; onChoose: (paper: SavedInk) => void }) {
  const papers = useCollection('papers');
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  // What is saved here is synced as it is, so nothing is added while the hidden notes are open.
  const canAdd = !hiddenIsOpen();
  if (!papers.length && !canAdd) return null;
  return (
    <section>
      <div className="papers-head">
        <h3>My papers</h3>
        {papers.length > 0 && canAdd && (
          <button className="section-button" onClick={() => setEditing(!editing)}>
            {editing ? 'Done' : 'Edit'}
          </button>
        )}
      </div>
      <div className="form-grid">
        {papers.map((p) => (
          <div key={p.id} className="my-paper">
            <button
              disabled={busy}
              aria-label={editing ? `Rename ${p.name}` : p.name}
              onClick={() => {
                if (!editing) return onChoose(p);
                void askText('Name of the paper', p.name, 'Rename').then((name) => {
                  if (name) void act(() => putEntry('papers', { ...p, name: name.slice(0, 60) }));
                });
              }}
            >
              <span className="form-picture mine">
                <SavedPicture entry={p} width={148} height={209} paper />
              </span>
              <b>{p.name}</b>
            </button>
            {editing && (
              <button
                className="sticker-remove"
                aria-label={`Delete ${p.name}`}
                onClick={() =>
                  void askConfirm(`Delete the paper “${p.name}”?`, { text: 'Pages that were made with it stay as they are.', action: 'Delete', danger: true }).then((yes) => {
                    if (yes) void act(() => removeEntry('papers', p.id));
                  })
                }
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        ))}
        {canAdd && (
          <button disabled={adding || busy} onClick={() => input.current?.click()}>
            <span className="form-picture add">
              <Icon name={adding ? 'sync' : 'plus'} size={28} className={adding ? 'spin' : undefined} />
            </span>
            <b>{adding ? 'Adding…' : 'Add a picture or PDF'}</b>
            <small>Any page can be saved too, in its page options.</small>
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*,application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setAdding(true);
          void act(() => addFile(file)).finally(() => setAdding(false));
        }}
      />
    </section>
  );
}
