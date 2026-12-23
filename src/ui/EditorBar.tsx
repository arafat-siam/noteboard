import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { inkIsDark } from '../ink/inkTheme';
import type { Page } from '../model/types';
import { Icon } from './Icon';
import { MenuItem, MenuLabel, MenuSeparator } from './Menu';
import { PageThumbnail } from './PageManager';

/** Pages shown on each side of the current one (a long notebook has them all under All pages). */
const NEARBY = 14;

/**
 * The notebook's name with the page on screen under it. A tap opens a strip of pages. It follows
 * scrolling by itself, so the editor does not re-render while pages move.
 */
export function PagesButton(props: {
  name: string;
  pageIds: string[];
  scroller: HTMLElement | null;
  /** The pages are at the place where the notebook opens. */
  ready: boolean;
  currentPageId: () => string | undefined;
  onOpenPage: (pageId: string) => void;
  onAllPages: () => void;
  onContents: () => void;
  onCards: () => void;
  /** The small sync dot. */
  children?: ReactNode;
}) {
  const { pageIds, scroller } = props;
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const look = useRef(() => {});
  look.current = () => setIndex(Math.max(0, pageIds.indexOf(props.currentPageId() ?? '')));

  useLayoutEffect(() => look.current(), [pageIds.length, props.ready]);
  useEffect(() => {
    if (!scroller) return;
    let timer = 0;
    // Only once the pages rest: measuring them all during a scroll would slow it down.
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => look.current(), 120);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [scroller]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  // The page on screen starts in the middle of the strip.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const current = strip?.querySelector<HTMLElement>('.on');
    if (strip && current) strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }, [open]);

  const go = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  const first = Math.max(0, index - NEARBY);
  const shown = pageIds.slice(first, index + NEARBY + 1);
  return (
    <div className="menu-anchor" ref={rootRef}>
      <button
        className="top-pill pages-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${props.name}, page ${index + 1} of ${pageIds.length}. Show the pages`}
        onClick={() => {
          look.current();
          setOpen(!open);
        }}
      >
        <span className="pages-button-name">
          <span className="pages-button-title">{props.name}</span>
          {props.children}
        </span>
        <span className="pages-button-page">
          <span className="long">
            Page {index + 1} of {pageIds.length}
          </span>
          <span className="short">
            {index + 1}/{pageIds.length}
          </span>
          <Icon name="chevronDown" size={14} />
        </span>
      </button>
      {open && (
        <div className="page-strip" role="dialog" aria-label="Pages">
          <div className="page-strip-row" ref={stripRef}>
            {shown.map((id, i) => (
              <button key={id} className={first + i === index ? 'on' : ''} aria-label={`Page ${first + i + 1}`} onClick={go(() => props.onOpenPage(id))}>
                <span className="page-strip-art">
                  <PageThumbnail pageId={id} width={104} fillHeight={140} />
                </span>
                {first + i + 1}
              </button>
            ))}
          </div>
          <div className="page-strip-actions">
            <button onClick={go(props.onAllPages)}>
              <Icon name="pages" size={18} /> All pages
            </button>
            <button onClick={go(props.onContents)}>
              <Icon name="toc" size={18} /> Contents
            </button>
            <button onClick={go(props.onCards)}>
              <Icon name="cards" size={18} /> Flashcards
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The zoom, shown for a moment after it changes. A tap goes back to 100%. */
export function ZoomBadge({ zoom, onReset }: { zoom: number; onReset: () => void }) {
  const [shown, setShown] = useState(false);
  const last = useRef(zoom);
  useEffect(() => {
    if (last.current === zoom) return;
    last.current = zoom;
    setShown(true);
    const timer = window.setTimeout(() => setShown(false), 1600);
    return () => window.clearTimeout(timer);
  }, [zoom]);
  if (!shown) return null;
  return (
    <button className="top-pill zoom-badge" aria-label={`Zoom ${Math.round(zoom * 100)}%. Return to 100%`} onClick={onReset}>
      {Math.round(zoom * 100)}%
    </button>
  );
}

/** The "…" menu of a notebook, with two short pages of its own for appearance and the Pencil. */
export function EditorMenu(props: {
  close: () => void;
  zoom: number;
  onZoom: (direction: -1 | 0 | 1) => void;
  onFind: () => void;
  onRecord: () => void;
  /** Audio pins are switched off (undefined: the notebook has no recordings). */
  pinsHidden: boolean | undefined;
  onPinsHidden: () => void;
  onZoomWindow: () => void;
  /** Missing with two notebooks on the screen. */
  onPresent?: () => void;
  /** Open side by side (missing where it is not possible). */
  onBeside?: () => void;
  /** With two notebooks: this one fills the screen, or both are shown again. */
  solo?: { on: boolean; toggle: () => void };
  onBookmark: () => void;
  /** The page on screen, if it is a template page that can be changed. */
  templatePage: () => Promise<Page | null>;
  onEditTemplate: (page: Page) => void;
  onRename: () => void;
  onPageOptions: () => void;
  pageTheme: 'light' | 'dark' | undefined;
  onPageTheme: (theme: 'light' | 'dark' | undefined) => void;
  invertPdf: boolean;
  onInvertPdf: () => void;
  sideways: boolean;
  onSideways: () => void;
  systemScroll: boolean;
  onSystemScroll: () => void;
  /** undefined where the device cannot do it. */
  fastInk: boolean | undefined;
  onFastInk: () => void;
  hoverPalette: boolean;
  onHoverPalette: () => void;
  diagnostics: boolean;
  onDiagnostics: () => void;
}) {
  const [page, setPage] = useState<'main' | 'look' | 'pencil'>('main');
  const [template, setTemplate] = useState<Page | null>(null);
  useEffect(() => {
    let open = true;
    void props.templatePage().then((p) => open && setTemplate(p));
    return () => void (open = false);
  }, []); // the page on screen does not change while the menu is open
  const then = (run: () => void) => () => {
    props.close();
    run();
  };
  const back = (
    <button className="menu-row menu-back" onClick={() => setPage('main')}>
      <Icon name="chevronLeft" size={18} />
      <span className="menu-row-label">{page === 'look' ? 'Paper and appearance' : 'Pencil and scrolling'}</span>
    </button>
  );
  if (page === 'look') {
    return (
      <>
        {back}
        <MenuSeparator />
        <MenuItem icon="template" label="Paper and size of this page" onClick={then(props.onPageOptions)} />
        <MenuSeparator />
        <MenuLabel>Page appearance</MenuLabel>
        <MenuItem icon="display" label="Match app theme" checked={props.pageTheme === undefined} onClick={then(() => props.onPageTheme(undefined))} />
        <MenuItem icon="sun" label="Light" checked={props.pageTheme === 'light'} onClick={then(() => props.onPageTheme('light'))} />
        <MenuItem icon="moon" label="Night" checked={props.pageTheme === 'dark'} onClick={then(() => props.onPageTheme('dark'))} />
        <MenuItem icon="image" label="Invert PDF pages at night" checked={props.invertPdf} onClick={props.onInvertPdf} />
      </>
    );
  }
  if (page === 'pencil') {
    return (
      <>
        {back}
        <MenuSeparator />
        <MenuItem icon="swap" label="Turn pages sideways" checked={props.sideways} onClick={then(props.onSideways)} />
        <MenuItem icon="tablet" label="Use iPad scrolling" disabled={props.sideways} checked={props.systemScroll} onClick={props.onSystemScroll} />
        {props.fastInk !== undefined && <MenuItem icon="pen" label="High refresh ink (experimental)" checked={props.fastInk} onClick={props.onFastInk} />}
        <MenuItem icon="palette" label="Hover palette" checked={props.hoverPalette} onClick={props.onHoverPalette} />
        <MenuItem icon="info" label="Pencil diagnostics" checked={props.diagnostics} onClick={then(props.onDiagnostics)} />
      </>
    );
  }
  return (
    <>
      <div className="menu-zoom" role="group" aria-label="Zoom">
        <span className="menu-row-label">Zoom</span>
        <button aria-label="Zoom out" onClick={() => props.onZoom(-1)}>
          <Icon name="minus" size={18} />
        </button>
        <button className="menu-zoom-value" aria-label="Return to 100%" onClick={() => props.onZoom(0)}>
          {Math.round(props.zoom * 100)}%
        </button>
        <button aria-label="Zoom in" onClick={() => props.onZoom(1)}>
          <Icon name="plus" size={18} />
        </button>
      </div>
      <MenuSeparator />
      <MenuItem icon="search" label="Search this notebook" onClick={then(props.onFind)} />
      <MenuItem icon="mic" label="Audio recordings" onClick={then(props.onRecord)} />
      {props.pinsHidden !== undefined && <MenuItem icon="eye" label={props.pinsHidden ? 'Show audio pins' : 'Hide audio pins'} onClick={then(props.onPinsHidden)} />}
      <MenuItem icon="zoomIn" label="Zoom writing window" onClick={then(props.onZoomWindow)} />
      {props.onBeside && <MenuItem icon="split" label="Open side by side" onClick={then(props.onBeside)} />}
      {props.solo && <MenuItem icon={props.solo.on ? 'split' : 'expand'} label={props.solo.on ? 'Show both notebooks' : 'Full screen'} onClick={then(props.solo.toggle)} />}
      {props.onPresent && <MenuItem icon="present" label="Present" onClick={then(props.onPresent)} />}
      <MenuSeparator />
      <MenuItem icon="bookmark" label="Bookmark this page" onClick={then(props.onBookmark)} />
      {template && <MenuItem icon="template" label="Edit template" onClick={then(() => props.onEditTemplate(template))} />}
      <MenuItem icon="edit" label="Rename notebook" onClick={then(props.onRename)} />
      <MenuSeparator />
      <MoreRow icon="sun" label="Paper and appearance" onClick={() => setPage('look')} />
      <MoreRow icon="pen" label="Pencil and scrolling" onClick={() => setPage('pencil')} />
    </>
  );
}

function MoreRow(props: { icon: 'sun' | 'pen'; label: string; onClick: () => void }) {
  return (
    <button className="menu-row" onClick={props.onClick}>
      <Icon name={props.icon} size={18} />
      <span className="menu-row-label">{props.label}</span>
      <Icon name="chevronRight" size={16} />
    </button>
  );
}

/** Paper colour behind samples of ink, matching the pages on screen. */
export const samplePaper = () => (inkIsDark() ? '#1c1d21' : '#ffffff');

