import { askConfirm, askPdfPassword } from './ask';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Route } from '../App';
import { db } from '../db/db';
import {
  ancestors,
  arrangeItem,
  createFolder,
  createNotebook,
  purgeItems,
  renameItem,
  restoreItem,
  setColor,
  setFavorite,
  setNotebookSettings,
  setOrder,
  setTags,
  sortItems,
  type SortKey,
} from '../db/library';
import { notebookPages } from '../db/pages';
import { exportNotebookPdf, safeFilename, shareOrDownload } from '../export/exporters';
import { COVER_COLORS, FOLDER_COLORS, type ID, type LibraryItem, type Notebook } from '../model/types';
import { ColorRow, FolderGlyph, Modal, MoveDialog, NotebookGlyph, PlannerGlyph, PromptDialog } from './Dialogs';
import { NewNotebookDialog } from './NewNotebookDialog';
import { act, pathOf, useLibrary, type LibraryState } from './useLibrary';
import { importPdf } from '../pdf/pdf';
import { setLocalOnly } from '../sync/localOnly';
import { useSyncStatus } from '../sync/instance';
import { useLiveQuery } from 'dexie-react-hooks';
import { nearSide, startDrag, swallowClick, type DragPlan } from './dnd';
import { Icon, type IconName } from './Icon';
import { MenuButton, MenuItem, MenuLabel, MenuSeparator } from './Menu';
import { searchText, type TextMatch } from '../search/textIndex';
import { createFormNotebook, createLinkedNotebook } from '../ink/formNotebooks';
import { createMonthPlanner, plannerMonth } from '../ink/planner';
import { TemplateDialog } from './TemplateDialog';
import { VideoClassDialog } from './VideoClassDialog';
import { createClass } from '../db/videoClass';
import { onIndexChange } from '../search/indexer';
import { NotebookLockDialog, UnlockNotebook } from './NotebookLockDialogs';
import { ShareDialog, ShareMenuItem } from './ShareDialog';
import { HideDialog } from './HiddenNotes';
import { hiddenIsOpen, unhideItems } from '../hidden';
import { PageThumbnail } from './PageManager';
import { readPair } from './sideBySide';
import { purgePages } from '../db/pageTrash';
import { BackupNotice } from './BackupNotice';
import { moveWithUndo, trashWithUndo } from './undo';
import { filterButtons, fits, type Filter } from './libraryFilters';
import { firstPageOf } from '../db/savedInk';
import { TrashedPages } from './TrashedPages';
import { useAppIsDark } from './theme';
import { isNotebookUnlocked } from '../security/notebookLock';

interface Props {
  route: Route;
  onNavigate: (r: Route) => void;
  onOpenNotebook: (id: ID, pageId?: ID) => void;
  /** Two notebooks side by side, left (or top) first. Missing where that is not possible. */
  onOpenPair?: (first: ID, second: ID) => void;
  onToggleSidebar: () => void;
  sidebarOpen: boolean;
}

type Dialog =
  | { kind: 'new-folder' }
  | { kind: 'new-notebook' }
  | { kind: 'rename'; item: LibraryItem }
  | { kind: 'tags'; item: LibraryItem }
  | { kind: 'color'; item: LibraryItem }
  | { kind: 'move'; ids: ID[] }
  | { kind: 'hide'; items: LibraryItem[] }
  | { kind: 'lock'; item: Notebook }
  | { kind: 'share'; item: LibraryItem }

  | { kind: 'unlock-export'; item: Notebook }
  | null;

function usePersisted<T extends string>(key: string, fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T | null) ?? fallback;
    } catch {
      return fallback;
    }
  });
  return [
    value,
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* private mode */
      }
    },
  ];
}

/** Still on when a notebook is closed again. In memory only: tags of hidden notes must not be stored. */
let lastFilter: Filter | null = null;

export function LibraryView({ route, onNavigate, onOpenNotebook, onOpenPair, onToggleSidebar, sidebarOpen }: Props) {
  const library = useLibrary();
  const [query, setQuery] = useState('');
  // Words found inside notes (handwriting, text boxes, PDF text).
  const [textMatches, setTextMatches] = useState<TextMatch[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setTextMatches([]);
      return;
    }
    let cancelled = false;
    const run = () => void searchText(q).then((m) => !cancelled && setTextMatches(m));
    const timer = window.setTimeout(run, 180);
    const stop = onIndexChange(run);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stop();
    };
  }, [query]);
  const [chosenSort, setChosenSort] = usePersisted<SortKey>('noteboard.sort', 'updated');
  // The filter buttons of "All notes".
  const [chosenFilter, setChosenFilter] = useState(lastFilter);
  const chooseFilter = (next: Filter | null) => {
    lastFilter = next;
    setChosenFilter(next);
    setSelected(new Set());
  };
  const canFilter = route.view === 'library' && !route.folderId && !query.trim();
  const withPdf = useLiveQuery(
    async () => new Set((await db.pages.filter((p) => p.background?.kind === 'pdf' && !p.background.paper).toArray()).map((p) => p.notebookId)),
    [],
  );
  const filters = useMemo(() => (library && withPdf && canFilter ? filterButtons(library.visible, library.tags, withPdf, chosenFilter) : []), [library, withPdf, canFilter, chosenFilter]);
  // One that shows nothing any more is off.
  const filter = filters.some((f) => f.filter === chosenFilter) ? chosenFilter : null;
  // "My order" is the order within a folder.
  const canArrange = route.view === 'library' && !query.trim() && !filter;
  const sort: SortKey = chosenSort === 'manual' && !canArrange ? 'updated' : chosenSort;
  const setSort = setChosenSort;
  const [layout, setLayout] = usePersisted<'grid' | 'list'>('noteboard.layout', 'grid');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<ID>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [classOpen, setClassOpen] = useState(false);
  // Notebooks with pages not yet uploaded (shown only while Drive sync is connected).
  const syncState = useSyncStatus().state;
  const syncing = syncState !== 'signed-out' && syncState !== 'not-configured';
  const pendingNotebooks = useLiveQuery(
    async () => new Set((await db.pages.where('dirty').equals(1).toArray()).map((p) => p.notebookId)),
    [],
  ) ?? new Set<ID>();
  const [importing, setImporting] = useState(false);
  const [menuFor, setMenuFor] = useState<ID | null>(null);

  useEffect(() => {
    setSelecting(false);
    setSelected(new Set());
    setQuery('');
  }, [route]);

  const [gridRef, columns, tileSize] = useTileSize();
  const appDark = useAppIsDark();

  const folderId = route.view === 'library' ? route.folderId : null;

  // The order just made by dragging, shown at once, until it is saved and read again.
  const [placed, setPlaced] = useState<ID[] | null>(null);
  const { title, items: sorted } = useMemo(() => {
    if (!library) return { title: '', items: [] as LibraryItem[] };
    const q = query.trim().toLowerCase();
    if (q) {
      const matches = library.visible.filter(
        (i) => i.name.toLowerCase().includes(q) || (i.kind === 'notebook' && i.tags.some((t) => t.toLowerCase().includes(q))),
      );
      return { title: `Search “${query.trim()}”`, items: sortItems(matches, sort) };
    }
    switch (route.view) {
      case 'library': {
        if (filter) return { title: 'All notes', items: sortItems(library.visible.filter((i) => i.kind === 'notebook' && fits(i, filter, withPdf!)), sort) };
        const folder = route.folderId ? library.byId.get(route.folderId) : undefined;
        return {
          title: folder?.name ?? 'All notes',
          items: sortItems(library.visible.filter((i) => i.parentId === route.folderId), sort),
        };
      }
      case 'favorites':
        return { title: 'Favourites', items: sortItems(library.visible.filter((i) => i.favorite), sort) };
      case 'recents':
        return {
          title: 'Recent',
          items: library.visible
            .filter((i) => i.kind === 'notebook' && i.lastOpenedAt)
            .sort((a, b) => (b.kind === 'notebook' ? b.lastOpenedAt ?? 0 : 0) - (a.kind === 'notebook' ? a.lastOpenedAt ?? 0 : 0))
            .slice(0, 40),
        };
      case 'tag':
        return {
          title: `# ${route.tag}`,
          items: sortItems(library.visible.filter((i) => i.kind === 'notebook' && i.tags.includes(route.tag)), sort),
        };

      case 'trash':
        return { title: 'Trash', items: library.trashed };
      default:
        return { title: '', items: [] };
    }
  }, [library, route, query, sort, filter, withPdf]);
  const items = useMemo(() => {
    if (!placed || sort !== 'manual') return sorted;
    const place = new Map(placed.map((id, i) => [id, i]));
    const moved = sorted.filter((i) => place.has(i.id)).sort((a, b) => place.get(a.id)! - place.get(b.id)!);
    return sorted.map((i) => (place.has(i.id) ? moved.shift()! : i));
  }, [sorted, placed, sort]);
  const tileActions = useRef<TileActions>(null!);

  if (!library) return <div className="loading">Loading…</div>;

  const inTrash = route.view === 'trash' && !query;
  const crumbs = route.view === 'library' && !query ? ancestors(library.byId, folderId) : [];

  const open = (item: LibraryItem) => {
    if (selecting) {
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
    } else if (item.kind === 'folder') onNavigate({ view: 'library', folderId: item.id });
    else onOpenNotebook(item.id);
  };

  /** Dragging an item: onto a folder moves it there, a notebook onto a notebook opens both. */
  const dragPlan = (item: LibraryItem): DragPlan => ({
    name: item.name,
    lift: true,
    arrange:
      sort === 'manual' && item.kind === 'notebook'
        ? {
            tiles: [...document.querySelectorAll<HTMLElement>('.main .tile[data-drop-notebook]')],
            drop: (index) => {
              const next = items.filter((i) => i.kind === 'notebook' && i.id !== item.id).map((i) => i.id);
              next.splice(index, 0, item.id);
              flushSync(() => setPlaced(next));
              void act(() => setOrder(db, next.map((id, n) => [id, n]))).then(() => window.setTimeout(() => setPlaced((p) => (p === next ? null : p)), 1500));
            },
          }
        : undefined,
    over: (el, x, y) => {
      const target = el.closest<HTMLElement>('[data-drop-folder], [data-drop-notebook]');
      if (!target) return null;
      // In "My order" notebooks move aside for a notebook; for a folder the edges of its neighbours are places.
      if (sort === 'manual' && item.kind === 'notebook' && target.classList.contains('tile') && target.dataset.dropNotebook) return null;
      const neighbour = sort === 'manual' && target.classList.contains('tile') ? items.find((i) => i.id === (target.dataset.dropFolder ?? target.dataset.dropNotebook)) : undefined;
      const side = neighbour?.kind === item.kind && neighbour.id !== item.id ? nearSide(target.getBoundingClientRect(), x, y, target.classList.contains('list')) : null;
      if (neighbour && side) {
        const shown = items.filter((i) => i.kind === item.kind).map((i) => i.id);
        return { target, side, hint: `Place ${side} ${neighbour.name}`, drop: () => void act(() => arrangeItem(db, shown, item.id, neighbour.id, side === 'after')) };
      }
      const beside = target.dataset.dropNotebook;
      if (beside) {
        if (!onOpenPair || item.kind !== 'notebook' || beside === item.id) return null;
        return { target, hint: `Open side by side with ${library.byId.get(beside)?.name ?? 'this notebook'}`, drop: () => onOpenPair(beside, item.id) };
      }
      const folder = target.dataset.dropFolder || null;
      // Not where it already is, and no folder into itself.
      if (folder === (item.parentId ?? null)) return null;
      for (let id = folder; id; id = library.byId.get(id)?.parentId ?? null) if (id === item.id) return null;
      return {
        target,
        hint: `Move to ${folder ? (library.byId.get(folder)?.name ?? 'this folder') : 'All notes'}`,
        drop: () => void moveWithUndo([item.id], folder),
      };
    },
  });

  const exportPdf = async (item: LibraryItem) => {
    if (item.kind !== 'notebook') return;
    // A locked notebook can only be exported after its passcode is entered.
    if (!isNotebookUnlocked(item)) {
      setDialog({ kind: 'unlock-export', item });
      return;
    }
    const blob = await exportNotebookPdf(item, await notebookPages(db, item.id));
    await shareOrDownload(blob, `${safeFilename(item.name)}.pdf`);
  };

  const selectedIds = [...selected];

  const folders = items.filter((i) => i.kind === 'folder');
  const notebooks = items.filter((i) => i.kind === 'notebook');
  // The notebook written in last, one tap away at the top of the library.
  const lastOpened = library.visible
    .filter((i): i is Notebook => i.kind === 'notebook' && !!i.lastOpenedAt)
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
  const atHome = route.view === 'library' && !folderId && !query;
  const latest = atHome && !filter ? lastOpened[0] : undefined;
  // And the two that were side by side last.
  const pair = onOpenPair && atHome ? (readPair() ?? []).flatMap((id) => library.visible.find((i) => i.id === id && i.kind === 'notebook') ?? []) : [];

  const viewControls = (
    <div className="section-tools">
      <MenuButton
        className="section-button"
        label="View and sort options"
        menu={(close) => (
          <>
            <MenuLabel>Sort by</MenuLabel>
            <MenuItem icon="clock" label="Last edited" checked={sort === 'updated'} onClick={() => { setSort('updated'); close(); }} />
            <MenuItem icon="text" label="Name" checked={sort === 'name'} onClick={() => { setSort('name'); close(); }} />
            <MenuItem icon="plus" label="Date created" checked={sort === 'created'} onClick={() => { setSort('created'); close(); }} />
            {canArrange && <MenuItem icon="move" label="My order (drag to arrange)" checked={sort === 'manual'} onClick={() => { setSort('manual'); close(); }} />}
            <MenuSeparator />
            <MenuLabel>View</MenuLabel>
            <MenuItem icon="grid" label="Grid" checked={layout === 'grid'} onClick={() => { setLayout('grid'); close(); }} />
            <MenuItem icon="list" label="List" checked={layout === 'list'} onClick={() => { setLayout('list'); close(); }} />
          </>
        )}
      >
        {route.view === 'recents' && !query ? 'View' : { updated: 'Last edited', name: 'Name', created: 'Date created', manual: 'My order' }[sort]}
        <Icon name="chevronDown" size={16} />
      </MenuButton>
      <button
        className="section-button"
        onClick={() => {
          setSelecting(!selecting);
          setSelected(new Set());
        }}
      >
        {selecting ? 'Done' : 'Select'}
      </button>
    </div>
  );

  /** A heading with its items. The sort and Select buttons sit on the last heading. */
  const renderSection = (heading: string, list: LibraryItem[], controls: boolean) => (
    <section className="library-section">
      <div className="section-head">
        <h2 className="section-title">{heading}</h2>
        {controls && !inTrash && viewControls}
      </div>
      {renderTiles(list)}
    </section>
  );

  tileActions.current = {
    open: (item) => (inTrash ? setMenuFor(item.id) : open(item)),
    menu: (item) => setMenuFor(item.id),
    drag: dragPlan,
  };
  const renderTiles = (list: LibraryItem[]) => (
    <div
      className={layout === 'list' ? 'list' : list[0]?.kind === 'folder' ? 'chips' : 'grid'}
      style={layout === 'grid' && list[0]?.kind === 'notebook' ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
    >
      {list.map((item) => (
        <Tile
          key={item.id}
          item={item}
          library={library}
          layout={layout === 'list' ? 'list' : item.kind === 'folder' ? 'chip' : 'grid'}
          size={tileSize}
          showPath={!!query || !!filter || route.view !== 'library'}
          selecting={selecting}
          selected={selected.has(item.id)}
          actions={tileActions}
          draggable={!inTrash}
          pending={syncing && pendingNotebooks.has(item.id) && !library.localOnly.has(item.id)}
        />
      ))}
    </div>
  );

  return (
    <div className="library" ref={gridRef}>
      <header className="library-toolbar">
        {!sidebarOpen && (
          <button className="icon-button" aria-label="Show the sidebar" onClick={onToggleSidebar}>
            <Icon name="sidebar" size={24} />
          </button>
        )}
        <div className="crumbs">
          {crumbs.length > 0 && (
            <div className="crumb-trail">
              <button
                className="crumb"
                onClick={() => onNavigate({ view: 'library', folderId: null })}
                data-drop-folder=""
              >
                All notes
              </button>
              {crumbs.slice(0, -1).map((f) => (
                <span key={f.id} className="crumb-part">
                  <Icon name="chevronRight" size={14} className="crumb-sep" />
                  <button
                    className="crumb"
                    onClick={() => onNavigate({ view: 'library', folderId: f.id })}
                    data-drop-folder={f.id}
                  >
                    {f.name}
                  </button>
                </span>
              ))}
            </div>
          )}
          <h1>{title}</h1>
        </div>
        <label className="search">
          <Icon name="search" size={18} />
          <input type="search" placeholder="Search" aria-label="Search notebooks, folders and tags" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {route.view === 'library' && !query && (
          <>
            <input
              ref={pdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (!files.length) return;
                setImporting(true);
                void act(async () => {
                  let first: string | null = null;
                  for (const file of files) {
                    const notebook = await importPdf(db, file, folderId, askPdfPassword);
                    first ??= notebook?.id ?? null;
                  }
                  // A single PDF opens straight away, ready to annotate.
                  if (files.length === 1 && first) onOpenNotebook(first);
                }).finally(() => setImporting(false));
              }}
            />
            <MenuButton
              className="new-button"
              label={importing ? 'Importing PDF' : 'Create or import'}
              menu={(close) => (
                <>
                  <MenuItem icon="notebook" label="New notebook" onClick={() => { close(); setDialog({ kind: 'new-notebook' }); }} />
                  <MenuItem icon="folderPlus" label="New folder" onClick={() => { close(); chooseFilter(null); setDialog({ kind: 'new-folder' }); }} />

                  <MenuItem icon="template" label="New from template" onClick={() => { close(); setTemplatesOpen(true); }} />
                  <MenuItem icon="present" label="New video class" onClick={() => { close(); setClassOpen(true); }} />
                  <MenuItem icon="calendar" label="New monthly planner" onClick={() => { close(); setPlannerOpen(true); }} />
                  <MenuSeparator />
                  <MenuItem icon="fileImport" label="Import PDF" disabled={importing} onClick={() => { close(); pdfInputRef.current?.click(); }} />
                </>
              )}
            >
              {importing ? <Icon name="sync" size={20} className="spin" /> : <Icon name="plus" size={20} />}
              <span>{importing ? 'Importing' : 'New'}</span>
            </MenuButton>
          </>
        )}
        {inTrash && library.trashed.length + library.trashedPages.length > 0 && (
          <button
            className="danger"
            onClick={() => {
              void askConfirm('Empty the Trash?', { text: 'Everything in it is deleted permanently. This cannot be undone.', action: 'Empty Trash', danger: true }).then((yes) => {
                if (!yes) return;
                void act(async () => {
                  await purgePages(db, library.trashedPages.map((t) => ({ notebookId: t.notebook.id, id: t.id })));
                  await purgeItems(db, library.trashed.map((i) => i.id));
                });
              });
            }}
          >
            Empty Trash
          </button>
        )}
      </header>

      {selecting && (
        <div className="bulk-bar">
          <span>{selected.size} selected</span>
          <button className="link" onClick={() => setSelected(new Set(items.map((i) => i.id)))}>
            Select all
          </button>
          <button disabled={!selected.size} onClick={() => setDialog({ kind: 'move', ids: selectedIds })}>
            <Icon name="folder" size={18} /> Move
          </button>
          <button disabled={!selected.size} onClick={() => void act(async () => { for (const id of selectedIds) await setFavorite(db, id, true); })}>
            <Icon name="star" size={18} /> Favourite
          </button>
          <button
            disabled={!selected.size}
            onClick={() =>
              hiddenIsOpen()
                ? void act(() => unhideItems(selectedIds)).then(() => setSelected(new Set()))
                : setDialog({ kind: 'hide', items: items.filter((i) => selected.has(i.id)) })
            }
          >
            <Icon name={hiddenIsOpen() ? 'eye' : 'eyeOff'} size={18} /> {hiddenIsOpen() ? 'Stop hiding' : 'Hide'}
          </button>
          <button
            className="danger"
            disabled={!selected.size}
            onClick={() => void trashWithUndo(selectedIds).then(() => setSelected(new Set()))}
          >
            <Icon name="trash" size={18} /> Move to Trash
          </button>
        </div>
      )}

      {inTrash && <p className="hint">Items in the Trash are deleted permanently after 30 days.</p>}
      {filters.length > 0 && (
        <div className="library-filters" role="group" aria-label="Show">
          <button aria-pressed={!filter} onClick={() => chooseFilter(null)}>All</button>
          {filters.map((f) => (
            <button key={f.filter} aria-pressed={f.filter === filter} onClick={() => chooseFilter(f.filter === filter ? null : f.filter)}>
              <span>{f.label}</span>
            </button>
          ))}
        </div>
      )}
      {atHome && !filter && !selecting && <BackupNotice />}

      {latest && !selecting && (
        <button className="continue-card" data-drop-notebook={latest.id} onClick={() => onOpenNotebook(latest.id)} aria-label={`Continue writing in ${latest.name}`}>
          <span className="continue-text">
            <span className="continue-label">Continue writing</span>
            <span className="continue-name">{latest.name}</span>
            <span className="continue-sub">
              {latest.parentId ? `${library.byId.get(latest.parentId)?.name ?? ''}, ` : ''}
              {pagesLabel(latest)}, {relativeTime(latest.lastOpenedAt ?? latest.updatedAt).toLowerCase()}
            </span>
            <span className="continue-open">
              Open <Icon name="chevronRight" size={17} />
            </span>
          </span>
          <span className={`continue-art${latest.lock || !latest.pageIds[0] ? ' closed' : ''}`} style={{ ['--cover' as string]: latest.coverColor }}>
            {latest.lock ? <Icon name="lock" size={28} /> : latest.pageIds[0] && <PageThumbnail pageId={latest.pageIds[0]} width={330} fillHeight={170} night={isNight(latest, appDark)} />}
          </span>
        </button>
      )}
      {latest && !selecting && pair.length === 2 && (
        <button className="pair-card" onClick={() => onOpenPair!(pair[0]!.id, pair[1]!.id)} aria-label={`Open ${pair[0]!.name} and ${pair[1]!.name} side by side`}>
          <Icon name="split" size={20} />
          <span className="pair-card-names">{pair[0]!.id === pair[1]!.id ? `${pair[0]!.name}, twice` : `${pair[0]!.name} and ${pair[1]!.name}`}</span>
          <span className="pair-card-label">Side by side</span>
          <Icon name="chevronRight" size={17} />
        </button>
      )}

      {textMatches.length > 0 && (
        <section className="library-section">
          <div className="section-head">
            <h2 className="section-title">In your notes</h2>
          </div>
          <div className="text-results">
            {textMatches
              .map((m) => ({ m, nb: library.byId.get(m.notebookId) }))
              .filter((x): x is { m: TextMatch; nb: Notebook } => x.nb?.kind === 'notebook' && !x.nb.deleted && !x.nb.lock)
              .slice(0, 50)
              .map(({ m, nb }) => (
                <button key={m.pageId} className="text-result" onClick={() => onOpenNotebook(nb.id, m.pageId)}>
                  <span className="text-result-head">
                    <Icon name={m.source === 'pdf' ? 'fileImport' : m.source === 'typed' ? 'text' : 'pen'} size={16} />
                    <span className="text-result-name">{nb.name}</span>
                    <span className="muted">Page {nb.pageIds.indexOf(m.pageId) + 1}</span>
                  </span>
                  <span className="text-result-snippet">
                    {m.snippet.before}
                    <mark>{m.snippet.match}</mark>
                    {m.snippet.after}
                  </span>
                </button>
              ))}
          </div>
        </section>
      )}

      {items.length === 0 ? (
        textMatches.length > 0 || (inTrash && library.trashedPages.length > 0) ? null : <EmptyState
          route={route}
          searching={!!query}
          onNewNotebook={() => setDialog({ kind: 'new-notebook' })}
          onNewFolder={() => setDialog({ kind: 'new-folder' })}
        />
      ) : (
        <>
          {folders.length > 0 && renderSection('Folders', folders, notebooks.length === 0)}
          {notebooks.length > 0 && renderSection('Notebooks', notebooks, true)}
        </>
      )}
      {inTrash && !query && <TrashedPages entries={library.trashedPages} label={editedLabel} isNight={(nb) => isNight(nb, appDark)} />}

      {menuFor && library.byId.get(menuFor) && (
        <ItemMenu
          item={library.byId.get(menuFor)!}
          inTrash={inTrash}
          onClose={() => setMenuFor(null)}
          onOpen={() => open(library.byId.get(menuFor)!)}
          // Beside the notebook used last (or itself, when there is no other).
          onBeside={onOpenPair && ((id) => onOpenPair(lastOpened.find((n) => n.id !== id)?.id ?? id, id))}
          onDialog={setDialog}
          onExportPdf={exportPdf}
          localOnly={library.localOnly.has(menuFor)}
          localOnlyRoot={library.localOnlyRoots.has(menuFor)}
        />
      )}

      {templatesOpen && (
        <TemplateDialog
          title="New from template"
          hint="Choose a template to make a new notebook. The single pages can also be added to a notebook that is open, with “+” at the top."
          onPage={(id) => act(async () => onOpenNotebook((await createFormNotebook(db, id, folderId)).id))}
          onLinked={(id, options) => act(async () => onOpenNotebook((await createLinkedNotebook(db, id, { ...options, parentId: folderId })).id))}
          onPaper={(paper) =>
            act(async () => {
              const first = await firstPageOf(db, paper);
              onOpenNotebook((await createNotebook(db, paper.name, folderId, 'blank', undefined, undefined, { first })).id);
            })
          }
          onClose={() => setTemplatesOpen(false)}
        />
      )}

      {classOpen && (
        <VideoClassDialog
          onCreate={(design, lesson) => act(async () => onOpenNotebook((await createClass(db, design, lesson, folderId)).id))}
          onClose={() => setClassOpen(false)}
        />
      )}

      {plannerOpen && (
        <PlannerDialog
          onClose={() => setPlannerOpen(false)}
          onCreate={async (year, month) => {
            await act(async () => {
              const nb = await createMonthPlanner(db, year, month, folderId);
              onOpenNotebook(nb.id);
            });
          }}
        />
      )}

      {dialog?.kind === 'new-folder' && (
        <PromptDialog
          title="New folder"
          initial="New folder"
          confirmLabel="Create"
          onConfirm={(name) => void act(() => createFolder(db, name, folderId))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'new-notebook' && (
        <NewNotebookDialog
          onCreate={(o) =>
            void act(async () => {
              const first = o.own && (await firstPageOf(db, o.own));
              const nb = await createNotebook(db, o.name, folderId, o.template, o.coverColor, o.size, {
                first,
                paper: o.paper,
                cover: o.cover,
                // The page colour is an explicit choice: light colours show as chosen even in dark mode.
                pageTheme: o.night ? 'dark' : 'light',
              });
              onOpenNotebook(nb.id);
            })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && (
        <PromptDialog
          title="Rename"
          initial={dialog.item.name}
          confirmLabel="Rename"
          onConfirm={(name) => void act(() => renameItem(db, dialog.item.id, name))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'tags' && dialog.item.kind === 'notebook' && (
        <PromptDialog
          title="Tags (separated by commas)"
          initial={dialog.item.tags.join(', ')}
          confirmLabel="Save"
          onConfirm={(value) => void act(() => setTags(db, dialog.item.id, value.split(',')))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'color' && (
        <Modal title="Colour" onClose={() => setDialog(null)}>
          <ColorRow
            colors={dialog.item.kind === 'folder' ? FOLDER_COLORS : COVER_COLORS}
            value={dialog.item.kind === 'folder' ? dialog.item.color : dialog.item.coverColor}
            onChange={(c) => {
              void act(() => setColor(db, dialog.item.id, c));
              setDialog(null);
            }}
          />
        </Modal>
      )}
      {dialog?.kind === 'lock' && <NotebookLockDialog notebook={dialog.item} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'share' && <ShareDialog item={dialog.item} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'unlock-export' && (
        <UnlockNotebook
          notebook={dialog.item}
          onUnlocked={() => {
            const item = dialog.item;
            setDialog(null);
            void exportPdf(item);
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'hide' && (
        <HideDialog
          items={dialog.items}
          localOnly={dialog.items.some((i) => library.localOnly.has(i.id))}
          onHidden={() => setSelected(new Set())}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog
          library={library}
          movingIds={dialog.ids}
          onMove={(target) => void moveWithUndo(dialog.ids, target).then(() => setSelected(new Set()))}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** What the tiles do. In a ref, so that a tile is only drawn again when something it shows has changed. */
interface TileActions {
  open: (item: LibraryItem) => void;
  menu: (item: LibraryItem) => void;
  /** What dragging this item can do. */
  drag: (item: LibraryItem) => DragPlan;
}

const Tile = memo(function Tile(props: {
  item: LibraryItem;
  library: LibraryState;
  layout: 'grid' | 'list' | 'chip';
  /** Width of a notebook in the grid, in pixels. */
  size: number;
  showPath: boolean;
  selecting: boolean;
  selected: boolean;
  actions: React.MutableRefObject<TileActions>;
  /** Not in the Trash. */
  draggable: boolean;
  /** Has changes not yet uploaded to Google Drive. */
  pending?: boolean;
}) {
  const { item } = props;
  const onMenu = () => props.actions.current.menu(item);
  const date = editedLabel(item.updatedAt);
  const childCount =
    item.kind === 'folder' ? props.library.visible.filter((i) => i.parentId === item.id).length : 0;

  // A finger or the Pencil holds a notebook or folder for a moment (a quick move still scrolls):
  // it lifts. Moving on then drags it, letting go opens its menu. A mouse drags at once, and opens
  // the menu with its right button.
  const tileRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; timer: number; held: boolean } | null>(null);
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    tileRef.current?.removeAttribute('data-lifted');
  };
  // Once held, the finger drags and the page no longer scrolls.
  useEffect(() => {
    const el = tileRef.current!;
    const block = (e: TouchEvent) => (el.hasAttribute('data-lifted') || el.hasAttribute('data-dragged')) && e.cancelable && e.preventDefault();
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  }, []);
  const pressProps = {
    onPointerDown: (e: React.PointerEvent) => {
      if (props.selecting || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      cancelPress();
      const mouse = e.pointerType === 'mouse';
      const lift = () => {
        if (!press.current) return;
        press.current.held = true;
        navigator.vibrate?.(10);
        tileRef.current?.setAttribute('data-lifted', '');
      };
      press.current = { x: e.clientX, y: e.clientY, held: mouse, timer: mouse ? 0 : window.setTimeout(lift, 220) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 8) return;
      const { held } = p;
      cancelPress();
      if (!held || !props.draggable) return;
      startDrag(e.pointerId, { x: p.x, y: p.y }, tileRef.current!, props.actions.current.drag(item));
    },
    onPointerUp: () => {
      const lifted = tileRef.current?.hasAttribute('data-lifted');
      cancelPress();
      if (!lifted) return;
      // The tap that some browsers send now must not open the notebook, or a line of the menu.
      swallowClick(350);
      onMenu();
    },
    onPointerCancel: cancelPress,
    onPointerLeave: cancelPress,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      // A finger that is held: the menu comes when it is let go.
      if (!props.selecting && !press.current) onMenu();
    },
  };
  useEffect(() => cancelPress, []);

  return (
    <div
      className={`tile ${props.layout} ${props.selected ? 'selected' : ''}`}
      ref={tileRef}
      data-drop-folder={item.kind === 'folder' && props.draggable ? item.id : undefined}
      data-drop-notebook={item.kind === 'notebook' && props.draggable ? item.id : undefined}
      onDragStart={(e) => e.preventDefault()}
      {...pressProps}
    >
      <button
        className="tile-main"
        onClick={() => props.actions.current.open(item)}
        aria-label={`Open ${item.name}`}
      >
        <div className="tile-art">
          {item.kind === 'folder' && props.layout !== 'grid' ? (
            <FolderGlyph color={item.color} size={32} />
          ) : item.kind === 'folder' ? (
            <div className="folder-art" style={{ ['--folder' as string]: item.color }}>
              <span className="folder-back" />
              <span className="folder-paper" />
              <span className="folder-front" />
            </div>
          ) : props.layout === 'list' ? (
            <NotebookListIcon notebook={item} />
          ) : (
            <NotebookCover notebook={item} size={props.size} />
          )}
          {props.selecting && (
            <span className={`check ${props.selected ? 'on' : ''}`}>{props.selected && <Icon name="check" size={14} />}</span>
          )}
          {item.favorite && (
            <span className="fav" aria-label="Favourite">
              <Icon name="star" size={14} filled />
            </span>
          )}
        </div>
        <div className="tile-text">
          <div className="tile-name">
            {item.kind === 'notebook' && item.lock && (
              <span className="local-badge" title="Locked with a passcode" aria-label="Locked">
                <Icon name="lock" size={14} />
              </span>
            )}
            {props.library.localOnly.has(item.id) && (
              <span className="local-badge" title="Kept on this iPad only, not synced" aria-label="Not synced">
                <Icon name="tablet" size={14} />
              </span>
            )}
            {props.library.shared.has(item.id) && (
              <span className="local-badge" role="img" title="Shared by link" aria-label="Shared by link">
                <Icon name="link" size={14} />
              </span>
            )}
            {item.name}
          </div>
          <div className="tile-sub">
            {props.pending && (
              <span className="pending-badge" title="Not yet uploaded to Google Drive" aria-label="Not yet uploaded">
                <Icon name="upload" size={13} />
              </span>
            )}
            {props.showPath
              ? pathOf(props.library.byId, item)
              : item.kind === 'folder'
                ? `${childCount} item${childCount === 1 ? '' : 's'}`
                : `${pagesLabel(item)}, ${date}`}
          </div>
        </div>
      </button>
      {!props.selecting && (
        <button className="tile-more" aria-label={`More actions for ${item.name}`} onClick={onMenu}>
          <Icon name="more" size={20} />
        </button>
      )}
    </div>
  );
});

/** Whether the notebook's pages are shown in night mode when it is opened. */
const isNight = (nb: Notebook, appDark: boolean) => (nb.pageTheme ?? (appDark ? 'dark' : 'light')) === 'dark';

export const pagesLabel = (nb: Notebook) => `${nb.pageIds.length} page${nb.pageIds.length === 1 ? '' : 's'}`;

const GRID_GAP = 26;
const MIN_TILE = 180;
/** Measures the library (give it the ref): how many notebooks fit side by side, and how wide each is. */
function useTileSize(): [(el: HTMLDivElement | null) => void, number, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(760);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      setWidth(Math.max(200, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  const columns = Math.max(2, Math.floor((width + GRID_GAP) / (MIN_TILE + GRID_GAP)));
  return [setEl, columns, Math.floor((width - GRID_GAP * (columns - 1)) / columns)];
}

/** When something was last edited, short: "today", "yesterday", "14 Nov", "14 Nov 2025". */
export function editedLabel(time: number): string {
  const then = new Date(time);
  const now = new Date();
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(then)) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/**
 * A notebook shown as its first page (like Drawboard), or as a cover in its colour.
 * Locked notebooks never show their content here.
 */
function NotebookCover({ notebook, size }: { notebook: Notebook; size: number }) {
  const appDark = useAppIsDark();
  const first = notebook.pageIds[0];
  // Every card has the same shape: a long or wide page shows its top part, not its whole length.
  const height = Math.round((size * 4) / 3);
  return (
    <div className="doc-cover" style={{ ['--cover' as string]: notebook.coverColor, width: size, height }}>
      {notebook.cover ? (
        // A cover: the notebook colour with its name, and a darker spine on the left.
        <div className="book-cover" style={{ height, background: notebook.coverColor }}>
          {size > 60 && <span className="book-cover-title">{notebook.name}</span>}
          {notebook.lock && <Icon name="lock" size={size > 60 ? 18 : 12} className="book-cover-lock" />}
        </div>
      ) : notebook.lock ? (
        <div className="doc-locked" style={{ height }}>
          <Icon name="lock" size={size > 60 ? 28 : 14} />
        </div>
      ) : first ? (
        <PageThumbnail pageId={first} width={size} fillHeight={height} night={isNight(notebook, appDark)} />
      ) : (
        <div className="doc-locked" style={{ height }} />
      )}
    </div>
  );
}

export function NotebookListIcon({ notebook }: { notebook: Notebook }) {
  const first = notebook.lock ? undefined : notebook.pageIds[0];
  const month = useLiveQuery(async () => (first ? await plannerMonth(db, first) : null), [first]);
  return month ? <PlannerGlyph color={notebook.coverColor} month={month} size={34} /> : <NotebookGlyph color={notebook.coverColor} size={34} />;
}

function ItemMenu(props: {
  item: LibraryItem;
  inTrash: boolean;
  onClose: () => void;
  onOpen: () => void;
  onBeside?: (id: ID) => void;
  onDialog: (d: Dialog) => void;
  onExportPdf: (item: LibraryItem) => Promise<void>;
  /** Kept on this iPad only (itself or via a folder it's in). */
  localOnly: boolean;
  /** Marked itself (so it can be switched back here). */
  localOnlyRoot: boolean;
}) {
  const { item, onClose } = props;
  const what = item.kind === 'folder' ? 'this folder and everything in it' : 'this notebook';
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Modal title={item.name} onClose={onClose}>
      <div className="item-menu">
        {props.inTrash ? (
          <>
            <MenuItem icon="undo" label="Restore" onClick={run(() => void act(() => restoreItem(db, item.id)))} />
            <MenuItem
              icon="trash"
              label="Delete permanently"
              danger
              onClick={run(() => {
                void askConfirm(`Delete “${item.name}” permanently?`, { text: 'This cannot be undone.', action: 'Delete', danger: true }).then((yes) => {
                  if (yes) void act(() => purgeItems(db, [item.id]));
                });
              })}
            />
          </>
        ) : (
          <>
            <MenuItem icon={item.kind === 'folder' ? 'folder' : 'notebook'} label="Open" onClick={run(props.onOpen)} />
            {item.kind === 'notebook' && props.onBeside && <MenuItem icon="split" label="Open side by side" onClick={run(() => props.onBeside!(item.id))} />}
            <MenuItem icon="edit" label="Rename" onClick={run(() => props.onDialog({ kind: 'rename', item }))} />
            <MenuItem
              icon="star"
              label={item.favorite ? 'Remove from Favourites' : 'Add to Favourites'}
              onClick={run(() => void act(() => setFavorite(db, item.id, !item.favorite)))}
            />
            {/* A notebook shows its colour only on a cover. */}
            {(item.kind === 'folder' || item.cover) && (
              <MenuItem icon="palette" label="Change colour" onClick={run(() => props.onDialog({ kind: 'color', item }))} />
            )}
            {item.kind === 'notebook' && (
              <MenuItem
                icon={item.cover ? 'pages' : 'notebook'}
                label={item.cover ? 'Show first page instead of cover' : 'Show cover'}
                onClick={run(() => void act(() => setNotebookSettings(db, item.id, { cover: item.cover ? undefined : true })))}
              />
            )}
            {item.kind === 'notebook' && <MenuItem icon="tag" label="Tags" onClick={run(() => props.onDialog({ kind: 'tags', item }))} />}
            <MenuItem icon="move" label="Move to folder" onClick={run(() => props.onDialog({ kind: 'move', ids: [item.id] }))} />
            <MenuSeparator />
            {item.kind === 'notebook' && <MenuItem icon="download" label="Export as PDF" onClick={run(() => void props.onExportPdf(item))} />}
            {!hiddenIsOpen() && <ShareMenuItem itemId={item.id} onClick={run(() => props.onDialog({ kind: 'share', item }))} />}
            {item.kind === 'notebook' && (
              <MenuItem icon="lock" label={item.lock ? 'Passcode settings' : 'Lock with passcode'} onClick={run(() => props.onDialog({ kind: 'lock', item }))} />
            )}
            {hiddenIsOpen() ? (
              <MenuItem icon="eye" label="Stop hiding" hint="Back to the folder it was in" onClick={run(() => void act(() => unhideItems([item.id])))} />
            ) : (
              <MenuItem icon="eyeOff" label="Hide" onClick={run(() => props.onDialog({ kind: 'hide', items: [item] }))} />
            )}
            {hiddenIsOpen() ? null : props.localOnlyRoot ? (
              <MenuItem
                icon="cloud"
                label="Sync with Google Drive again"
                onClick={run(() => {
                  void askConfirm(`Sync “${item.name}” with Google Drive again?`, { action: 'Sync' }).then((yes) => {
                  if (yes) void act(() => setLocalOnly(db, item.id, false));
                });
                })}
              />
            ) : props.localOnly ? (
              <MenuItem icon="tablet" label="On this iPad only (set on its folder)" disabled onClick={() => undefined} />
            ) : (
              <MenuItem
                icon="tablet"
                label="Keep on this iPad only"
                onClick={run(() => {
                  void askConfirm(`Keep ${what} on this iPad only?`, {
                    text: 'It will not be uploaded to Google Drive, and any existing copy there will be removed.\n\nIt will not appear on your other devices.\n\nIf this iPad is lost or reset, these notes cannot be recovered. Export a PDF or backup to keep a copy.',
                    action: 'Keep on this iPad',
                  }).then((yes) => {
                  if (yes) void act(() => setLocalOnly(db, item.id, true));
                });
                })}
              />
            )}
            <MenuSeparator />
            <MenuItem icon="trash" label="Move to Trash" danger onClick={run(() => void trashWithUndo([item.id]))} />
          </>
        )}
      </div>
    </Modal>
  );
}

function relativeTime(time: number): string {
  const s = Math.round((Date.now() - time) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Choose the month for a new linked planner (Safari's own month field does not fit the app). */
function PlannerDialog(props: { onClose: () => void; onCreate: (year: number, month: number) => Promise<void> }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [busy, setBusy] = useState(false);
  const days = new Date(year, month + 1, 0).getDate();
  return (
    <Modal title="New monthly planner" onClose={busy ? () => undefined : props.onClose}>
      <div className="month-picker">
        <div className="month-year">
          <button aria-label="Previous year" onClick={() => setYear(year - 1)}>
            <Icon name="chevronLeft" size={20} />
          </button>
          <b aria-live="polite">{year}</b>
          <button aria-label="Next year" onClick={() => setYear(year + 1)}>
            <Icon name="chevronRight" size={20} />
          </button>
        </div>
        <div className="month-grid">
          {Array.from({ length: 12 }, (_, i) => (
            <button
              key={i}
              className={`${i === month ? 'on' : ''} ${i === now.getMonth() && year === now.getFullYear() ? 'now' : ''}`}
              aria-pressed={i === month}
              aria-label={new Date(year, i, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              onClick={() => setMonth(i)}
            >
              {new Date(year, i, 1).toLocaleDateString(undefined, { month: 'short' })}
            </button>
          ))}
        </div>
      </div>
      <p className="settings-hint">A month overview and {days} day pages. Tap a date to open its page.</p>
      <div className="modal-actions">
        <button onClick={props.onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void props.onCreate(year, month).finally(props.onClose);
          }}
        >
          {busy ? 'Creating…' : 'Create planner'}
        </button>
      </div>
    </Modal>
  );
}

function EmptyState(props: { route: Route; searching: boolean; onNewNotebook: () => void; onNewFolder: () => void }) {
  const { route, searching } = props;
  const [icon, title, text]: [IconName, string, string] = searching
    ? ['search', 'No results', 'Nothing matches your search. Try a different word or tag.']
    : route.view === 'trash'
      ? ['trash', 'Trash is empty', 'Deleted notebooks, folders and pages stay here for 30 days.']
      : route.view === 'favorites'
        ? ['star', 'No favourites yet', 'Open the menu on a notebook or folder and choose Add to Favourites.']
        : route.view === 'recents'
          ? ['clock', 'Nothing opened yet', 'Notebooks you open will appear here.']
          : route.view === 'tag'
            ? ['tag', 'No notebooks with this tag', 'Add tags from a notebook’s menu.']
            : ['notebook', 'Start writing', 'Create a notebook for handwritten notes, or a folder to keep things organised. You can also import a PDF to write on.'];
  const canCreate = route.view === 'library' && !searching;
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon name={icon} size={34} />
      </div>
      <h2>{title}</h2>
      <p>{text}</p>
      {canCreate && (
        <div className="empty-actions">
          <button className="primary" onClick={props.onNewNotebook}>
            <Icon name="plus" size={18} /> New notebook
          </button>
          <button onClick={props.onNewFolder}>
            <Icon name="folderPlus" size={18} /> New folder
          </button>
        </div>
      )}
    </div>
  );
}
