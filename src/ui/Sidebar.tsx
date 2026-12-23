import { useState, type ReactNode } from 'react';
import type { Route } from '../App';
import type { ID } from '../model/types';
import { matchesRule, useCollection } from '../db/collections';
import { useLibrary } from './useLibrary';
import { closeHidden } from '../hidden';
import { Brand, ChangeHiddenPasscodeDialog } from './HiddenNotes';
import { AccountButton } from './AccountButton';
import { FolderGlyph } from './Dialogs';
import { Icon, type IconName } from './Icon';
import { SettingsDialog } from './SettingsDialog';

export function Sidebar({ route, onNavigate, onClose, hidden }: { route: Route; onNavigate: (r: Route) => void; onClose: () => void; /** Showing the hidden notes. */ hidden: boolean }) {
  const library = useLibrary();
  const smart = [...useCollection('smart')].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const [expanded, setExpanded] = useState<Set<ID>>(new Set());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [changing, setChanging] = useState(false);

  const isActive = (r: Route) => JSON.stringify(r) === JSON.stringify(route);

  const navItem = (icon: IconName, label: string, r: Route, count?: number) => (
    <button className={`nav-item ${isActive(r) ? 'active' : ''}`} onClick={() => onNavigate(r)}>
      <Icon name={icon} size={20} />
      <span className="nav-label">{label}</span>
      {!!count && <span className="count">{count}</span>}
    </button>
  );

  const counts = {
    favorites: library?.visible.filter((i) => i.favorite).length ?? 0,
    notebooks: library?.visible.filter((i) => i.kind === 'notebook').length ?? 0,
  };

  const tree = (parentId: ID | null, depth: number): ReactNode =>
    library?.folders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((f) => {
        const hasChildren = library.folders.some((c) => c.parentId === f.id);
        const open = expanded.has(f.id);
        const count = library.visible.filter((i) => i.parentId === f.id).length;
        return (
          <div key={f.id}>
            <div
              className={`tree-item ${isActive({ view: 'library', folderId: f.id }) ? 'active' : ''}`}
              style={{ paddingLeft: depth * 16 }}
              data-drop-folder={f.id}
            >
              <button className="tree-label" onClick={() => onNavigate({ view: 'library', folderId: f.id })}>
                <FolderGlyph color={f.color} size={20} />
                <span className="nav-label">{f.name}</span>
                {count > 0 && <span className="count">{count}</span>}
              </button>
              {hasChildren && (
                <button
                  className="disclosure"
                  aria-label={open ? `Collapse ${f.name}` : `Expand ${f.name}`}
                  onClick={() =>
                    setExpanded((s) => {
                      const next = new Set(s);
                      if (next.has(f.id)) next.delete(f.id);
                      else next.add(f.id);
                      return next;
                    })
                  }
                >
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
                </button>
              )}
            </div>
            {open && tree(f.id, depth + 1)}
          </div>
        );
      });

  const hasFolders = !!library?.folders.length;

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <Brand hidden={hidden} />
        <button className="icon-button" aria-label="Hide the sidebar" onClick={onClose}>
          <Icon name="sidebar" size={22} />
        </button>
      </div>
      <nav className="nav-group" aria-label="Library">
        <div className="drop-zone" data-drop-folder="">
          {navItem('notebook', 'All notes', { view: 'library', folderId: null }, counts.notebooks)}
        </div>
        {navItem('clock', 'Recent', { view: 'recents' })}
        {navItem('star', 'Favourites', { view: 'favorites' }, counts.favorites)}
        {navItem('trash', 'Trash', { view: 'trash' }, library && library.trashed.length + library.trashedPages.length)}
      </nav>

      {hasFolders && (
        <>
          <div className="sidebar-section">Folders</div>
          <div className="tree">{tree(null, 0)}</div>
        </>
      )}

      {/* Not over the hidden notes: these folders are for the normal ones, and are synced as they are. */}
      {!hidden && smart.length > 0 && (
        <>
          <div className="sidebar-section">Smart folders</div>
          <nav className="nav-group" aria-label="Smart folders">
            {smart.map((s) => (
              <button key={s.id} className={`nav-item ${isActive({ view: 'smart', id: s.id }) ? 'active' : ''}`} onClick={() => onNavigate({ view: 'smart', id: s.id })}>
                <Icon name="sliders" size={18} />
                <span className="nav-label">{s.name}</span>
                <span className="count">{library?.visible.filter((i) => matchesRule(i, s.rule)).length || ''}</span>
              </button>
            ))}
          </nav>
        </>
      )}

      {!!library?.tags.length && (
        <>
          <div className="sidebar-section">Tags</div>
          <nav className="nav-group" aria-label="Tags">
            {library.tags.map((tag) => (
              <button key={tag} className={`nav-item ${isActive({ view: 'tag', tag }) ? 'active' : ''}`} onClick={() => onNavigate({ view: 'tag', tag })}>
                <Icon name="tag" size={18} />
                <span className="nav-label">{tag}</span>
              </button>
            ))}
          </nav>
        </>
      )}

      <div className="sidebar-footer">
        {hidden ? (
          <nav className="nav-group" aria-label="Hidden notes">
            <button className="nav-item" onClick={() => setChanging(true)}>
              <Icon name="lock" size={20} />
              <span className="nav-label">Change passcode</span>
            </button>
            <button className="nav-item" onClick={() => void closeHidden()}>
              <Icon name="eyeOff" size={20} />
              <span className="nav-label">Close hidden notes</span>
            </button>
          </nav>
        ) : (
          <AccountButton onOpenSettings={() => setSettingsOpen(true)} />
        )}
      </div>
      {changing && <ChangeHiddenPasscodeDialog onClose={() => setChanging(false)} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </aside>
  );
}
