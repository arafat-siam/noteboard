import { useState } from 'react';
import { matchesRule, putEntry, type SmartFolder, type SmartRule } from '../db/collections';
import { newId, type LibraryItem } from '../model/types';
import { Modal } from './Dialogs';
import { act } from './useLibrary';

const DAYS: [number | undefined, string][] = [
  [undefined, 'Any time'],
  [1, 'Today and yesterday'],
  [7, 'In the last 7 days'],
  [30, 'In the last 30 days'],
  [90, 'In the last 90 days'],
];

/** Makes or changes a smart folder: its name and what a notebook must be to appear in it. */
export function SmartFolderDialog({ folder, tags, items, onDone, onDelete, onClose }: { folder?: SmartFolder; tags: string[]; items: LibraryItem[]; onDone: (id: string) => void; onDelete?: () => void; onClose: () => void }) {
  const [name, setName] = useState(folder?.name ?? '');
  const [rule, setRule] = useState<SmartRule>(folder?.rule ?? {});
  const set = (patch: SmartRule) => setRule((r) => ({ ...r, ...patch }));
  const chosen = rule.tags ?? [];
  const clean: SmartRule = {
    ...(rule.name?.trim() && { name: rule.name.trim() }),
    ...(chosen.length && { tags: chosen }),
    ...(rule.favorite && { favorite: true }),
    ...(rule.days && { days: rule.days }),
  };
  const empty = !Object.keys(clean).length;
  const found = items.filter((i) => matchesRule(i, clean)).length;
  // A tag that no notebook has any more can still be taken out here.
  const all = [...new Set([...tags, ...chosen])];
  const save = () => {
    const id = folder?.id ?? newId();
    void act(() => putEntry('smart', { id, name: name.trim(), rule: clean, ...(folder?.sort && { sort: folder.sort }) })).then(() => onDone(id));
    onClose();
  };
  return (
    <Modal title={folder ? 'Edit smart folder' : 'New smart folder'} onClose={onClose}>
      <p className="settings-hint">It shows every notebook that fits all of the conditions below, wherever the notebook is. Nothing is moved.</p>
      <input className="text-input" aria-label="Name" placeholder="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      {all.length > 0 && (
        <>
          <div className="field-label">Has one of these tags</div>
          <div className="smart-tags">
            {all.map((t) => (
              <button key={t} aria-pressed={chosen.includes(t)} onClick={() => set({ tags: chosen.includes(t) ? chosen.filter((x) => x !== t) : [...chosen, t] })}>
                {t}
              </button>
            ))}
          </div>
        </>
      )}
      <label className="smart-row">
        <span>Name contains</span>
        <input className="text-input" value={rule.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="smart-row">
        <span>Edited</span>
        <select className="select" value={rule.days ?? ''} onChange={(e) => set({ days: Number(e.target.value) || undefined })}>
          {DAYS.map(([days, label]) => (
            <option key={label} value={days ?? ''}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button className="toggle-row" role="switch" aria-checked={!!rule.favorite} onClick={() => set({ favorite: !rule.favorite })}>
        <span>Favourites only</span>
        <span className={`switch ${rule.favorite ? 'on' : ''}`} />
      </button>
      <p className="settings-hint" role="status">
        {empty ? 'Choose at least one condition.' : found === 1 ? '1 notebook fits now.' : `${found} notebooks fit now.`}
      </p>
      <div className="modal-actions">
        {onDelete && (
          <button className="danger-text" onClick={onDelete}>
            Delete
          </button>
        )}
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={empty || !name.trim()} onClick={save}>
          {folder ? 'Save' : 'Create'}
        </button>
      </div>
    </Modal>
  );
}
