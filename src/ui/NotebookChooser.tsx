import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ancestors } from '../db/library';
import type { Folder, ID, LibraryItem, Notebook } from '../model/types';
import { FolderGlyph } from './Dialogs';
import { Icon } from './Icon';
import { editedLabel, NotebookListIcon, pagesLabel } from './LibraryView';
import { useLibrary } from './useLibrary';

const RECENT = 3;

const byName = (a: LibraryItem, b: LibraryItem) => a.name.localeCompare(b.name, undefined, { numeric: true });

/**
 * Picks the notebook for one side of the screen: the folders as in the library's list, the ones
 * used last on top, or a search through everything. One tap opens it.
 */
export function NotebookChooser(props: { title: string; currentNotebookId: ID; onChoose: (id: ID) => void; onClose: () => void }) {
  const { onClose } = props;
  const library = useLibrary();
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState<ID | null>(null);
  /** Which way the list slides in. */
  const [moved, setMoved] = useState<'in' | 'out' | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const searched = query.trim().toLowerCase();
  // A folder that was deleted meanwhile leads back to the top.
  const folder = folderId ? library?.visible.find((i): i is Folder => i.id === folderId && i.kind === 'folder') : undefined;
  const parent = folder?.parentId ? library?.byId.get(folder.parentId) : undefined;

  const shown = useMemo(() => {
    const visible = library?.visible ?? [];
    const inside = searched ? visible.filter((i) => i.name.toLowerCase().includes(searched)) : visible.filter((i) => (i.parentId ?? null) === (folder?.id ?? null));
    const notebooks = visible.filter((i): i is Notebook => i.kind === 'notebook');
    return {
      folders: inside.filter((i): i is Folder => i.kind === 'folder').sort(byName),
      notebooks: inside.filter((i): i is Notebook => i.kind === 'notebook').sort((a, b) => b.updatedAt - a.updatedAt),
      recent: notebooks
        .filter((n) => n.lastOpenedAt && n.id !== props.currentNotebookId)
        .sort((a, b) => b.lastOpenedAt! - a.lastOpenedAt!)
        .slice(0, RECENT),
    };
  }, [library, searched, folder?.id, props.currentNotebookId]);

  useLayoutEffect(() => void listRef.current?.scrollTo(0, 0), [folder?.id, searched]);

  const pathOf = (n: Notebook) =>
    ancestors(library!.byId, n.parentId)
      .map((f) => f.name)
      .join(' › ') || 'All notes';
  const go = (to: ID | null, way: 'in' | 'out') => {
    setQuery('');
    setFolderId(to);
    setMoved(way);
  };
  const folderRow = (f: Folder) => {
    const n = library!.visible.filter((i) => i.parentId === f.id).length;
    return (
      <Row key={f.id} icon={<FolderGlyph color={f.color} size={34} />} name={f.name} sub={n ? `${n} item${n === 1 ? '' : 's'}` : 'Empty'} onClick={() => go(f.id, 'in')}>
        <Icon name="chevronRight" size={18} />
      </Row>
    );
  };
  const notebookRow = (n: Notebook, withPath: boolean) => (
    <Row
      key={n.id}
      icon={<NotebookListIcon notebook={n} />}
      name={n.name}
      locked={!!n.lock}
      sub={withPath ? pathOf(n) : `${pagesLabel(n)}, ${editedLabel(n.updatedAt)}`}
      onClick={() => {
        onClose();
        props.onChoose(n.id);
      }}
    >
      {n.id === props.currentNotebookId && <span className="chooser-tag">Open now</span>}
    </Row>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal chooser" role="dialog" aria-modal="true" aria-label={props.title} onClick={(e) => e.stopPropagation()}>
        <div className="chooser-head">
          <h2>{props.title}</h2>
          <button className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </div>
        <label className="chooser-search">
          <Icon name="search" size={18} />
          <input type="search" placeholder="Search all notebooks" aria-label="Search all notebooks" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {folder && !searched && (
          <div className="chooser-place">
            <button onClick={() => go(parent?.id ?? null, 'out')} aria-label={`Back to ${parent?.name ?? 'All notes'}`}>
              <Icon name="chevronLeft" size={20} />
              <span>{parent?.name ?? 'All notes'}</span>
            </button>
            <span aria-hidden="true">/</span>
            <b>{folder.name}</b>
          </div>
        )}
        <div className="chooser-list" ref={listRef}>
          {library && (
            <div key={searched ? 'search' : (folder?.id ?? 'top')} className={searched || !moved ? undefined : `slide-${moved}`}>
              {!folder && !searched && shown.recent.length > 0 && (
                <>
                  <h3>Recent</h3>
                  {shown.recent.map((n) => notebookRow(n, true))}
                  <h3>All notes</h3>
                </>
              )}
              {shown.folders.map(folderRow)}
              {shown.notebooks.map((n) => notebookRow(n, !!searched))}
              {!shown.folders.length && !shown.notebooks.length && <p className="chooser-empty">{searched ? 'No notebooks or folders found.' : 'This folder is empty.'}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Row(props: { icon: ReactNode; name: string; sub: string; locked?: boolean; onClick: () => void; children?: ReactNode }) {
  return (
    <button className="chooser-row" onClick={props.onClick}>
      {props.icon}
      <span className="chooser-text">
        <span className="chooser-name">
          {props.locked && <Icon name="lock" size={14} />}
          {props.name}
        </span>
        <span className="chooser-sub">{props.sub}</span>
      </span>
      {props.children}
    </button>
  );
}
