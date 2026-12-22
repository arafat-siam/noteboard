import { useState } from 'react';
import { db, type NoteboardDB } from '../db/db';
import { isVisible } from '../db/library';
import { notebookPages } from '../db/pages';
import { exportBackup, exportNotebookPdf, safeFilename, shareOrDownloadAll } from '../export/exporters';
import type { Notebook } from '../model/types';
import { LAST_BACKUP } from './BackupNotice';
import { Icon } from './Icon';

type Files = { blob: Blob; name: string }[];

async function backup(database: NoteboardDB): Promise<Files> {
  return [{ blob: await exportBackup(database), name: `Noteboard backup ${new Date().toISOString().slice(0, 10)}.json` }];
}

/** One PDF per notebook. Notebooks with a passcode of their own are left out. */
async function pdfs(database: NoteboardDB, progress: (text: string) => void): Promise<{ files: Files; locked: number }> {
  const items = new Map((await database.items.toArray()).map((i) => [i.id, i]));
  const all = [...items.values()].filter((i): i is Notebook => i.kind === 'notebook' && isVisible(items, i.id));
  const notebooks = all.filter((n) => !n.lock);
  const files: Files = [];
  const used = new Set<string>();
  for (const [i, notebook] of notebooks.entries()) {
    progress(`Preparing ${i + 1} of ${notebooks.length}`);
    const base = safeFilename(notebook.name);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase());
    files.push({ blob: await exportNotebookPdf(notebook, await notebookPages(database, notebook.id), database), name: `${name}.pdf` });
  }
  return { files, locked: all.length - notebooks.length };
}

/**
 * Saves all notes outside Noteboard. In two taps: iPadOS opens the share sheet only right after
 * a tap, and preparing many notes takes longer than that.
 */
export function SaveCopy({ kind, label, className = 'secondary', onSaved }: { kind: 'pdf' | 'backup'; label?: string; className?: string; onSaved?: () => void }) {
  const [busy, setBusy] = useState('');
  const [files, setFiles] = useState<Files | null>(null);
  const [message, setMessage] = useState('');

  const prepare = async () => {
    setMessage('');
    setBusy('Preparing');
    try {
      if (kind === 'backup') setFiles(await backup(db));
      else {
        const { files, locked } = await pdfs(db, setBusy);
        if (files.length) setFiles(files);
        const left = locked ? `${locked} notebook${locked === 1 ? '' : 's'} with a passcode ${locked === 1 ? 'is' : 'are'} not included. Use the backup for ${locked === 1 ? 'it' : 'them'}.` : '';
        setMessage(files.length ? left : left || 'There are no notebooks to save.');
      }
    } catch (error) {
      setMessage(`The copy could not be made. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setBusy('');
    }
  };

  const idle = label ?? (kind === 'pdf' ? 'As PDF files' : 'As a Noteboard backup');
  const ready = kind === 'backup' ? 'Save the backup' : files && files.length > 1 ? `Save ${files.length} PDF files` : 'Save the PDF file';
  // Prepared afresh next time, so that an old copy is never saved by mistake.
  const save = async (prepared: Files) => {
    const saved = await shareOrDownloadAll(prepared);
    setFiles(null);
    if (!saved) return;
    if (kind === 'backup') await db.setMeta(LAST_BACKUP, Date.now());
    onSaved?.();
  };
  return (
    <>
      <button className={files ? 'primary' : className} disabled={!!busy} onClick={() => (files ? void save(files) : void prepare())}>
        <Icon name="download" size={18} /> {busy ? `${busy}…` : files ? ready : idle}
      </button>
      {message && (
        <p className="settings-hint" role="alert">
          {message}
        </p>
      )}
    </>
  );
}
