import { askConfirm, askPdfPassword, askText, tell } from './ask';
import { leaveDevice } from './leaveDevice';
import { keepOn, placeAt, pull, rest, type Place } from './pager';
import { StickersPanel } from './StickersPanel';
import { addPaperPage, bringFiles, readSaved, savePaperOf } from '../db/savedInk';
import { useLiveQuery } from 'dexie-react-hooks';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { db } from '../db/db';
import { renameItem } from '../db/library';
import { deletePagesWithUndo } from './undo';
import { addPage, copyPagesTo, existingStrokes, keepStrokeChange, setPagePaper, setPageSize, loadPage, notebookPages, pastePages, setPageTemplate } from '../db/pages';
import { pageNow } from '../db/pageTrash';
import { keepVersion, restoreChange } from '../db/versions';
import { VersionsDialog } from './VersionsDialog';
import { appendPdf } from '../pdf/pdf';
import { CopyPageDialog } from './CopyPageDialog';
import { ExportDialog } from './ExportDialog';
import { UnlockNotebook } from './NotebookLockDialogs';
import { isNotebookUnlocked, notebookClosed } from '../security/notebookLock';
import { PageOptions } from './PageOptions';
import { PageSizeDialog } from './PageSizePicker';
import { ShareDialog, ShareMenuItem } from './ShareDialog';
import { RecordingsButton } from './RecordingsPanel';
import { describeSize } from '../model/pageSizes';
import { PageManager } from './PageManager';
import { fastInkSupported } from '../ink/fastCanvas';
import { PINCH, setPinching } from '../ink/zoomPaint';
import { deferPageLayout, isControl, PAGE_ACTION, relayoutPages, type PageAction } from '../ink/InkPage';
import { getClip, setClip } from '../ink/clipboard';
import { readDropped, resolveDropped } from '../ink/images';
import { exportNotebookPdf, exportPagePng, safeFilename, shareOrDownload } from '../export/exporters';
import type { ToolKind } from '../ink/InkPage';
import { PageSlot } from './PageSlot';
import { PAGE_WIDTH, type AddLink, type Page, type Recording, type Stroke } from '../model/types';
import { CAREFUL_SCROLL_MS, hoveredWithin, isPalmSized, likelyPalm, moveSlop, PALM_GUARD_MS, notePen, penActiveWithin, pinchSlop, shouldRestoreView, SwipeGate, touchOwner } from '../ink/penState';
import { diagnostics } from '../ink/diagnostics';
import { sync } from '../sync/instance';
import { hiddenIsOpen } from '../hidden';
import { History } from '../ink/history';
import { flatten } from '../ink/selection';
import { PromptDialog } from './Dialogs';
import { TemplateDialog } from './TemplateDialog';
import { addFormPage, addToForm, closeGaps, deleteFormRow, renameFormRow, rowContent, shareHeadings } from '../ink/formNotebooks';
import { changeHeadings, headingKind, type WantedHeading } from '../ink/formEdit';
import { EditTemplateDialog, isEditableTemplate } from './EditTemplateDialog';
import { ClassWordsDialog } from './ClassWordsDialog';
import { addClassPage, changeClassWords } from '../db/videoClass';
import { isClassPage, readClass, type ClassTexts } from '../ink/videoClass';
import { addKeeper } from '../sync/keep';
import { syncTone, syncSentence } from './AccountButton';
import { useSyncStatus } from '../sync/instance';
import type { EditorTools } from './useEditorTools';
import { placeIn, rememberPlace } from './lastPlace';
import { useEmptySpaceTap, useSlideAwayBar } from './useBarsAutoHide';
import { Icon } from './Icon';
import { EditorMenu, PagesButton, ZoomBadge } from './EditorBar';
import { MenuButton, MenuItem, MenuSeparator } from './Menu';
import { FindPanel } from './FindPanel';
import { ZoomWindow } from './ZoomWindow';
import { addBookmark, ContentsPanel, FlashcardPanel } from './StudyTools';
import { NightPages, useAppIsDark } from './theme';
import { pageIsNight } from '../ink/templates';
import { backPictures } from '../ink/paper';
import { Recordings } from './AudioPins';
import { arePinsHidden, setAudioPlacing, setPinsHidden } from '../ink/recording';
import { FOLLOW_LINK, FORM_ACTION, OpenBeside, type FormAction, type FollowRequest } from '../ink/links';
import { setNotebookSettings } from '../db/library';
import { act } from './useLibrary';
import type { NotebookSettings } from '../model/types';

/** Whiteboard pages grow by this much when ink comes within GROW_MARGIN of an edge (page units). */
const GROW_STEP = 600;
const GROW_MARGIN = 220;

/** Zoom range: 5 % (see a whole notebook at once) to 400 %. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

/** A page's own box, loaded or not. */
const PAGE = '.page-slot > :first-child';
/** Pages in a row that the Pencil stopped half way go on this long after the last writing. */
const ROW_PAUSE_MS = 700;
/** Just under the top of page 1 when the notebook is at its beginning (px from the top). */
const TOP_SPOT = 80;

/** A spot on a page (u, v: 0–1 across it) and where on screen it belongs. */
interface ZoomSpot {
  page: number;
  u: number;
  v: number;
  x: number;
  y: number;
  /** Glide the last bit when the page can't quite get there (pinch), instead of jumping. */
  glide: boolean;
}

/** What the screen can ask of an open notebook. */
export interface SideHandle {
  undo: () => void;
  redo: () => void;
  selectAll: () => void;
  /** Goes to a page, with a Back button to where it was. */
  goTo: (pageId: string) => void;
  /** The divider is being dragged: the pages only stretch along, and are redrawn at the end. */
  resizeStart: () => void;
  resizeMove: () => void;
  resizeEnd: () => void;
}
/** What an open notebook tells the screen. */
export interface SideState {
  /** Where the toolbar goes when this is the only notebook. */
  body: HTMLElement | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Its Back button is shown. */
  back: boolean;
  dark: boolean;
  scale: number;
}
/** One open notebook. With two side by side, the one touched last is active (keys, toolbar, links). */
export interface Side {
  key: string;
  notebookId: string;
  /** Open at this page (e.g. from a search result) instead of where the notebook was left. */
  pageId?: string;
  handle: { current: SideHandle | null };
  isActive: () => boolean;
  activate: () => void;
  onState: (state: SideState) => void;
}

/** How many sides show each notebook: "lock when closed" waits for the last one. */
const openSides = new Map<string, number>();

/**
 * One open notebook: its pages, buttons and panels. The tools and the toolbar belong to the screen
 * around it (NotebookScreen), which shows one notebook or two side by side.
 */
export const NotebookEditor = memo(function NotebookEditor({
  side,
  tools,
  bars,
  split,
  onClose,
  onOpenNotebook,
  onBeside,
  linksBeside,
  besideLabel,
  onOpenBeside,
  solo,
  onSolo,
}: {
  side: Side;
  tools: EditorTools;
  /** Where the toolbar is (as classes for this notebook's area), and hiding the bars by tapping. */
  bars: { classes: string; tapHides: boolean; hidden: boolean; toggle: () => void };
  /** Side by side: is this the left or top one? */
  split: 'first' | 'second' | null;
  /** Back to the library, or close the second side. */
  onClose: () => void;
  /** Follow a link to another notebook. */
  onOpenNotebook: (side: Side, id: string) => void;
  /** Open side by side (missing where it is not possible). */
  onBeside?: () => void;
  /** Links in here open on the other side. */
  linksBeside: boolean;
  /** "Open on the right"; null where a second notebook is not possible. */
  besideLabel: string | null;
  /** Opens a notebook (at a page) next to this one. */
  onOpenBeside: (from: Side, notebookId: string, pageId?: string) => void;
  /** With two notebooks: this one fills the screen for now. */
  solo: boolean;
  onSolo: (side: Side, on: boolean) => void;
}) {
  const { notebookId, pageId: initialPageId } = side;
  const { settings, update, selectTool, requestSelect, openPalette } = tools;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const notebook = useLiveQuery(() => db.items.get(notebookId), [notebookId]);
  // Only the notebook's page list is watched here; each page loads itself (see PageSlot).
  const pageIds = notebook?.kind === 'notebook' ? notebook.pageIds : [];
  const pagesById = useRef(new Map<string, Page>()).current;
  const recordingKey = JSON.stringify(notebook?.kind === 'notebook' ? (notebook.recordings ?? []) : []);
  const recordings = useMemo(() => new Map((JSON.parse(recordingKey) as Recording[]).map((r) => [r.id, r])), [recordingKey]);

  const appDark = useAppIsDark();
  const [zoom, setZoom] = useState(1);
  /** 0 until the scroll area has been measured. */
  const [containerWidth, setContainerWidth] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [, setUnlockTick] = useState(0);
  // Closing a "lock when closed" notebook locks it again.
  const notebookRef = useRef(notebook);
  notebookRef.current = notebook;
  useEffect(() => {
    openSides.set(notebookId, (openSides.get(notebookId) ?? 0) + 1);
    return () => {
      const left = openSides.get(notebookId)! - 1;
      openSides.set(notebookId, left);
      if (!left) notebookClosed(notebookRef.current?.kind === 'notebook' ? notebookRef.current : undefined);
    };
  }, [notebookId]);
  const [pageMenu, setPageMenu] = useState<Page | null>(null);
  const [sizingPage, setSizingPage] = useState<Page | null>(null);
  const [sharing, setSharing] = useState(false);
  /** Page being copied to another notebook (the picker is open). */
  const [copyingPage, setCopyingPage] = useState<Page | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [addingPdf, setAddingPdf] = useState(false);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  // Presentation mode: no bars, laser pointer in hand, page arrows; Exit restores everything.
  const [presenting, setPresenting] = useState<null | { tool: ToolKind }>(null);
  const startPresenting = () => {
    setPresenting({ tool: settings.tool });
    setFindOpen(false);
    setStudyPanel(null);
    selectTool('laser');
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const stopPresenting = () => {
    const previous = presenting?.tool;
    setPresenting(null);
    if (previous) selectTool(previous);
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
  };
  const stepPage = (delta: number) => {
    const current = pageIds.indexOf(visiblePageId() ?? '');
    const next = pageIds[Math.max(0, Math.min(pageIds.length - 1, current + delta))];
    if (next) openPage(next);
  };
  const [studyPanel, setStudyPanel] = useState<null | 'contents' | 'cards' | 'stickers'>(null);
  const [zoomPage, setZoomPage] = useState<string | null>(null);
  const syncStatus = useSyncStatus();
  const [pagesOpen, setPagesOpen] = useState(false);
  const pictureInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  /** The export dialog (with pages picked in the page manager, if any). */
  const [exporting, setExporting] = useState<{ picked?: string[] } | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(diagnostics.enabled);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The scroll area only exists after the notebook has loaded, so effects must re-run when it
  // appears (a plain ref read on mount would be null and gestures would never attach).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScroll = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);
  const pagesWrapRef = useRef<HTMLDivElement>(null);

  // Optional (toolbar settings): a finger tap on empty space hides the top bar and shrinks the
  // tools to the pen button; the next tap, or the pen button, brings them back.
  const barsHidden = bars.hidden;
  const topBarRef = useRef<HTMLElement>(null);
  useEmptySpaceTap(bars.tapHides && !settings.fingerDraws, scrollRef, bars.toggle);
  useSlideAwayBar(barsHidden, topBarRef);

  // Page sizes (small records, no ink). As one string, so saving ink doesn't re-render the editor.
  const sizeKey = useLiveQuery(
    async () =>
      (await db.pages.where('notebookId').equals(notebookId).toArray()).map((p) => `${p.id}:${p.width}:${p.height}`).join('|'),
    [notebookId],
  );
  /** Most pages have dark paper (ink/templates.ts): the pens then show their colours as on such a page. */
  const boards = !!useLiveQuery(async () => {
    const pages = await db.pages.where('notebookId').equals(notebookId).toArray();
    return pages.filter((p) => pageIsNight(p, false)).length * 2 > pages.length;
  }, [notebookId]);
  const pageSizes = useMemo(() => {
    const map = new Map<string, { width: number; height: number }>();
    for (const part of (sizeKey ?? '').split('|')) {
      const [id, w, h] = part.split(':');
      if (id && w && h) map.set(id, { width: Number(w), height: Number(h) });
    }
    return map;
  }, [sizeKey]);
  const widest = Math.max(PAGE_WIDTH, ...pageIds.map((id) => pageSizes.get(id)?.width ?? PAGE_WIDTH));
  const fit = (width: number) => Math.min((width - 32) / widest, 1.6);
  const fitScale = fit(containerWidth || 800);
  const scale = Math.max(0.01, fitScale * zoom);

  // ---- Editing & undo ----------------------------------------------------------------
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const historyRef = useRef<History | null>(null);
  // Pictures that undo can bring back are not cleaned up.
  useEffect(() => addKeeper(() => historyRef.current?.files() ?? []), []);
  const history = (historyRef.current ??= new History(
    {
      apply: async (pageId, added, removedIds) => {
        await keepStrokeChange(db, pageId, added, removedIds);
        sync.syncSoon();
      },
      existing: (pageId, ids) => existingStrokes(db, pageId, ids),
    },
    () => {
      setCanUndo(history.canUndo);
      setCanRedo(history.canRedo);
    },
  ));
  // What cannot be saved stays on the page and is tried again (db/unsaved.ts, SaveWarning).
  const ignore = () => undefined;

  const onChange = useCallback(
    (pageId: string, added: Stroke[], removedIds: string[], together?: string) => {
      void history.change(pageId, added, removedIds, together).catch(ignore);
      if (!added.length || !pagesById.get(pageId)?.grows) return;
      // Whiteboard page: ink near the right or bottom edge makes the page bigger.
      void history
        .run(async () => {
          const page = await db.pages.get(pageId);
          if (!page) return;
          let maxX = 0;
          let maxY = 0;
          for (const st of added)
            for (let i = 0; i < st.points.length; i += 3) {
              maxX = Math.max(maxX, st.points[i]!);
              maxY = Math.max(maxY, st.points[i + 1]!);
            }
          const width = maxX > page.width - GROW_MARGIN ? page.width + GROW_STEP : page.width;
          const height = maxY > page.height - GROW_MARGIN ? page.height + GROW_STEP : page.height;
          if (width !== page.width || height !== page.height) await setPageSize(db, [pageId], { width, height });
        })
        .catch(ignore);
    },
    [history, pagesById],
  );
  /** Makes items part of the page for good (not a step that can be undone). */
  const onFlatten = useCallback(
    (pageId: string, items: Stroke[]) =>
      void history.changeForGood(pageId, flatten(items), items.map((s) => s.id)).catch(ignore),
    [history],
  );
  const undo = useCallback(() => void history.undo().catch(ignore), [history]);
  const redo = useCallback(() => void history.redo().catch(ignore), [history]);

  // ---- Fingers: scroll with momentum, pinch to zoom, two/three-finger tap = undo/redo -------
  // One plain finger is scrolled by the iPad itself (`data-pan="system"`), which stays smooth
  // while the app is busy. Whenever the Pencil hovers, writes or has just lifted, the area goes
  // back to `touch-action: none`, so Safari can never turn a Pencil stroke into a scroll (which
  // cancels or breaks strokes); fingers are then scrolled here, with palm protection. Pinches are
  // always handled here. `touchOwner` decides for each touch.
  const updatePan = useRef<() => void>(() => {});
  useEffect(() => updatePan.current(), [settings.fingerDraws, settings.systemScroll, settings.tool]);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  /** Pages in a row, turned one by one (pager.ts). */
  const sideways = !!settings.sideways;
  const sidewaysRef = useRef(sideways);
  sidewaysRef.current = sideways;
  /** The pages' places in the row; the last one is "Add page". */
  const placesInRow = () => {
    const el = scrollRef.current;
    const wrap = pagesWrapRef.current;
    if (!el || !wrap) return [];
    const zero = el.getBoundingClientRect().left - el.scrollLeft;
    const places = [...wrap.querySelectorAll(':scope > .page-slot')].map((c) => {
      const r = c.getBoundingClientRect();
      return { left: r.left - zero, width: r.width };
    });
    const last = places.at(-1);
    return [...places, { left: last ? last.left + last.width : 0, width: el.clientWidth }];
  };
  /** To the start of a page. */
  const showSlot = (slot: Element | undefined) => slot?.scrollIntoView(sidewaysRef.current ? { block: 'start', inline: 'start' } : { block: 'start' });
  /**
   * The spot that must stay put while zooming (between the fingers, or the middle of the screen
   * for the buttons): which page, where on it (0–1), and where on screen. After re-rendering at
   * the new zoom it's put back exactly there.
   */
  const pendingZoomScroll = useRef<ZoomSpot | null>(null);
  const glideRef = useRef<Animation | null>(null);
  const spotAt = (x: number, y: number, glide: boolean): ZoomSpot | null => {
    let spot: ZoomSpot | null = null;
    let best = Infinity;
    pagesWrapRef.current?.querySelectorAll<HTMLElement>(PAGE).forEach((p, page) => {
      const r = p.getBoundingClientRect();
      const down = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const d = sidewaysRef.current ? Math.max(0, r.left - x, x - r.right) : down;
      if (d >= best) return;
      best = d;
      spot = { page, u: (x - r.left) / r.width, v: (y - r.top) / r.height, x, y, glide };
    });
    return spot;
  };
  /** Drops the pinch's temporary transform and scrolls so the spot is where it was. */
  const restoreSpot = (target: ZoomSpot) => {
    const wrap = pagesWrapRef.current;
    const el = scrollRef.current;
    if (wrap) wrap.style.transform = wrap.style.willChange = '';
    const pageEl = wrap?.querySelectorAll<HTMLElement>(PAGE)[target.page];
    if (!wrap || !el || !pageEl) return;
    const off = () => {
      const r = pageEl.getBoundingClientRect();
      return { x: r.left + target.u * r.width - target.x, y: r.top + target.v * r.height - target.y };
    };
    const d = off();
    el.scrollLeft += d.x;
    el.scrollTop += d.y;
    if (sidewaysRef.current) {
      const place = placesInRow()[target.page];
      if (place) el.scrollLeft = keepOn(place, el.scrollLeft, el.clientWidth);
    }
    // Pulled past an edge, or a page narrower than the screen: glide back instead of jumping.
    const rest = off();
    if (!target.glide || Math.hypot(rest.x, rest.y) < 2) return;
    const glide = wrap.animate([{ transform: `translate(${-rest.x}px, ${-rest.y}px)` }, { transform: 'none' }], {
      duration: 220,
      easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)',
    });
    glideRef.current = glide;
    glide.onfinish = () => el.dispatchEvent(new Event('scroll')); // pages check what is in view
  };
  const restoreSpotRef = useRef(restoreSpot);
  restoreSpotRef.current = restoreSpot;
  /** Zoom buttons: the middle of the screen stays where it is. */
  const zoomTo = (next: number) => {
    const el = scrollRef.current;
    if (!el || Math.abs(next - zoomRef.current) < 1e-6) return;
    const r = el.getBoundingClientRect();
    glideRef.current?.cancel();
    pendingZoomScroll.current = spotAt(r.left + el.clientWidth / 2, r.top + el.clientHeight / 2, false);
    if (pendingZoomScroll.current) deferPageLayout(el);
    setZoom(next);
  };
  useLayoutEffect(() => {
    const target = pendingZoomScroll.current;
    if (!target || !scrollRef.current) return;
    pendingZoomScroll.current = null;
    // Same frame as the re-render at the new zoom: drop the temporary scale and scroll so the
    // same spot of the same page is under the fingers again — no jump, no shake.
    restoreSpotRef.current(target);
    // Pages stretch their picture to the new zoom now, and redraw it sharply one by one.
    relayoutPages(scrollRef.current);
  }, [zoom, containerWidth]);

  // ---- Another size: the divider is dragged, or the iPad turned. What was read stays in view. --
  /** The spot to keep: the middle of the area (which was `height` high), or the top of page 1. */
  const spotToKeep = (el: HTMLElement, height: number) => {
    const r = el.getBoundingClientRect();
    const top = el.scrollTop < 120;
    const spot = spotAt(r.left + el.clientWidth / 2, r.top + (top ? TOP_SPOT : height / 2), true);
    return spot && { spot, top };
  };
  /** That spot, at its place in the area as it is now. */
  const keptSpot = (el: HTMLElement, kept: { spot: ZoomSpot; top: boolean }): ZoomSpot => {
    const r = el.getBoundingClientRect();
    return { ...kept.spot, x: r.left + el.clientWidth / 2, y: r.top + (kept.top ? TOP_SPOT : el.clientHeight / 2) };
  };
  const resizing = useRef<{ kept: { spot: ZoomSpot; top: boolean } | null; width: number; coveredAt: number } | null>(null);
  const resize = {
    start: () => {
      const el = scrollRef.current;
      if (!el) return;
      glideRef.current?.cancel();
      resizing.current = { kept: spotToKeep(el, el.clientHeight), width: el.clientWidth, coveredAt: 0 };
    },
    move: () => {
      const el = scrollRef.current;
      const wrap = pagesWrapRef.current;
      const r = resizing.current;
      if (!el || !wrap || !r?.kept) return;
      setPinching(true);
      const now = performance.now();
      if (now - r.coveredAt > 90) {
        r.coveredAt = now;
        window.dispatchEvent(new CustomEvent(PINCH, { detail: el })); // pages coming into view
      }
      // One above the other: only the height changes, the pages stay as they are.
      if (el.clientWidth === r.width) return;
      const size = `scale(${fit(el.clientWidth) / fitScale})`;
      wrap.style.willChange = 'transform';
      wrap.style.transformOrigin = '0 0';
      wrap.style.transform = size;
      const page = wrap.querySelectorAll<HTMLElement>(PAGE)[r.kept.spot.page]?.getBoundingClientRect();
      if (!page) return;
      const to = keptSpot(el, r.kept);
      wrap.style.transform = `translate(${to.x - page.left - to.u * page.width}px, ${to.y - page.top - to.v * page.height}px) ${size}`;
    },
    end: () => {
      const el = scrollRef.current;
      const r = resizing.current;
      resizing.current = null;
      setPinching(false);
      if (!el || !r?.kept) return;
      const target = keptSpot(el, r.kept);
      if (el.clientWidth === containerWidth) {
        if (pagesWrapRef.current?.style.transform) restoreSpot(target);
        relayoutPages(el);
        return;
      }
      pendingZoomScroll.current = target;
      deferPageLayout(el);
      setContainerWidth(el.clientWidth);
    },
    /** Any other change of size. */
    observed: (heightBefore: number) => {
      const el = scrollRef.current;
      if (!el?.clientWidth || resizing.current || el.clientWidth === containerWidth) return;
      const kept = containerWidth && placed.current ? spotToKeep(el, heightBefore) : null;
      if (kept) {
        pendingZoomScroll.current = { ...keptSpot(el, kept), glide: false };
        deferPageLayout(el);
      }
      setContainerWidth(el.clientWidth);
    },
  };
  const resizeRef = useRef(resize);
  resizeRef.current = resize;
  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    resizeRef.current.observed(el.clientHeight);
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      resizeRef.current.observed(height);
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollEl]);

  // ---- Opens where it was left (this device remembers), or at the page asked for ----
  const placed = useRef(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = scrollEl;
    // The place can only be found once the size of every page is known.
    if (placed.current || !el || !containerWidth || sizeKey === undefined) return;
    setReady(true);
    if (!pageIds.length) return;
    placed.current = true;
    const pages = el.querySelectorAll<HTMLElement>('.page-slot');
    const asked = initialPageId ? pages[pageIds.indexOf(initialPageId)] : undefined;
    const place = initialPageId ? null : placeIn(notebookId, pageIds);
    const page = place && pages[place.index]?.firstElementChild?.getBoundingClientRect();
    if (asked) showSlot(asked);
    else if (place && page) {
      if (sidewaysRef.current) showSlot(pages[place.index]);
      const top = pages[place.index]!.firstElementChild!.getBoundingClientRect().top;
      el.scrollTop += top + place.v * page.height - el.getBoundingClientRect().top - el.clientHeight / 2;
    }
  }, [scrollEl, containerWidth, sizeKey, pageIds.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Between the row and the column: the page being read stays.
  const laidOut = useRef(sideways);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (laidOut.current === sideways) return;
    laidOut.current = sideways;
    const place = placeIn(notebookId, pageIds);
    updatePan.current();
    if (!el || !place) return;
    showSlot(el.querySelectorAll('.page-slot')[place.index]);
    relayoutPages(el);
  }, [sideways]); // eslint-disable-line react-hooks/exhaustive-deps
  const notePlace = () => {
    const el = scrollRef.current;
    if (!el?.isConnected || !placed.current || resizing.current) return;
    const r = el.getBoundingClientRect();
    const spot = spotAt(r.left + el.clientWidth / 2, r.top + el.clientHeight / 2, false);
    const pageId = spot && pageIds[spot.page];
    if (pageId) rememberPlace(notebookId, { pageId, index: spot.page, v: spot.v });
  };
  const notePlaceRef = useRef(notePlace);
  notePlaceRef.current = notePlace;
  // A layout effect: when the notebook closes, its pages are still there to be measured.
  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    let timer = 0;
    const note = () => {
      if (!timer) return;
      window.clearTimeout(timer);
      timer = 0;
      notePlaceRef.current();
    };
    // Only once the pages rest: nothing is measured or stored while they move.
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(note, 300);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', note);
    document.addEventListener('visibilitychange', note);
    return () => {
      note();
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', note);
      document.removeEventListener('visibilitychange', note);
    };
  }, [scrollEl]);
  useEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const fingers = new Map<number, { x: number; y: number }>();
    /** A gesture only starts once the touch has moved `slop` px, so a resting hand moves nothing. */
    let slop = 0;
    /** One of the touches landed beside fresh ink. */
    let nearInk = false;
    let pan: { gate: SwipeGate; moving: boolean; x: number; y: number; t: number; vx: number; vy: number; samples: { x: number; y: number; t: number }[]; row?: Row } | null = null;
    /**
     * Pages in a row: where they are, the page this swipe began on and where it would be without
     * its limits. `along`: up and down only, or sideways and past the page's edge.
     */
    interface Row {
      places: Place[];
      from: number;
      left: number;
      along: 'x' | 'y' | 'both';
    }
    /** The page that is being turned to. */
    let turningTo: { page: number; left: number; top: number | null } | null = null;
    let idle = 0;
    let pinch: {
      moving: boolean;
      /** The fingers also moved apart or together (until then the page only follows them). */
      zooming: boolean;
      startDist: number;
      startZoom: number;
      current: number;
      /** Between the fingers, on screen: where the movement began, and now. */
      fromX: number;
      fromY: number;
      midX: number;
      midY: number;
      origin: string;
    } | null = null;
    let pinchFrame: number | null = null;
    let coveredAt = 0;
    /** Shows the pinch's current size: one cheap style change per drawn frame. */
    const showPinch = () => {
      if (pinchFrame != null) cancelAnimationFrame(pinchFrame);
      pinchFrame = null;
      const wrap = pagesWrapRef.current;
      if (!wrap || !pinch) return;
      wrap.style.transformOrigin = pinch.origin;
      wrap.style.transform = `translate(${pinch.midX - pinch.fromX}px, ${pinch.midY - pinch.fromY}px) scale(${pinch.current / pinch.startZoom})`;
      // Pages coming into view get a rough picture instead of staying blank.
      const now = performance.now();
      if (pinch.moving && now - coveredAt > 90) {
        coveredAt = now;
        window.dispatchEvent(new CustomEvent(PINCH, { detail: el }));
      }
    };
    const dropPinch = () => {
      if (pinchFrame != null) cancelAnimationFrame(pinchFrame);
      pinchFrame = null;
      pinch = null;
      setPinching(false);
      const wrap = pagesWrapRef.current;
      if (wrap) wrap.style.transform = wrap.style.willChange = '';
    };
    let inertia: number | null = null;
    let tap: { fingers: number; start: number; travel: number } | null = null;
    // Where the view was when the current finger gesture began, so a palm that landed just
    // before the Pencil can be undone (it would otherwise zoom or scroll the page).
    let before: { zoom: number; left: number; top: number; at: number } | null = null;

    /** Something other than the iPad handles the touches now on the glass: it must not scroll. */
    let claimed = false;
    /** One of them is moving the selection: no scrolling or pinch until it lifts. */
    let blocked = false;
    /** The iPad is scrolling with the finger now on the glass. */
    let systemPanning = false;
    /** Fingers (not the Pencil) on the glass, and whether a pinch is followed by touch events. */
    let onGlass = 0;
    let adopted = false;
    let panTimer: number | null = null;
    updatePan.current = () => {
      if (panTimer != null) clearTimeout(panTimer);
      panTimer = null;
      // Pages in a row are always moved here, so that one swipe turns exactly one page.
      const on = !sidewaysRef.current && settingsRef.current.systemScroll !== false && (!settingsRef.current.fingerDraws || settingsRef.current.tool === 'hand');
      // Touches beside fresh ink are kept from the iPad one by one (touchOwner), so it can take
      // over again as soon as the Pencil is gone.
      const penNear = penActiveWithin(250) || hoveredWithin(250);
      const want = on && !penNear ? 'system' : 'app';
      if (el.dataset.pan !== want) el.dataset.pan = want;
      if (on && penNear) panTimer = window.setTimeout(() => updatePan.current(), 100);
    };
    updatePan.current();
    /** The Pencil is here: from now on no touch may start the iPad's scrolling. */
    const penNear = () => {
      if (el.dataset.pan !== 'app') el.dataset.pan = 'app';
      if (panTimer == null) panTimer = window.setTimeout(() => updatePan.current(), 100);
    };
    const onSelection = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-handle]')) return true;
      const r = el.querySelector('.selection-box')?.getBoundingClientRect();
      return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    };

    const stopInertia = () => {
      if (inertia != null) cancelAnimationFrame(inertia);
      inertia = null;
    };
    /** Where the Pencil last landed (in the area): the row then rests on the page written on. */
    let penX: number | null = null;
    /**
     * The Pencil landed: the row stays exactly where it is, also half turned. Moved now, the page
     * would leave from under the tip and the ink would land beside it.
     */
    const holdRow = (x: number) => {
      turningTo = null;
      if (!sidewaysRef.current) return;
      penX = x - el.getBoundingClientRect().left;
      onRowScroll();
    };
    /** The row glides to where the swipe leads; up and down it runs on as usual. */
    const turn = (row: Row, vx: number, vy: number) => {
      const view = el.clientWidth;
      const to = rest(row.places, row.from, el.scrollLeft, view, -vx, -vx * 280);
      const [left0, top0] = [el.scrollLeft, el.scrollTop];
      // Another page is read from its top.
      const top = to.page === row.from ? null : 0;
      turningTo = { ...to, top };
      const start = performance.now();
      const time = 300;
      let last = start;
      const step = (now: number) => {
        const k = Math.min(1, (now - start) / time);
        const eased = 1 - (1 - k) ** 3;
        el.scrollLeft = left0 + (to.left - left0) * eased;
        if (top !== null) el.scrollTop = top0 + (top - top0) * eased;
        else {
          const dt = Math.min(34, now - last);
          const at = el.scrollTop;
          el.scrollTop -= vy * dt;
          vy = el.scrollTop === at && Math.abs(vy) * dt >= 1 ? 0 : vy * Math.pow(0.9975, dt);
        }
        last = now;
        if (k === 1) turningTo = null;
        inertia = k < 1 || (top === null && Math.abs(vy) > 0.012) ? requestAnimationFrame(step) : null;
      };
      inertia = requestAnimationFrame(step);
    };
    /** Scrolled by a mouse wheel or trackpad, or stopped by the Pencil: rests on one page after that. */
    const onRowScroll = () => {
      window.clearTimeout(idle);
      if (!sidewaysRef.current) return;
      idle = window.setTimeout(() => {
        // Never while writing: only after a pause.
        if (penActiveWithin(ROW_PAUSE_MS)) return onRowScroll();
        if (inertia != null || pan || pinch || fingers.size || grab !== null || resizing.current || pendingZoomScroll.current) return;
        const places = placesInRow();
        const at = places[penX === null ? placeAt(places, el.scrollLeft, el.clientWidth) : placeAt(places, el.scrollLeft + penX, 0)];
        penX = null;
        if (!at) return;
        const left = keepOn(at, el.scrollLeft, el.clientWidth);
        if (Math.abs(left - el.scrollLeft) >= 1) el.scrollTo({ left, behavior: 'smooth' });
      }, 160);
    };
    el.addEventListener('scroll', onRowScroll, { passive: true });
    const pair = () => [...fingers.values()].slice(0, 2) as [{ x: number; y: number }, { x: number; y: number }];
    const fingerDistance = () => {
      const [a, b] = pair();
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const startPan = () => {
      const first = [...fingers.values()][0];
      const now = performance.now();
      pan = first ? { gate: new SwipeGate(first.x, first.y, now, slop, nearInk), moving: false, x: first.x, y: first.y, t: now, vx: 0, vy: 0, samples: [{ x: first.x, y: first.y, t: now }] } : null;
    };
    const startPinch = () => {
      glideRef.current?.cancel();
      const [a, b] = pair();
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const wrap = pagesWrapRef.current;
      const box = wrap?.getBoundingClientRect();
      pinch = {
        moving: false,
        zooming: false,
        startDist: Math.max(1, fingerDistance()),
        startZoom: zoomRef.current,
        current: zoomRef.current,
        fromX: midX,
        fromY: midY,
        midX,
        midY,
        // The spot between the fingers stays between them.
        origin: box ? `${midX - box.left}px ${midY - box.top}px` : '0 0',
      };
      setPinching(true);
      // Its own layer for the pinch: resizing it is then pure compositing, with no repainting
      // of paper lines, shadows and labels on every frame.
      if (wrap) wrap.style.willChange = 'transform';
      pan = null;
    };
    const endPinch = () => {
      if (!pinch) return;
      const { moving, current, startZoom, midX, midY } = pinch;
      if (!moving) {
        dropPinch();
        return;
      }
      showPinch(); // the final size, in case a frame was still pending
      const spot = spotAt(midX, midY, true);
      if (!spot || Math.abs(current / startZoom - 1) < 0.01) {
        // Only moved, not zoomed: nothing to redraw.
        dropPinch();
        if (spot) restoreSpotRef.current(spot);
        return;
      }
      pinch = null;
      // Keep the spot between the fingers in place after re-rendering sharply at the new zoom.
      // The scale transform stays on until that re-render is laid out (layout effect above).
      pendingZoomScroll.current = spot;
      deferPageLayout(el);
      setPinching(false);
      setZoom(current);
    };

    /** The hand tool: the Pencil or mouse holding the page. Only here does the Pencil move it. */
    let grab: number | null = null;
    let grabbedByPen = false;
    const startGrab = (e: PointerEvent) => {
      stopInertia();
      grab = e.pointerId;
      grabbedByPen = e.pointerType === 'pen';
      const at = { x: e.clientX, y: e.clientY, t: performance.now() };
      pan = { gate: new SwipeGate(at.x, at.y, at.t, 4, false), moving: false, ...at, vx: 0, vy: 0, samples: [at] };
      window.addEventListener('pointermove', onGrabMove);
      window.addEventListener('pointerup', endGrab);
      window.addEventListener('pointercancel', endGrab);
    };
    const onGrabMove = (e: PointerEvent) => {
      if (e.pointerId !== grab) return;
      panTo(e);
      if (pan?.moving) el.classList.add('grabbing');
    };
    const endGrab = (e?: PointerEvent) => {
      if (grab === null || (e && e.pointerId !== grab)) return;
      grab = null;
      // It may lift anywhere, also between two pages.
      if (grabbedByPen) notePen(false);
      el.classList.remove('grabbing');
      window.removeEventListener('pointermove', onGrabMove);
      window.removeEventListener('pointerup', endGrab);
      window.removeEventListener('pointercancel', endGrab);
      if (e) letGo();
      else pan = null;
    };

    /** The Pencil landed, here or on the other side: any finger gesture still going stops. */
    const penLands = (e?: PointerEvent) => {
      penNear();
      // If it was the palm landing just before the Pencil, its small nudge is undone; a finished
      // scroll stays where it is.
      const restore =
        before &&
        shouldRestoreView({
          touching: Math.max(fingers.size, onGlass),
          ageMs: performance.now() - before.at,
          scrolledPx: Math.hypot(el.scrollLeft - before.left, el.scrollTop - before.top),
          zoomed: Math.abs(zoomRef.current - before.zoom) > 0.001,
        });
      fingers.clear();
      adopted = false;
      pan = null;
      stopInertia();
      tap = null;
      if (pinch) dropPinch();
      if (restore && before) {
        el.scrollLeft = before.left;
        el.scrollTop = before.top;
      }
      if (e) holdRow(e.clientX);
      before = null;
    };
    // The Pencil on the other side of a split screen counts here too: the hand may rest on this one.
    const onPenAnywhere = (e: PointerEvent) => {
      if (e.pointerType !== 'pen' || el.contains(e.target as Node)) return;
      if (e.type === 'pointerdown' && (e.target as Element | null)?.closest?.('.pages-scroll')) penLands();
      else penNear();
    };

    const onDown = (e: PointerEvent) => {
      // Touching a menu or slider on the page is not a scroll or the palm.
      if (isControl(e.target)) return;
      const hand = settingsRef.current.tool === 'hand';
      if (hand && e.pointerType === 'mouse' && e.button === 0) startGrab(e);
      if (e.pointerType === 'pen') {
        penLands(e);
        if (hand) startGrab(e);
        return;
      }
      // While writing, touches are the palm: ignore them. Beside fresh ink they may be: those
      // have to make a clear swipe or pinch (SwipeGate).
      if (e.pointerType !== 'touch') return;
      const owner = touchOwner({
        systemScroll: el.dataset.pan === 'system',
        palm: penActiveWithin(0) || isPalmSized(e),
        suspect: likelyPalm(e, CAREFUL_SCROLL_MS),
        onSelection: !settingsRef.current.fingerDraws && onSelection(e),
        others: Math.max(fingers.size, onGlass),
      });
      // Read by the touchstart that follows this event.
      if (owner !== 'system') claimed = true;
      if (owner === 'page') blocked = true;
      if (owner === 'ignore' || blocked || adopted) return;
      stopInertia();
      slop = fingers.size === 0 ? moveSlop(e) : Math.max(slop, moveSlop(e));
      nearInk = likelyPalm(e) || (fingers.size > 0 && nearInk);
      if (fingers.size === 0) before = { zoom: zoomRef.current, left: el.scrollLeft, top: el.scrollTop, at: performance.now() };
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      tap = tap ? { ...tap, fingers: Math.max(tap.fingers, fingers.size) } : { fingers: 1, start: performance.now(), travel: 0 };
      // The hand settling after a line must not undo it (two or three touches at once).
      if (penActiveWithin(PALM_GUARD_MS)) tap = null;
      if (fingers.size === 1) {
        if (owner === 'app') startPan();
      } else if (fingers.size === 2) startPinch();
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'pen') penNear();
      else if (!adopted) moveFinger(e.pointerId, e);
    };
    const moveFinger = (id: number, e: Pick<PointerEvent, 'clientX' | 'clientY' | 'width' | 'height'>) => {
      const prev = fingers.get(id);
      if (!prev) return;
      if (penActiveWithin(0)) {
        fingers.clear();
        pan = null;
        return;
      }
      const p = { x: e.clientX, y: e.clientY };
      fingers.set(id, p);
      if (tap) tap.travel += Math.hypot(p.x - prev.x, p.y - prev.y);

      if (pinch && fingers.size >= 2) {
        const [a, b] = pair();
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        const apart = Math.abs(fingerDistance() - pinch.startDist);
        if (!pinch.moving) {
          if (apart < pinchSlop(nearInk) && Math.hypot(midX - pinch.fromX, midY - pinch.fromY) < slop) return;
          pinch.moving = true;
          // Move from here: no jump. The spot under the fingers is still the one they landed on.
          pinch.fromX = midX;
          pinch.fromY = midY;
        }
        if (!pinch.zooming && apart >= pinchSlop(nearInk)) {
          pinch.zooming = true;
          pinch.startDist = Math.max(1, fingerDistance());
        }
        pinch.midX = midX;
        pinch.midY = midY;
        if (pinch.zooming) pinch.current = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.startZoom * (fingerDistance() / pinch.startDist)));
        // Both fingers report every frame: apply once per frame, not once per finger.
        if (pinchFrame == null) pinchFrame = requestAnimationFrame(showPinch);
      } else if (pan && (pan.moving || !isPalmSized(e))) panTo(e);
    };
    /** The page follows the finger (or, with the hand tool, the Pencil or mouse). */
    const panTo = (e: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
      const p = { x: e.clientX, y: e.clientY };
      if (pan) {
        const now = performance.now();
        if (!pan.moving) {
          if (!pan.gate.opens(p.x, p.y, now)) return;
          let row: Row | undefined;
          if (sidewaysRef.current) {
            const places = placesInRow();
            const from = turningTo?.page ?? placeAt(places, el.scrollLeft, el.clientWidth);
            const wide = (places[from]?.width ?? 0) > el.clientWidth + 1;
            const flat = Math.abs(p.x - pan.x) > Math.abs(p.y - pan.y);
            if (places[from]) row = { places, from, left: el.scrollLeft, along: !flat ? 'y' : wide ? 'both' : 'x' };
          }
          pan = { gate: pan.gate, moving: true, x: p.x, y: p.y, t: now, vx: 0, vy: 0, samples: [{ x: p.x, y: p.y, t: now }], row };
          return;
        }
        const dx = p.x - pan.x;
        const dy = p.y - pan.y;
        if (pan.row) {
          const { places, from, along } = pan.row;
          const wide = places[from]!.width > el.clientWidth + 1;
          pan.row.left -= dx;
          // Up and down: a zoomed page still follows sideways, but is not turned.
          if (along !== 'y') el.scrollLeft = pull(places, from, pan.row.left, el.clientWidth);
          else if (wide) el.scrollLeft = keepOn(places[from]!, pan.row.left, el.clientWidth);
        } else el.scrollLeft -= dx;
        if (pan.row?.along !== 'x') el.scrollTop -= dy;
        pan.x = p.x;
        pan.y = p.y;
        pan.t = now;
        // Release speed = movement over the last ~80 ms (steadier than the last sample alone).
        pan.samples.push({ x: p.x, y: p.y, t: now });
        while (pan.samples.length > 2 && now - pan.samples[0]!.t > 80) pan.samples.shift();
        const first = pan.samples[0]!;
        const span = Math.max(8, now - first.t);
        pan.vx = (p.x - first.x) / span;
        pan.vy = (p.y - first.y) / span;
      }
    };

    /** Let go of the page: it glides on. */
    const letGo = () => {
      if (!pan) return;
      // Momentum, like native scrolling.
      let { vx, vy } = pan;
      const { row } = pan;
      if (performance.now() - pan.t > 60) vx = vy = 0; // finger stopped before lifting
      pan = null;
      if (sidewaysRef.current) {
        // The last finger of a pinch: the pages are about to be laid out at the new zoom, which
        // keeps the spot by itself. Places measured now would lead to another page.
        if (pendingZoomScroll.current) return;
        // A tap that stopped a turn half way: it goes on.
        const places = row?.places ?? placesInRow();
        const from = row?.from ?? turningTo?.page ?? placeAt(places, el.scrollLeft, el.clientWidth);
        if (places[from]) turn(row ?? { places, from, left: el.scrollLeft, along: 'x' }, row?.along === 'y' ? 0 : vx, row?.along === 'x' ? 0 : vy);
        return;
      }
      // Like iPad scrolling: glide out with a gentle, steady slow-down.
      const max = 6; // px per ms
      vx = Math.max(-max, Math.min(max, vx));
      vy = Math.max(-max, Math.min(max, vy));
      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min(34, now - last);
        last = now;
        const beforeLeft = el.scrollLeft;
        const beforeTop = el.scrollTop;
        el.scrollLeft -= vx * dt;
        el.scrollTop -= vy * dt;
        // Hit the top / bottom: stop instead of pushing against the edge.
        if (el.scrollTop === beforeTop) vy = 0;
        if (el.scrollLeft === beforeLeft) vx = 0;
        const decay = Math.pow(0.9975, dt);
        vx *= decay;
        vy *= decay;
        inertia = Math.hypot(vx, vy) > 0.012 ? requestAnimationFrame(step) : null;
      };
      if (Math.hypot(vx, vy) > 0.04) inertia = requestAnimationFrame(step);
    };
    const onUp = (e: PointerEvent) => {
      if (adopted || !fingers.has(e.pointerId)) return;
      if (e.type === 'pointercancel') {
        // The iPad took this finger over to scroll.
        systemPanning = true;
        tap = null;
      }
      fingers.delete(e.pointerId);
      if (pinch && fingers.size < 2) {
        endPinch();
        if (fingers.size === 1) startPan();
      } else if (fingers.size === 0 && pan) letGo();
      if (fingers.size === 0 && tap) {
        if (tap.travel < 12 && performance.now() - tap.start < 300) {
          if (tap.fingers === 2) undo();
          else if (tap.fingers === 3) redo();
        }
        tap = null;
      }
    };

    // iPadOS Scribble (Pencil handwriting-to-text) holds back Pencil touches in web pages while
    // it decides whether you're writing into a text field. That delay is why the Pencil felt
    // laggier than a finger. Claiming the touch (preventDefault) opts this area out of Scribble.
    const claimTouch = (e: TouchEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('button, input, select, textarea, a, label')) return;
      const stylus = [...e.changedTouches].some(isStylus);
      if (stylus && e.type === 'touchstart' && !e.cancelable) holdStill();
      if ((stylus || claimed || target instanceof HTMLCanvasElement) && e.cancelable) e.preventDefault();
    };
    const isStylus = (t: Touch) => (t as Touch & { touchType?: string }).touchType === 'stylus';
    const fingerTouches = (e: TouchEvent) => [...e.touches].filter((t) => !isStylus(t));
    /**
     * The Pencil landed while the page was still gliding: Safari then no longer asks before
     * scrolling with it. Scrolling is switched off until the Pencil lifts, so it still only writes.
     */
    let held = false;
    const holdStill = () => {
      held = true;
      el.style.overflow = 'hidden';
    };
    const onTouchStart = (e: TouchEvent) => {
      claimTouch(e);
      const touches = fingerTouches(e);
      onGlass = touches.length;
      adoptPinch(touches);
    };
    /**
     * Two fingers while the iPad is already scrolling: their pointer events have ended, so the
     * pinch is followed through touch events instead.
     */
    const adoptPinch = (touches: Touch[]) => {
      if (touches.length !== 2 || !systemPanning || adopted || blocked || penActiveWithin(0)) return;
      fingers.clear();
      for (const t of touches) fingers.set(t.identifier, { x: t.clientX, y: t.clientY });
      adopted = claimed = true;
      pan = tap = null;
      slop = 8;
      nearInk = false;
      startPinch();
    };
    const onTouchMove = (e: TouchEvent) => {
      claimTouch(e);
      if (!adopted) adoptPinch(fingerTouches(e));
      if (!adopted) return;
      for (const t of [...e.changedTouches]) moveFinger(t.identifier, { clientX: t.clientX, clientY: t.clientY, width: 1, height: 1 });
    };
    const onTouchEnd = (e: TouchEvent) => {
      onGlass = fingerTouches(e).length;
      if (adopted && onGlass < 2) {
        if (pinch) endPinch();
        fingers.clear();
      }
      if (onGlass === 0) adopted = claimed = blocked = systemPanning = false;
      if (held && ![...e.touches].some(isStylus)) {
        held = false;
        el.style.overflow = '';
      }
    };
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    window.addEventListener('pointerdown', onPenAnywhere, true);
    window.addEventListener('pointermove', onPenAnywhere, true);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    return () => {
      stopInertia();
      endGrab();
      if (pinchFrame != null) cancelAnimationFrame(pinchFrame);
      setPinching(false);
      window.removeEventListener('pointerdown', onPenAnywhere, true);
      window.removeEventListener('pointermove', onPenAnywhere, true);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      if (panTimer != null) clearTimeout(panTimer);
      el.removeEventListener('scroll', onRowScroll);
      window.clearTimeout(idle);
      el.style.overflow = '';
    };
  }, [undo, redo, scrollEl]);

  /** The page mostly on screen. */
  const visiblePageId = () => {
    const el = scrollRef.current;
    const slots = el ? [...el.querySelectorAll<HTMLElement>('.page-slot')] : [];
    if (!el || !slots.length) return pageIds[0];
    const box = el.getBoundingClientRect();
    const middle = sideways ? box.left + el.clientWidth / 2 : box.top + el.clientHeight / 2;
    let best = 0;
    slots.forEach((slot, i) => {
      const r = slot.getBoundingClientRect();
      if ((sideways ? r.left : r.top) <= middle) best = i;
    });
    return pageIds[Math.min(best, pageIds.length - 1)];
  };
  const pageAction = (detail: Omit<PageAction, 'pageId' | 'scroller'>) => {
    const pageId = visiblePageId();
    if (pageId) window.dispatchEvent(new CustomEvent<PageAction>(PAGE_ACTION, { detail: { ...detail, pageId, scroller: scrollRef.current } }));
  };
  const pageActionRef = useRef(pageAction);
  pageActionRef.current = pageAction;

  // Paste from the keyboard (⌘V) or the iPad's paste menu: pictures from other apps, or
  // Noteboard's own copied ink, onto the page on screen.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!side.isActive() || target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      const dropped = readDropped(e.clipboardData);
      if (!dropped.files.length && !dropped.urls.length && getClip()?.kind !== 'ink') return;
      e.preventDefault();
      if (!dropped.files.length && dropped.urls.length) {
        void resolveDropped(dropped).then((files) => files.length && pageActionRef.current({ action: 'paste', files }));
        return;
      }
      pageActionRef.current({ action: 'paste', files: dropped.files });
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [side]);

  // ---- Links: follow them, with a Back button to where you were ----
  const [backStack, setBackStack] = useState<{ top: number; left: number }[]>([]);
  const followRef = useRef<(r: FollowRequest, beside?: boolean) => void>(() => {});
  // ---- Templates: pages added to the notebook open as soon as they are in the list ----
  const [templatesOpen, setTemplatesOpen] = useState(false);
  /** "+ Add type / topic / chapter" was tapped: asks for its name. */
  const [naming, setNaming] = useState<{ link: AddLink; pageId: string; aside: boolean } | null>(null);
  const [openWhenReady, setOpenWhenReady] = useState<string | null>(null);
  const adding = useRef(false);
  const goWhenReady = (pageId: string) => {
    const el = scrollRef.current;
    if (el) setBackStack((s) => [...s.slice(-19), { top: el.scrollTop, left: el.scrollLeft }]);
    setOpenWhenReady(pageId);
  };
  useEffect(() => {
    if (!openWhenReady || !pageIds.includes(openWhenReady)) return;
    setOpenWhenReady(null);
    openPage(openWhenReady);
  }, [openWhenReady, pageIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const addFromLink = async (link: AddLink, pageId: string, aside: boolean, name?: string) => {
    if (adding.current) return; // a double tap adds one
    adding.current = true;
    try {
      const added = await addToForm(db, pageId, link, name);
      sync.syncSoon();
      if (added === 'full') setNotice(link.what === 'problem' ? 'This list is full. Add another type for more problems.' : 'This page is full.');
      else if (added && aside) onOpenBeside(side, notebookId, added.pageId);
      else if (added) goWhenReady(added.pageId);
    } catch {
      setNotice('The page could not be added. Please try again.');
    } finally {
      adding.current = false;
    }
  };
  followRef.current = (request: FollowRequest, beside?: boolean) => {
    const aside = besideLabel !== null && (linksBeside || !!beside);
    if (request.kind === 'url') {
      window.open(request.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (request.kind === 'notebook') {
      if (aside) onOpenBeside(side, request.notebookId);
      else onOpenNotebook(side, request.notebookId);
      return;
    }
    if (request.kind === 'add') {
      const { pageId, ...link } = request;
      if (!pageId) return;
      if (link.what === 'page' || link.what === 'problem') void addFromLink(link, pageId, aside);
      else setNaming({ link, pageId, aside });
      return;
    }
    void (async () => {
      let target = request.kind === 'page' ? request.pageId : undefined;
      if (request.kind === 'pdfPage') {
        const pages = await db.pages.where('notebookId').equals(notebookId).toArray();
        target = pages.find((p) => p.background?.fileId === request.fileId && p.background.pageIndex === request.pageIndex)?.id;
      }
      // A page that was deleted and put back has a new id.
      target = target && pageNow(pageIds, target);
      if (!target) {
        setNotice('That page is no longer in this notebook');
        return;
      }
      if (aside) {
        onOpenBeside(side, notebookId, target);
        return;
      }
      const el = scrollRef.current;
      if (el) setBackStack((s) => [...s.slice(-19), { top: el.scrollTop, left: el.scrollLeft }]);
      openPage(target);
    })();
  };
  useEffect(() => {
    const on = (e: Event) => {
      const { beside, ...request } = (e as CustomEvent<FollowRequest & { beside: boolean }>).detail;
      if (side.isActive()) followRef.current(request as FollowRequest, beside);
    };
    window.addEventListener(FOLLOW_LINK, on);
    return () => window.removeEventListener(FOLLOW_LINK, on);
  }, [side]);
  // ---- Earlier versions of a page ----
  const [versionsOf, setVersionsOf] = useState<string | null>(null);
  const restoreVersion = async (version: Page) => {
    const now = await loadPage(db, version.id);
    if (!now) return;
    await keepVersion(db, now);
    const change = restoreChange(now, version);
    if (change.added.length || change.removedIds.length) await history.change(version.id, change.added, change.removedIds);
    const { width, height, template, paper } = version;
    if (now.width !== width || now.height !== height || now.template !== template || now.paper !== paper) {
      await db.pages.update(version.id, { width, height, template, paper, updatedAt: Date.now(), dirty: 1 });
    }
    sync.syncSoon();
    setNotice('The earlier version was restored.');
  };
  // ---- Templates: rename or delete a row, change the headings ----
  const [editingTemplate, setEditingTemplate] = useState<Page | null>(null);
  const [editingClass, setEditingClass] = useState<{ page: Page; texts: ClassTexts } | null>(null);
  const editTemplate = (page: Page) => {
    if (!isClassPage(page.strokes)) return setEditingTemplate(page);
    void notebookPages(db, notebookId).then((all) => setEditingClass({ page, texts: readClass(all.map((p) => p.strokes)) }));
  };
  const [renamingRow, setRenamingRow] = useState<{ pageId: string; index: number; name: string } | null>(null);
  const templateEdit = (job: () => Promise<unknown>) =>
    void history
      .run(job)
      .then(() => sync.syncSoon())
      .catch(() => setNotice('The template could not be changed. Please try again.'));
  /** Rows move with the writing in them, so older undo steps of that page no longer fit. */
  const moveFormRows = (pageId: string, job: () => Promise<unknown>) =>
    templateEdit(async () => {
      await job();
      history.forgetPages([pageId]);
    });
  const onFormAction = async ({ action, pageId, index }: FormAction) => {
    if (action === 'edit') {
      const page = await loadPage(db, pageId);
      if (page) editTemplate(page);
      return;
    }
    const content = await rowContent(db, pageId, index);
    if (!content) return;
    const { row, pages, written, unknown, later } = content;
    if (action === 'rename') {
      setRenamingRow({ pageId, index, name: row.name });
      return;
    }
    const what = row.kind === 'exam' ? `“${row.name}”` : row.name ? `${row.title.replace(/^./, (c) => c.toLowerCase())}, “${row.name}”` : row.title.replace(/^./, (c) => c.toLowerCase());
    const details = [
      pages ? `${pages} page${pages === 1 ? '' : 's'} will be deleted.` : '',
      written ? `${written === pages ? (pages === 1 ? 'It has' : 'All of them have') : `${written} of them ${written === 1 ? 'has' : 'have'}`} writing on ${written === 1 ? 'it' : 'them'}.` : pages && !unknown ? `There is no writing on ${pages === 1 ? 'it' : 'them'}.` : '',
      unknown ? `${unknown} of them ${unknown === 1 ? 'is' : 'are'} not on this device yet and may have writing.` : '',
      row.ink.length ? 'Your writing in this row will be deleted as well.' : '',
      later ? `The ${{ chapter: 'chapters', topic: 'topics', exam: 'topics', type: 'types', problem: 'problems' }[row.kind]} after it will move up${row.kind === 'exam' ? '' : ' and get new numbers'}.` : '',
      pages || row.ink.length || later ? 'This cannot be undone.' : '',
    ].filter(Boolean);
    if (await askConfirm(`Delete ${what}?`, { text: details.join(' '), action: 'Delete', danger: true })) moveFormRows(pageId, () => deleteFormRow(db, pageId, index));
  };
  const onFormActionRef = useRef(onFormAction);
  onFormActionRef.current = onFormAction;
  useEffect(() => {
    const on = (e: Event) => side.isActive() && void onFormActionRef.current((e as CustomEvent<FormAction>).detail);
    window.addEventListener(FORM_ACTION, on);
    return () => window.removeEventListener(FORM_ACTION, on);
  }, [side]);
  const saveHeadings = async (pageId: string, headings: WantedHeading[], everywhere: boolean) => {
    const page = await loadPage(db, pageId); // as it is now
    const kind = page && headingKind(page.strokes);
    if (!page || !kind) return;
    const change = changeHeadings(page.strokes, kind, headings);
    if (change.added.length || change.removedIds.length) void history.change(pageId, change.added, change.removedIds);
    const full = (n: number) => `There was no free space for a heading on ${n === 1 ? 'one page' : `${n} pages`}.`;
    if (change.skipped) setNotice(full(1));
    if (everywhere)
      templateEdit(async () => {
        const n = (await shareHeadings(db, page.notebookId, kind.key, change.headings, pageId)) + (change.skipped ? 1 : 0);
        setNotice(n ? full(n) : 'The headings were changed on all pages of this kind.');
      });
  };
  const goBack = () => {
    const spot = backStack[backStack.length - 1];
    setBackStack((s) => s.slice(0, -1));
    if (spot) scrollRef.current?.scrollTo(spot);
  };

  const openPage = (pageId: string) => {
    setPagesOpen(false);
    requestAnimationFrame(() => {
      const index = pageIds.indexOf(pageId);
      const slot = scrollRef.current?.querySelectorAll<HTMLElement>('.page-slot')[index];
      showSlot(slot);
    });
  };

  // Night mode: the notebook's own choice, or follow the app's appearance.
  const pageTheme = notebook?.kind === 'notebook' ? notebook.pageTheme : undefined;
  const darkPages = pageTheme ? pageTheme === 'dark' : appDark;

  side.handle.current = { undo, redo, selectAll: () => pageAction({ action: 'selectAll', files: [] }), goTo: goWhenReady, resizeStart: resize.start, resizeMove: resize.move, resizeEnd: resize.end };
  const [body, setBody] = useState<HTMLElement | null>(null);
  const backShown = backStack.length > 0;
  useLayoutEffect(() => side.onState({ body, canUndo, canRedo, back: backShown, dark: darkPages || boards, scale }), [side, body, canUndo, canRedo, backShown, darkPages, boards, scale]);

  if (notebook === undefined) return <div className="loading">Loading…</div>;
  if (!notebook || notebook.kind !== 'notebook' || notebook.deleted) {
    return (
      <div className="empty">
        This notebook is no longer available. <button onClick={onClose}>Back to library</button>
      </div>
    );
  }
  // Locked notebook: ask for its passcode before showing anything.
  if (!isNotebookUnlocked(notebook)) {
    return <UnlockNotebook notebook={notebook} inline onUnlocked={() => setUnlockTick((n) => n + 1)} onCancel={onClose} />;
  }

  const clip = getClip();
  const copiedPages = clip?.kind === 'pages' ? clip.pages : [];
  const setPageLook = (patch: NotebookSettings) => void act(() => setNotebookSettings(db, notebook.id, patch));

  const exportPdf = async () => {
    await shareOrDownload(await exportNotebookPdf(notebook, await notebookPages(db, notebook.id)), `${safeFilename(notebook.name)}.pdf`);
  };

  const exportVisiblePagePng = async () => {
    const pageId = visiblePageId();
    const index = Math.max(0, pageIds.indexOf(pageId ?? ''));
    const page = pageId ? await loadPage(db, pageId) : undefined;
    if (page) await shareOrDownload(await exportPagePng(page), `${safeFilename(notebook.name)} p${index + 1}.png`);
  };

  /** Scrolls so that a spot of a page is a third of the way down the screen. */
  const showSpot = (pageId: string, y: number) => {
    const el = scrollRef.current;
    const slot = el?.querySelectorAll<HTMLElement>('.page-slot')[pageIds.indexOf(pageId)];
    if (slot && sideways) showSlot(slot);
    if (slot && el) el.scrollTop += slot.getBoundingClientRect().top - el.getBoundingClientRect().top + y * scale - el.clientHeight / 3;
  };

  // A side is narrower than the screen, so it goes by its own width.
  const narrow = split && containerWidth ? (containerWidth < 470 ? ' side-narrow side-tiny' : containerWidth < 700 ? ' side-narrow' : '') : '';
  return (
    <NightPages.Provider value={darkPages}>
    <OpenBeside.Provider value={besideLabel}>
    <Recordings.Provider value={recordings}>
    <div className={`editor${presenting ? ' presenting' : ''}${narrow}`} style={split ? ({ '--side-width': `${containerWidth}px` } as CSSProperties) : undefined}>
      {presenting && (
        <div className="present-bar" role="toolbar" aria-label="Presentation">
          <button className="header-icon" aria-label="Previous page" onClick={() => stepPage(-1)}>
            <Icon name="chevronUp" size={20} />
          </button>
          <button className="header-icon" aria-label="Next page" onClick={() => stepPage(1)}>
            <Icon name="chevronDown" size={20} />
          </button>
          <button
            className={`header-icon${settings.tool === 'laser' ? ' on' : ''}`}
            aria-label={settings.tool === 'laser' ? 'Laser pointer (on)' : 'Laser pointer'}
            onClick={() => selectTool(settings.tool === 'laser' ? presenting.tool : 'laser')}
          >
            <Icon name="present" size={20} />
          </button>
          <button className="present-exit" onClick={stopPresenting}>
            Exit
          </button>
        </div>
      )}
      {/* Small groups floating over the pages: the bar itself lets touches through. */}
      <header className="editor-top" ref={topBarRef}>
        <div className="top-group top-left">
          {split === 'second' ? (
            <button className="top-pill top-button" onClick={onClose} aria-label="Close this side" title="Close this side">
              <Icon name="close" size={22} />
            </button>
          ) : (
            <button className="top-pill top-button" onClick={onClose} aria-label="Back to library" title="Library">
              <Icon name="chevronLeft" size={24} />
            </button>
          )}
          <PagesButton
            name={notebook.name}
            pageIds={pageIds}
            scroller={scrollEl}
            ready={ready}
            currentPageId={visiblePageId}
            onOpenPage={openPage}
            onAllPages={() => setPagesOpen(true)}
            onContents={() => { setFindOpen(false); setStudyPanel('contents'); }}
            onCards={() => { setFindOpen(false); setStudyPanel('cards'); }}
          >
            {syncTone(syncStatus) !== 'off' && <span className={`sync-dot tone-${syncTone(syncStatus)}`} title={syncSentence(syncStatus, 0)} />}
          </PagesButton>
        </div>
        <div className="top-group">
          {solo && (
            <button className="top-pill top-button" onClick={() => onSolo(side, false)} aria-label="Show both notebooks" title="Show both notebooks">
              <Icon name="split" size={22} />
            </button>
          )}
          <RecordingsButton notebook={notebook} host={body?.parentElement ?? null} open={recordingsOpen} onOpenChange={setRecordingsOpen} isActive={side.isActive} onNotice={setNotice} onShow={showSpot} onChange={onChange} />
          <div className="top-pill">
            <button className="top-button" aria-label="Undo" title="Undo" disabled={!canUndo} onClick={undo}>
              <Icon name="undo" size={23} />
            </button>
            <button className="top-button" aria-label="Redo" title="Redo" disabled={!canRedo} onClick={redo}>
              <Icon name="redo" size={23} />
            </button>
          </div>
          <div className="top-pill">
            <MenuButton
              className="top-button"
              label="Add"
              width={270}
              menu={(close) => (
                <>
                  <MenuItem icon="plus" label="Blank page at the end" onClick={() => { close(); void addPage(db, notebook.id).then(() => sync.syncSoon()); }} />
                  <MenuItem icon="template" label="Page from template" onClick={() => { close(); setTemplatesOpen(true); }} />
                  <MenuItem icon="image" label="Picture" onClick={() => { close(); pictureInputRef.current?.click(); }} />
                  <MenuItem icon="sticker" label="Sticker" onClick={() => { close(); setFindOpen(false); setStudyPanel('stickers'); }} />
                  <MenuItem icon="mic" label="Audio" onClick={() => { close(); setAudioPlacing({ notebookId: notebook.id, host: body?.parentElement ?? null }); }} />
                  <MenuItem icon="fileImport" label={addingPdf ? 'Adding PDF…' : 'PDF pages at the end'} disabled={addingPdf} onClick={() => { close(); pdfInputRef.current?.click(); }} />
                  <MenuItem
                    icon="board"
                    label="Whiteboard page at the end"
                    onClick={() => {
                      close();
                      void addPage(db, notebook.id, undefined, true)
                        .then(async (added) => {
                          if (added) await db.pages.update(added.id, { width: 1600, height: 1600, template: 'dotted', grows: true, updatedAt: Date.now(), dirty: 1 });
                          sync.syncSoon();
                          setNotice('Whiteboard page added. It grows as you write near its edges.');
                        });
                    }}
                  />
                </>
              )}
            >
              <Icon name="plus" size={24} />
            </MenuButton>
            <MenuButton
              className="top-button"
              label="Share and export"
              width={270}
              menu={(close) => (
                <>
                  <MenuItem icon="download" label="Export as PDF" onClick={() => { close(); void exportPdf(); }} />
                  <MenuItem icon="pages" label="Export selected pages" onClick={() => { close(); setExporting({}); }} />
                  <MenuItem icon="image" label="Export current page as image" onClick={() => { close(); void exportVisiblePagePng(); }} />
                  {!hiddenIsOpen() && <MenuSeparator />}
                  {!hiddenIsOpen() && <ShareMenuItem itemId={notebook.id} onClick={() => { close(); setSharing(true); }} />}
                </>
              )}
            >
              <Icon name="share" size={23} />
            </MenuButton>
            <MenuButton
              className="top-button"
              label="More"
              width={290}
              menu={(close) => (
                <EditorMenu
                  close={close}
                  zoom={zoom}
                  onZoom={(d) => zoomTo(d === 0 ? 1 : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomRef.current * (d > 0 ? 1.25 : 0.8))))}
                  onFind={() => setFindOpen(true)}
                  onRecord={() => setRecordingsOpen(true)}
                  pinsHidden={recordings.size ? arePinsHidden() : undefined}
                  onPinsHidden={() => setPinsHidden(!arePinsHidden())}
                  onZoomWindow={() => setZoomPage((z) => (z ? null : visiblePageId() ?? null))}
                  onPresent={split ? undefined : startPresenting}
                  onBeside={onBeside}
                  solo={split ? { on: solo, toggle: () => onSolo(side, !solo) } : undefined}
                  onBookmark={() => addBookmark(notebook, visiblePageId())}
                  templatePage={async () => {
                    const id = visiblePageId();
                    const page = id ? await loadPage(db, id) : undefined;
                    return page && isEditableTemplate(page) ? page : null;
                  }}
                  onEditTemplate={editTemplate}
                  onRename={() => setRenaming(true)}
                  onPageOptions={() => {
                    const id = visiblePageId();
                    if (id) void loadPage(db, id).then((p) => p && setPageMenu(p));
                  }}
                  pageTheme={notebook.pageTheme}
                  onPageTheme={(pageTheme) => setPageLook({ pageTheme })}
                  invertPdf={!!notebook.invertPdf}
                  onInvertPdf={() => setPageLook({ invertPdf: notebook.invertPdf ? undefined : true })}
                  sideways={sideways}
                  onSideways={() => {
                    notePlaceRef.current();
                    update({ sideways: !sideways || undefined });
                  }}
                  systemScroll={settings.systemScroll !== false}
                  onSystemScroll={() => update({ systemScroll: settings.systemScroll === false })}
                  fastInk={fastInkSupported() ? !!settings.fastInk : undefined}
                  onFastInk={() => update({ fastInk: !settings.fastInk })}
                  hoverPalette={settings.hoverPalette}
                  onHoverPalette={() => update({ hoverPalette: !settings.hoverPalette })}
                  diagnostics={showDiagnostics}
                  onDiagnostics={() => {
                    diagnostics.enabled = !diagnostics.enabled;
                    setShowDiagnostics(diagnostics.enabled);
                  }}
                />
              )}
            >
              <Icon name="more" size={24} />
            </MenuButton>
          </div>
          <ZoomBadge zoom={zoom} onReset={() => zoomTo(1)} />
        </div>
        <input
          ref={pdfInputRef}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setAddingPdf(true);
            void appendPdf(db, notebook.id, file, askPdfPassword)
              .then((count) => {
                if (!count) return;
                sync.syncSoon();
                setNotice(`Added ${count} page${count === 1 ? '' : 's'} from ${file.name}`);
                // Show the first new page.
                requestAnimationFrame(() => {
                  const el = scrollRef.current;
                  if (el && !sideways) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
                  if (el && sideways) showSlot([...el.querySelectorAll('.page-slot')].at(-count));
                });
              })
              .catch(() => tell('This PDF could not be opened.'))
              .finally(() => setAddingPdf(false));
          }}
        />
        <input
          ref={pictureInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) pageAction({ action: 'insertPictures', files });
          }}
        />
      </header>

      {/* With one notebook the toolbar is placed in here (NotebookScreen). */}
      <div className={`editor-body ${bars.classes}`} ref={setBody}>
      <div
        className={`pages-scroll${settings.tool === 'hand' ? ' hand' : ''}`}
        ref={attachScroll}
        // Pictures dropped beside or between pages go onto the page on screen.
        onDragEnter={(e) => e.preventDefault()}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const dropped = readDropped(e.dataTransfer);
          void resolveDropped(dropped).then((files) => {
            if (files.length) pageAction({ action: 'insertPictures', files });
          });
        }}
      >
        <div className={`pages${sideways ? ' sideways' : ''}`} ref={pagesWrapRef} style={{ ...(ready ? {} : { visibility: 'hidden' }), ...(sideways && ({ '--view': `${containerWidth}px` } as CSSProperties)) }}>
          {pageIds.map((pageId, index) => (
            <PageSlot
              key={pageId}
              pageId={pageId}
              index={index}
              total={pageIds.length}
              scale={scale}
              settings={settings}
              scroller={scrollEl}
              onChange={onChange}
              onFlatten={onFlatten}
              onHoverHold={openPalette}
              onRequestSelect={requestSelect}
              onPageMenu={setPageMenu}
              registry={pagesById}
              size={pageSizes.get(pageId)}
              dark={darkPages}
              invertPdf={darkPages && !!notebook.invertPdf}
            />
          ))}
          <button
            className="add-page"
            onClick={() => {
              void addPage(db, notebook.id).then(() => sync.syncSoon());
            }}
          >
            <Icon name="plus" size={18} /> Add page
          </button>
        </div>
      </div>
      </div>
      {zoomPage && pageIds.includes(zoomPage) && (
        <ZoomWindow pageId={zoomPage} settings={settings} dark={darkPages} scroller={scrollEl} onCommit={(id, strokes) => onChange(id, strokes, [])} onClose={() => setZoomPage(null)} />
      )}

      {templatesOpen && (
        <TemplateDialog
          title="Page from template"
          hint="The page is added after the one on the screen."
          onPage={async (id) => {
            const added = await addFormPage(db, notebook.id, id, visiblePageId());
            sync.syncSoon();
            if (added) goWhenReady(added);
          }}
          onPaper={async (paper) => {
            const added = await addPaperPage(db, notebook.id, paper, visiblePageId());
            sync.syncSoon();
            if (added) goWhenReady(added);
            else tell('This paper is not on this device yet. Please try again after the next sync.');
          }}
          onClassPage={async (type, design) => {
            const added = await addClassPage(db, notebook.id, type, visiblePageId(), design);
            sync.syncSoon();
            if (added) goWhenReady(added);
          }}
          onClose={() => setTemplatesOpen(false)}
        />
      )}
      {naming && (
        <PromptDialog
          title={{ type: 'New type of problem', topic: 'New topic', chapter: 'New chapter' }[naming.link.what as 'type' | 'topic' | 'chapter']}
          confirmLabel="Add"
          onConfirm={(name) => void addFromLink(naming.link, naming.pageId, naming.aside, name)}
          onClose={() => setNaming(null)}
        />
      )}

      {editingClass && (
        <ClassWordsDialog page={editingClass.page} texts={editingClass.texts} onSave={(texts, words) => templateEdit(() => changeClassWords(db, editingClass.page.id, texts, words))} onClose={() => setEditingClass(null)} />
      )}
      {editingTemplate && (
        <EditTemplateDialog
          page={editingTemplate}
          onSave={(headings, everywhere) => void saveHeadings(editingTemplate.id, headings, everywhere)}
          onRow={(action) => void onFormAction(action)}
          onCloseGaps={() => moveFormRows(editingTemplate.id, () => closeGaps(db, editingTemplate.id))}
          onClose={() => setEditingTemplate(null)}
        />
      )}
      {renamingRow && (
        <PromptDialog
          title={renamingRow.name ? 'Rename' : 'Add name'}
          initial={renamingRow.name}
          confirmLabel="Save"
          onConfirm={(name) => templateEdit(() => renameFormRow(db, renamingRow.pageId, renamingRow.index, name))}
          onClose={() => setRenamingRow(null)}
        />
      )}

      {renaming && (
        <PromptDialog
          title="Rename notebook"
          initial={notebook.name}
          confirmLabel="Rename"
          onConfirm={(name) => void renameItem(db, notebook.id, name).then(() => sync.syncSoon())}
          onClose={() => setRenaming(false)}
        />
      )}

      {studyPanel === 'contents' && !findOpen && (
        <ContentsPanel notebook={notebook} currentPageId={visiblePageId} onOpenPage={openPage} onClose={() => setStudyPanel(null)} />
      )}
      {studyPanel === 'stickers' && !findOpen && (
        <StickersPanel
          onPlace={(sticker) =>
            void act(async () => {
              const content = await readSaved(sticker);
              if (!content) return tell('This sticker is not on this device yet. Please try again after the next sync.');
              await bringFiles(sticker, db);
              pageAction({ action: 'insertInk', files: [], content });
            })
          }
          onClose={() => setStudyPanel(null)}
        />
      )}
      {studyPanel === 'cards' && !findOpen && (
        <FlashcardPanel
          notebook={notebook}
          onShowCard={showSpot}
          onClose={() => {
            setStudyPanel(null);
          }}
        />
      )}
      {findOpen && <FindPanel notebookId={notebook.id} pageIds={pageIds} scroller={scrollEl} onOpenPage={openPage} onClose={() => setFindOpen(false)} />}
      {showDiagnostics && <DiagnosticsOverlay />}
      {sharing && <ShareDialog item={notebook} onClose={() => setSharing(false)} />}
      {backStack.length > 0 && (
        <button className="link-back" aria-label="Back" onClick={goBack}>
          <Icon name="chevronLeft" size={18} /> <span>Back</span>
        </button>
      )}

      {pagesOpen && (
        <PageManager
          notebookId={notebook.id}
          pageIds={pageIds}
          onOpenPage={openPage}
          onExport={(ids) => {
            setPagesOpen(false);
            setExporting({ picked: ids });
          }}
          onClose={() => setPagesOpen(false)}
        />
      )}

      {exporting && (
        <ExportDialog
          notebook={notebook}
          pageIds={pageIds}
          currentIndex={Math.max(0, pageIds.indexOf(visiblePageId() ?? ''))}
          picked={exporting.picked}
          onPickPages={() => {
            setExporting(null);
            setPagesOpen(true);
          }}
          onClose={() => setExporting(null)}
        />
      )}

      {sizingPage && (
        <PageSizeDialog
          current={sizingPage}
          isPdfPage={!!sizingPage.background}
          onApply={(size, all, scaleContent) => {
            void (async () => {
              const ids = all ? pageIds : [sizingPage.id];
              const n = await history.run(() => setPageSize(db, ids, size, scaleContent));
              if (scaleContent) history.forgetPages(ids);
              // New pages added after this continue with the new size.
              if (all) await setNotebookSettings(db, notebook.id, { pageSize: size });
              sync.syncSoon();
              setNotice(n ? `Changed ${n} page${n === 1 ? '' : 's'} to ${describeSize(size)}` : 'Nothing to change');
            })();
          }}
          onClose={() => setSizingPage(null)}
        />
      )}

      {copyingPage && (
        <CopyPageDialog
          currentNotebookId={notebook.id}
          onClose={() => setCopyingPage(null)}
          onCopy={(target) => {
            void copyPagesTo(db, [copyingPage.id], target).then((ids) => {
              sync.syncSoon();
              setNotice(ids.length ? (target === notebook.id ? 'Page copied to the end of this notebook' : 'Page copied') : 'Could not copy the page');
            });
          }}
        />
      )}

      {versionsOf && (
        <VersionsDialog pageId={versionsOf} onRestore={(v) => void restoreVersion(v).catch(() => setNotice('The version could not be restored.'))} onClose={() => setVersionsOf(null)} />
      )}

      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}

      {pageMenu && (
        <PageOptions
          page={pageMenu}
          index={pageIds.indexOf(pageMenu.id)}
          total={pageIds.length}
          onPaper={(t) => void setPageTemplate(db, pageMenu.id, t).then(() => sync.syncSoon())}
          onColor={(c) => {
            const { id } = pageMenu;
            void act(async () => {
              const page = await loadPage(db, id); // as it is now
              const pictures = page ? backPictures(page) : [];
              if (pictures.length) await history.change(id, [], pictures);
              await setPagePaper(db, id, c);
            });
          }}
          onSize={() => setSizingPage(pageMenu)}
          onEditTemplate={isEditableTemplate(pageMenu) ? () => editTemplate(pageMenu) : undefined}
          onInsert={() => void addPage(db, notebook.id, pageMenu.id).then(() => sync.syncSoon())}
          onCopy={() =>
            void loadPage(db, pageMenu.id).then((full) => {
              if (full) setClip({ kind: 'pages', pages: [full] });
              setNotice('Page copied. Paste it from Pages in any notebook.');
            })
          }
          copied={copiedPages.length}
          onPaste={() =>
            void pastePages(db, copiedPages, notebook.id, pageIds.indexOf(pageMenu.id) + 1).then((ids) => {
              sync.syncSoon();
              setNotice(`Pasted ${ids.length} page${ids.length === 1 ? '' : 's'}`);
            })
          }
          onCopyTo={() => setCopyingPage(pageMenu)}
          onAllPages={() => setPagesOpen(true)}
          onVersions={() => setVersionsOf(pageMenu.id)}
          onSavePaper={
            hiddenIsOpen()
              ? undefined
              : () => {
                  const { id } = pageMenu;
                  void (async () => {
                    if (!(await leaveDevice(notebook.id))) return;
                    const name = await askText('Name of the paper', 'My paper', 'Save');
                    if (!name) return;
                    await act(() => savePaperOf(db, id, name.slice(0, 60)));
                    setNotice('Saved. Find it in “Page from template” and in “New notebook”.');
                  })();
                }
          }
          onDelete={() =>
            void deletePagesWithUndo(notebook.id, [pageMenu.id]).then(() => sync.syncSoon())
          }
          onClose={() => setPageMenu(null)}
        />
      )}
    </div>
    </Recordings.Provider>
    </OpenBeside.Provider>
    </NightPages.Provider>
  );
});

function DiagnosticsOverlay() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);
  const d = diagnostics;
  const yes = (v: boolean) => (v ? 'yes' : 'NO');
  return (
    <div className="diagnostics" aria-hidden="true">
      {[
        `input        ${d.pointerType}   pressure ${d.pressure}`,
        `samples/s    ${d.samplesPerSecond}   (events/s ${d.eventsPerSecond})`,
        `coalesced    ${yes(d.coalescedSupported)}   predicted ${yes(d.predictedSupported)}`,
        `redraws      ${d.drawsPerSecond}/s`,
        `draw frame   ${d.frameMs} ms   input→draw ${d.inputToDrawMs} ms`,
        `canvas       ${(d.canvasPixels / 1e6).toFixed(1)} MP   dpr ${d.devicePixelRatio}`,
        `cancelled    ${d.cancels}`,
        `hover        ${d.hover}`,
        `tilt         ${d.tilt}`,
        `roll/twist   ${d.twist}`,
      ].join('\n')}
    </div>
  );
}

