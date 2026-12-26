import { useEffect, useMemo, useRef, useState } from 'react';
import { GOOGLE_API_KEY } from '../config';
import { onImageLoaded, provideImage } from '../ink/images';
import { drawPage } from '../ink/render';
import { withInk } from '../ink/inkTheme';
import { pageIsNight, templateStyle } from '../ink/templates';
import type { Page } from '../model/types';
import { loadPdfJs, renderPdfRegion } from '../pdf/pdf';
import { unseal, WrongPasscodeError } from '../share/seal';
import { openLocked, readManifest, type NotebookContent, type ShareManifest, type SharedFolder, type SharedNotebook } from '../share/share';
import { forReading } from '../ink/links';
import { downloadPublic } from '../sync/drive';
import { sharedFolderZip, sharedNotebookPdf, zipPaths, type OpenNotebook } from '../share/download';
import { FolderGlyph, NotebookGlyph } from './Dialogs';
import { Icon } from './Icon';
import { useDownload } from './ViewerDownload';
import type { PDFDocumentProxy } from 'pdfjs-dist';

const LOGO = `${import.meta.env.BASE_URL}icon.svg`;
const VIEW_KEY = 'noteboard.viewer.view';

type View = 'list' | 'grid';

/** List or grid, remembered in this browser. */
function useView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  return [
    view,
    (v) => {
      setView(v);
      try {
        localStorage.setItem(VIEW_KEY, v);
      } catch {
        /* private mode */
      }
    },
  ];
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Downloads (and decrypts) the files a shared notebook uses, once each. */
function useAssets(content: NotebookContent | null, passcode: string | null) {
  return useMemo(() => {
    const bytes = new Map<string, Promise<Uint8Array | null>>();
    const pdfs = new Map<string, Promise<PDFDocumentProxy | null>>();
    const get = (fileId: string) => {
      let found = bytes.get(fileId);
      if (!found) {
        const asset = content?.assets[fileId];
        found = asset
          ? downloadPublic(asset.driveId, GOOGLE_API_KEY)
              .then((data) => (passcode ? unseal(data, passcode) : data))
              .catch(() => null)
          : Promise.resolve(null);
        bytes.set(fileId, found);
      }
      return found;
    };
    return {
      image: async (fileId: string) => {
        const data = await get(fileId);
        if (data) await provideImage(fileId, new Blob([data], { type: content?.assets[fileId]?.mime }));
      },
      pdf: (fileId: string) => {
        let doc = pdfs.get(fileId);
        if (!doc) {
          doc = get(fileId).then(async (data) => (data ? (await loadPdfJs()).getDocument({ data }).promise : null)).catch(() => null);
          pdfs.set(fileId, doc);
        }
        return doc;
      },
    };
  }, [content, passcode]);
}

/** One read-only page, drawn when it comes near the screen. */
function ViewerPage({ page, scale, assets }: { page: Page; scale: number; assets: ReturnType<typeof useAssets> }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => onImageLoaded(() => setTick((n) => n + 1)), []);
  useEffect(() => {
    if (!visible) return;
    for (const s of page.strokes) if (s.image) void assets.image(s.image.fileId);
  }, [visible, page, assets]);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    if (!visible) {
      c.width = c.height = 0; // free memory far from the screen
      return;
    }
    let cancelled = false;
    void (async () => {
      const k = Math.min(scale * (window.devicePixelRatio || 1), Math.sqrt(8_000_000 / (page.width * page.height)));
      const w = Math.round(page.width * k);
      const h = Math.round(page.height * k);
      const region = { x: 0, y: 0, width: page.width, height: page.height, k };
      const ink = document.createElement('canvas');
      ink.width = w;
      ink.height = h;
      withInk(pageIsNight(page, false), () => drawPage(ink.getContext('2d')!, forReading(page.strokes), region));
      let pdfLayer: HTMLCanvasElement | null = null;
      if (page.background) {
        const doc = await assets.pdf(page.background.fileId);
        if (doc && !cancelled) {
          const { canvas: rendered, task } = await renderPdfRegion(doc, page.background.pageIndex, region, w, h);
          await task.promise.catch(() => undefined);
          pdfLayer = rendered;
        }
      }
      if (cancelled) return;
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      if (pdfLayer) ctx.drawImage(pdfLayer, 0, 0);
      ctx.drawImage(ink, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, page, scale, assets, tick]);
  return (
    <div
      ref={holder}
      className="viewer-page"
      style={{ width: page.width * scale, height: page.height * scale, ...(page.background ? { background: '#fff' } : templateStyle(page.template, scale, false, page, page.paper)) }}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}

interface NotebookViewProps {
  entry: SharedNotebook;
  content: NotebookContent;
  passcode: string | null;
  onBack?: () => void;
  /** Only when the owner allows downloads. */
  onDownload?: () => void;
  busy: boolean;
}

function NotebookView({ entry, content, passcode, onBack, onDownload, busy }: NotebookViewProps) {
  const assets = useAssets(content, passcode);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const widest = Math.max(...content.pages.map((p) => p.width), 1);
  // Leave room for the page margins and a scroll bar.
  const scale = Math.min((width - (width <= 700 ? 20 : 52)) / widest, 1.6) * zoom;
  return (
    <div className="viewer">
      <header className="viewer-bar">
        {onBack ? (
          <button className="back-button" onClick={onBack} aria-label="All notebooks">
            <Icon name="chevronLeft" size={22} />
            <span>All notebooks</span>
          </button>
        ) : (
          <img src={LOGO} alt="" width={28} height={28} className="viewer-logo" />
        )}
        <div className="viewer-title">
          <strong>{entry.name}</strong>
          <span className="muted">
            {count(content.pages.length, 'page')}
            {!onDownload && ' · view only'}
          </span>
        </div>
        <div className="zoom-controls">
          <button className="tool" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}>
            <Icon name="minus" size={18} />
          </button>
          <button className="tool text zoom-value" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button className="tool" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(4, z * 1.25))}>
            <Icon name="plus" size={18} />
          </button>
        </div>
        {onDownload && (
          <button className="secondary viewer-get" disabled={busy} onClick={onDownload} aria-label="Download PDF">
            <Icon name="download" size={18} /> <span>Download PDF</span>
          </button>
        )}
      </header>
      <div className="viewer-pages">
        {content.pages.map((p) => (
          <ViewerPage key={p.id} page={p} scale={scale} assets={assets} />
        ))}
        <p className="viewer-foot">
          Shared with <a href={import.meta.env.BASE_URL}>Noteboard</a>
        </p>
      </div>
    </div>
  );
}

function LockedView({ entry, onOpen, onBack }: { entry: SharedNotebook & { locked: true }; onOpen: (content: NotebookContent, passcode: string) => void; onBack?: () => void }) {
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    setError('');
    try {
      onOpen(await openLocked(entry, passcode), passcode);
    } catch (e) {
      setError(e instanceof WrongPasscodeError ? 'Wrong passcode.' : 'This notebook could not be opened.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notebook-locked">
      <div className="notebook-locked-card">
        <div className="lock-icon">
          <Icon name="lock" size={34} />
        </div>
        <h1>{entry.name}</h1>
        <p className="lock-hint">This shared notebook is locked. Enter its passcode to read it.</p>
        <input
          className="text-input"
          type="password"
          autoFocus
          autoComplete="off"
          value={passcode}
          onChange={(e) => setPasscode(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void open()}
          aria-label="Passcode"
        />
        {error && <p className="form-error">{error}</p>}
        <button className="primary" disabled={busy || !passcode} onClick={() => void open()}>
          {busy ? 'Opening' : 'Open'}
        </button>
        {onBack && (
          <button className="text-button" onClick={onBack}>
            Back to the folder
          </button>
        )}
      </div>
    </div>
  );
}

/** Opens a shared link (#/s/<id>): no account and no sign-in needed. */
export function ShareViewer({ fileId }: { fileId: string }) {
  const [manifest, setManifest] = useState<ShareManifest | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  /** The folder being looked at (null = the shared folder itself). */
  const [at, setAt] = useState<string | null>(null);
  const [opened, setOpened] = useState<Record<string, OpenNotebook>>({});
  const [view, setView] = useView();
  const download = useDownload();

  useEffect(() => {
    if (!GOOGLE_API_KEY) {
      setError('Shared links are not set up on this website yet.');
      return;
    }
    downloadPublic(fileId, GOOGLE_API_KEY)
      .then(readManifest)
      .then((m) => {
        setManifest(m);
        document.title = `${m.name} · Noteboard`;
        if (m.kind === 'notebook' && m.notebooks[0]) setOpenId(m.notebooks[0].id);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'This link could not be opened.'));
  }, [fileId]);

  if (error)
    return (
      <div className="empty-state viewer-message">
        <div className="empty-icon">
          <Icon name="link" size={34} />
        </div>
        <h2>Can't open this link</h2>
        <p>{error}</p>
      </div>
    );
  if (!manifest) return <div className="loading">Opening shared notes</div>;

  const openOf = (n: SharedNotebook): OpenNotebook | undefined => (n.locked ? opened[n.id] : { content: n.content, passcode: null });
  /** A locked notebook asks for its passcode first; its page then has the download button. */
  const getNotebook = (n: SharedNotebook) => {
    const content = openOf(n);
    if (!content) return setOpenId(n.id);
    void download.start(`Preparing “${n.name}”`, n.name, async () => ({ blob: await sharedNotebookPdf(n.name, content) }));
  };
  const entry = manifest.notebooks.find((n) => n.id === openId);
  const back = manifest.kind === 'folder' ? () => setOpenId(null) : undefined;
  if (entry) {
    const content = openOf(entry);
    if (!content && entry.locked)
      return (
        <>
          <LockedView entry={entry} onOpen={(c, passcode) => setOpened({ ...opened, [entry.id]: { content: c, passcode } })} onBack={back} />
          {download.card}
        </>
      );
    if (content)
      return (
        <>
          <NotebookView
            entry={entry}
            content={content.content}
            passcode={content.passcode}
            onBack={back}
            onDownload={manifest.allowDownload ? () => getNotebook(entry) : undefined}
            busy={download.busy}
          />
          {download.card}
        </>
      );
  }

  const tree = treeOf(manifest);
  const here = at ?? tree.rootId;
  const parentOf = new Map(tree.folders.map((f) => [f.id, f.parentId]));
  const byId = new Map(tree.folders.map((f) => [f.id, f]));
  const trail: SharedFolder[] = [];
  for (let id: string | undefined = here; id && id !== tree.rootId; id = parentOf.get(id)) {
    const f = byId.get(id);
    if (f) trail.unshift(f);
  }
  const subfolders = tree.folders.filter((f) => f.parentId === here);
  const notebooksHere = manifest.notebooks.filter((n) => tree.folderOf(n) === here);
  /** Notebooks inside a folder, at any depth (shown under its name). */
  const countIn = (folderId: string): number => {
    const ids = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of tree.folders) {
        if (!ids.has(f.parentId) || ids.has(f.id)) continue;
        ids.add(f.id);
        grew = true;
      }
    }
    return manifest.notebooks.filter((n) => ids.has(tree.folderOf(n))).length;
  };

  const folderName = trail.length ? trail[trail.length - 1]!.name : manifest.name;
  const getFolder = () =>
    void download.start(`Preparing “${folderName}”`, folderName, async (progress) => {
      const { zip, skipped } = await sharedFolderZip(zipPaths(tree, manifest.notebooks, { id: here, name: folderName }), openOf, progress);
      const hint = skipped.length ? `Left out, because they are locked: ${skipped.join(', ')}. Open them with their passcode, then download again.` : undefined;
      return { blob: zip, hint };
    });
  const getButton = (n: SharedNotebook) =>
    manifest.allowDownload && (
      <button className="icon-button viewer-row-get" disabled={download.busy} onClick={() => getNotebook(n)} aria-label={`Download ${n.name} as PDF`}>
        <Icon name="download" size={20} />
      </button>
    );

  return (
    <div className="viewer">
      <header className="viewer-bar">
        {trail.length > 0 ? (
          <button className="back-button" onClick={() => setAt(trail.length > 1 ? trail[trail.length - 2]!.id : tree.rootId)} aria-label="Back">
            <Icon name="chevronLeft" size={22} />
            <span>{trail.length > 1 ? trail[trail.length - 2]!.name : manifest.name}</span>
          </button>
        ) : (
          <img src={LOGO} alt="" width={28} height={28} className="viewer-logo" />
        )}
        <div className="viewer-title">
          <strong>{folderName}</strong>
          <span className="muted">Shared folder{!manifest.allowDownload && ' · view only'}</span>
        </div>
        <button className="icon-button viewer-view" aria-label={view === 'list' ? 'Show as grid' : 'Show as list'} onClick={() => setView(view === 'list' ? 'grid' : 'list')}>
          <Icon name={view === 'list' ? 'grid' : 'list'} size={20} />
        </button>
        {manifest.allowDownload && countIn(here) > 0 && (
          <button className="secondary viewer-get" disabled={download.busy} onClick={getFolder} aria-label="Download all as ZIP">
            <Icon name="download" size={18} /> <span>Download all</span>
          </button>
        )}
      </header>
      {trail.length > 0 && (
        <nav className="viewer-trail" aria-label="Folder path">
          <button className="crumb" onClick={() => setAt(tree.rootId)}>
            {manifest.name}
          </button>
          {trail.map((f, i) => (
            <span key={f.id} className="crumb-part">
              <Icon name="chevronRight" size={14} className="crumb-sep" />
              {i === trail.length - 1 ? (
                <span className="crumb current">{f.name}</span>
              ) : (
                <button className="crumb" onClick={() => setAt(f.id)}>
                  {f.name}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
      <div className="viewer-list">
        {!subfolders.length && !notebooksHere.length && <p className="muted viewer-empty">This folder is empty.</p>}
        {subfolders.length > 0 && (
          <section className="library-section">
            {notebooksHere.length > 0 && <h2 className="section-title">Folders</h2>}
            <div className={view === 'list' ? 'viewer-rows' : 'grid'}>
              {subfolders.map((f) => {
                const n = countIn(f.id);
                return view === 'list' ? (
                  <div key={f.id} className="viewer-row">
                    <button className="viewer-row-open" onClick={() => setAt(f.id)} aria-label={`Open folder ${f.name}`}>
                      <FolderGlyph color={f.color} size={32} />
                      <span className="viewer-row-text">
                        <span>{f.name}</span>
                        <small>{count(n, 'notebook')}</small>
                      </span>
                      <Icon name="chevronRight" size={16} />
                    </button>
                  </div>
                ) : (
                  <button key={f.id} className="viewer-tile viewer-folder" onClick={() => setAt(f.id)} aria-label={`Open folder ${f.name}`}>
                    <span className="folder-art" style={{ ['--folder' as string]: f.color }}>
                      <span className="folder-back" />
                      <span className="folder-paper" />
                      <span className="folder-front" />
                    </span>
                    <span className="tile-name">{f.name}</span>
                    <span className="tile-sub">
                      {count(n, 'notebook')}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        {notebooksHere.length > 0 && (
          <section className="library-section">
            {subfolders.length > 0 && <h2 className="section-title">Notebooks</h2>}
            <div className={view === 'list' ? 'viewer-rows' : 'grid'}>
              {notebooksHere.map((n) => view === 'list' ? (
                <div key={n.id} className="viewer-row">
                  <button className="viewer-row-open" onClick={() => setOpenId(n.id)} aria-label={`Open ${n.name}`}>
                    <NotebookGlyph color={n.coverColor} size={32} />
                    <span className="viewer-row-text">
                      <span>{n.name}</span>
                      <small>{n.locked && !opened[n.id] ? 'Locked' : count(openOf(n)!.content.pages.length, 'page')}</small>
                    </span>
                    {n.locked && <Icon name="lock" size={16} />}
                  </button>
                  {getButton(n)}
                </div>
              ) : (
                <div key={n.id} className="viewer-cell">
                <button className="viewer-tile" onClick={() => setOpenId(n.id)}>
                  <span className="cover" style={{ ['--cover' as string]: n.coverColor }}>
                    <span className="cover-label">
                      <span className="cover-title">{n.name}</span>
                    </span>
                  </span>
                  <span className="tile-name">
                    {n.locked && <Icon name="lock" size={14} />} {n.name}
                  </span>
                </button>
                {getButton(n)}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {download.card}
    </div>
  );
}

/**
 * The folder tree of a shared folder. Links made before folders were included only know each
 * notebook's path ("Biology / Week 1"): the tree is rebuilt from those paths.
 */
function treeOf(m: ShareManifest): { rootId: string; folders: SharedFolder[]; folderOf: (n: SharedNotebook) => string } {
  if (m.rootId && m.folders) {
    const rootId = m.rootId;
    return { rootId, folders: m.folders, folderOf: (n) => n.folderId ?? rootId };
  }
  const rootId = '__root';
  const folders: SharedFolder[] = [];
  const ids = new Map<string, string>([['', rootId]]);
  for (const n of m.notebooks) {
    let path = '';
    for (const part of n.path ? n.path.split(' / ') : []) {
      const parent = ids.get(path)!;
      path = path ? `${path} / ${part}` : part;
      if (!ids.has(path)) {
        const id = `path:${path}`;
        ids.set(path, id);
        folders.push({ id, name: part, color: '#5b8def', parentId: parent });
      }
    }
  }
  return { rootId, folders, folderOf: (n) => ids.get(n.path) ?? rootId };
}
