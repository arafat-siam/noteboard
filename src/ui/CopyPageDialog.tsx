import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { db } from '../db/db';
import { ancestors, isVisible } from '../db/library';
import type { ID, LibraryItem, Notebook } from '../model/types';
import { Modal } from './Dialogs';

interface Choice {
  notebook: Notebook;
  path: string;
}

/** The notebooks whose name or folder has these words: `first` first, then the ones opened last. */
function useNotebookChoices(query: string, first: ID): Choice[] {
  const items = useLiveQuery(() => db.items.toArray(), []);
  return useMemo(() => {
    if (!items) return [];
    const byId = new Map<ID, LibraryItem>(items.map((i) => [i.id, i]));
    return items
      .filter((i): i is Notebook => i.kind === 'notebook' && !i.deleted && isVisible(byId, i.id))
      .map((notebook) => ({ notebook, path: ancestors(byId, notebook.parentId).map((f) => f.name).join(' › ') }))
      .filter(({ notebook, path }) => `${notebook.name} ${path}`.toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a, b) => Number(b.notebook.id === first) - Number(a.notebook.id === first) || (b.notebook.lastOpenedAt ?? 0) - (a.notebook.lastOpenedAt ?? 0));
  }, [items, query, first]);
}

function NotebookChoices(props: { choices: Choice[]; current: ID; selected?: ID; onChoose: (id: ID) => void }) {
  return (
    <div className="tree-picker">
      {props.choices.map(({ notebook, path }) => (
        <button key={notebook.id} className={`tree-row ${props.selected === notebook.id ? 'selected' : ''}`} onClick={() => props.onChoose(notebook.id)}>
          <span className="cover-dot" style={{ background: notebook.coverColor }} />
          <span>
            {notebook.name}
            {notebook.id === props.current && <span className="muted"> · this notebook</span>}
            {path && <span className="muted tree-path"> · {path}</span>}
          </span>
        </button>
      ))}
      {!props.choices.length && <p className="muted">No notebooks found.</p>}
    </div>
  );
}

/** Picks the notebook for one side of the screen: one tap opens it. */
export function SideBySideDialog(props: { title: string; currentNotebookId: ID; onChoose: (id: ID) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  // The notebook already open is the least likely choice: at the end.
  const choices = useNotebookChoices(query, '');
  const sorted = [...choices.filter((c) => c.notebook.id !== props.currentNotebookId), ...choices.filter((c) => c.notebook.id === props.currentNotebookId)];
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <input className="search-input" type="search" placeholder="Search notebooks" aria-label="Search notebooks" value={query} onChange={(e) => setQuery(e.target.value)} />
      <NotebookChoices
        choices={sorted}
        current={props.currentNotebookId}
        onChoose={(id) => {
          props.onClose();
          props.onChoose(id);
        }}
      />
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

/** Picks the notebook a page is copied to (any notebook, including this one). */
export function CopyPageDialog(props: {
  currentNotebookId: ID;
  onCopy: (targetNotebookId: ID) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<ID>(props.currentNotebookId);
  const notebooks = useNotebookChoices(query, props.currentNotebookId);

  return (
    <Modal title="Copy page to…" onClose={props.onClose}>
      <input
        className="search-input"
        type="search"
        placeholder="Search notebooks"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <NotebookChoices choices={notebooks} current={props.currentNotebookId} selected={target} onChoose={setTarget} />
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
        <button
          className="primary"
          onClick={() => {
            props.onCopy(target);
            props.onClose();
          }}
        >
          Copy Here
        </button>
      </div>
    </Modal>
  );
}
