import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ID } from '../model/types';
import type { LibraryState } from './useLibrary';
import { isWithin } from '../db/library';
import { Icon } from './Icon';

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function PromptDialog(props: {
  title: string;
  initial?: string;
  confirmLabel: string;
  onConfirm: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(props.initial ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = () => {
    if (!value.trim()) return;
    props.onConfirm(value);
    props.onClose();
  };
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <input
        ref={input}
        className="text-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
        <button className="primary" onClick={submit} disabled={!value.trim()}>
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function ColorRow({ colors, value, onChange }: { colors: string[]; value: string; onChange: (c: string) => void }) {
  return (
    <div className="color-row">
      {colors.map((c) => (
        <button
          key={c}
          className={`color-dot ${c === value ? 'selected' : ''}`}
          style={{ background: c }}
          aria-label={`Color ${c}`}
          onClick={() => onChange(c)}
        />
      ))}
    </div>
  );
}

/** Folder tree picker for "Move to…". Folders being moved (and their insides) are disabled. */
export function MoveDialog(props: {
  library: LibraryState;
  movingIds: ID[];
  onMove: (folderId: ID | null) => void;
  onClose: () => void;
}) {
  const { library, movingIds } = props;
  // Where the items are now (undefined: in different folders).
  const parents = new Set(movingIds.map((id) => library.byId.get(id)?.parentId ?? null));
  const current = parents.size === 1 ? [...parents][0]! : undefined;
  const [target, setTarget] = useState<ID | null | undefined>(current);
  const blocked = (id: ID) => movingIds.some((m) => isWithin(library.byId, id, m));

  const row = (id: ID | null, name: string, icon: ReactNode) => (
    <button className={`tree-row ${target === id ? 'selected' : ''}`} aria-pressed={target === id} disabled={id !== null && blocked(id)} onClick={() => setTarget(id)}>
      {icon}
      <span className="nav-label">{name}</span>
      {current === id && <span className="tree-here">Here now</span>}
      {target === id && target !== current && <Icon name="check" size={18} />}
    </button>
  );

  /** The folders inside a folder, joined to it by lines. */
  const renderLevel = (parentId: ID | null): ReactNode => {
    const folders = library.folders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return (
      folders.length > 0 && (
        <ul className="tree-level">
          {folders.map((f) => (
            <li key={f.id}>
              {row(f.id, f.name, <FolderGlyph color={f.color} size={22} />)}
              {renderLevel(f.id)}
            </li>
          ))}
        </ul>
      )
    );
  };

  return (
    <Modal title={`Move ${movingIds.length} item${movingIds.length === 1 ? '' : 's'}`} onClose={props.onClose}>
      <div className="tree-picker">
        {row(null, 'All notes', <Icon name="notebook" size={22} />)}
        {renderLevel(null)}
      </div>
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
        <button
          className="primary"
          disabled={target === undefined || target === current}
          onClick={() => {
            if (target === undefined) return;
            props.onMove(target);
            props.onClose();
          }}
        >
          Move here
        </button>
      </div>
    </Modal>
  );
}

/** A notebook as a small icon in its colour, for lists (a page drawn this small is only noise). */
export function NotebookGlyph({ color, size = 32 }: { color: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="notebook-glyph">
      <rect x="4.5" y="2.5" width="15" height="19" rx="2.6" fill={color} />
      <path d="M7.1 2.5h1.2v19H7.1a2.6 2.6 0 0 1-2.6-2.6V5.1a2.6 2.6 0 0 1 2.6-2.6z" fill="#000" opacity="0.24" />
      <path d="M11.2 7.2h5.3M11.2 10.2h3.4" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" opacity="0.92" />
    </svg>
  );
}

export function FolderGlyph({ color, size = 18 }: { color: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="folder-glyph">
      <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2.5h7A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" fill={color} />
    </svg>
  );
}
