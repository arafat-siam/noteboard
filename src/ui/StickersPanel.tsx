import { useState } from 'react';
import { putEntry, removeEntry, useCollection, type SavedInk } from '../db/collections';
import { askConfirm, askText } from './ask';
import { Icon } from './Icon';
import { SavedPicture } from './SavedPicture';
import { act } from './useLibrary';

/** The user's stickers. A tap puts one in the middle of the page on the screen, selected. */
export function StickersPanel({ onPlace, onClose }: { onPlace: (sticker: SavedInk) => void; onClose: () => void }) {
  const stickers = [...useCollection('stickers')].reverse();
  const [editing, setEditing] = useState(false);
  return (
    <aside className="find-panel stickers-panel" aria-label="Stickers">
      <div className="find-head">
        <span className="panel-title">
          <Icon name="sticker" size={18} /> Stickers
        </span>
        {stickers.length > 0 && (
          <button className="section-button" onClick={() => setEditing(!editing)}>
            {editing ? 'Done' : 'Edit'}
          </button>
        )}
        <button className="header-icon" aria-label="Close stickers" onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </div>
      <div className="find-results">
        {stickers.length === 0 && <p className="find-empty">There are no stickers yet. Select ink or pictures on a page and choose Arrange, “Save as sticker”.</p>}
        <div className="sticker-grid">
          {stickers.map((s) => (
            <div key={s.id} className="sticker">
              <button
                className="sticker-main"
                aria-label={editing ? `Rename ${s.name}` : `Place ${s.name}`}
                title={s.name}
                onClick={() => {
                  if (!editing) return onPlace(s);
                  void askText('Name of the sticker', s.name, 'Rename').then((name) => {
                    if (name) void act(() => putEntry('stickers', { ...s, name: name.slice(0, 60) }));
                  });
                }}
              >
                <SavedPicture entry={s} width={78} height={64} />
                {editing && <span className="sticker-name">{s.name}</span>}
              </button>
              {editing && (
                <button
                  className="sticker-remove"
                  aria-label={`Delete ${s.name}`}
                  onClick={() =>
                    void askConfirm(`Delete the sticker “${s.name}”?`, { text: 'Where it was placed on pages, it stays.', action: 'Delete', danger: true }).then((yes) => {
                      if (yes) void act(() => removeEntry('stickers', s.id));
                    })
                  }
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
