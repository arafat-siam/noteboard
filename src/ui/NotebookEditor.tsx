import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { db } from '../db/db';
import { renameItem } from '../db/library';
import { addPage, applyStrokeChange, copyPagesTo, existingStrokes, setPageSize, deletePage, loadPage, notebookPages, pastePages, setPageTemplate } from '../db/pages';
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
import type { ToolKind, ToolSettings } from '../ink/InkPage';
import { PageSlot } from './PageSlot';
import { PAGE_WIDTH, type AddLink, type Page, type Stroke } from '../model/types';
import { onPencilGesture } from '../pencil/bridge';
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
import { addKeeper } from '../sync/keep';
import { syncTone, syncSentence } from './AccountButton';
import { useSyncStatus } from '../sync/instance';
import { QuickPalette } from './QuickPalette';
import { ToolPalette, usePaletteLayout } from './ToolPalette';
import { useEmptySpaceTap, useSlideAwayBar } from './useBarsAutoHide';
import { activePresetId, readPresets, setActivePresetId, updatePreset, usePresets, writePresets } from '../ink/presets';
import { toolbarOf } from '../ink/toolbar';
import { CustomizeToolbar } from './CustomizeToolbar';
import { Icon } from './Icon';
import { EditorMenu, PagesButton, ZoomBadge } from './EditorBar';
import { MenuButton, MenuItem, MenuSeparator } from './Menu';
import { FindPanel } from './FindPanel';
import { ZoomWindow } from './ZoomWindow';
import { addBookmark, ContentsPanel, FlashcardPanel } from './StudyTools';
import { useAppIsDark } from './theme';
import { GuideOverlay, toggleGuide } from './GuideOverlay';
import { FOLLOW_LINK, FORM_ACTION, type FormAction, type FollowRequest } from '../ink/links';
import { getGuide, onGuideChange, setGuide } from '../ink/guides';
import { setInkDark } from '../ink/inkTheme';
import { setNotebookSettings } from '../db/library';
import { act } from './useLibrary';
import type { NotebookSettings } from '../model/types';
import { DEFAULT_POINTER, DEFAULT_SHAPE, DEFAULT_SLOTS, DEFAULT_TAPE, DEFAULT_TEXT, PEN_COLORS, type PenSlot } from '../ink/palette';
import { isBrushKind } from '../ink/brushes';
import { newId as makeId } from '../model/types';

/** Whiteboard pages grow by this much when ink comes within GROW_MARGIN of an edge (page units). */
const GROW_STEP = 600;
const GROW_MARGIN = 220;

/** Zoom range: 5 % (see a whole notebook at once) to 400 %. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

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


/** Puts a pen from the tray in hand: the drawing fields mirror the chosen slot. */
function withSlot(s: ToolSettings, id: string): ToolSettings {
  const slot = s.slots.find((x) => x.id === id) ?? s.slots[0];
  if (!slot) return s;
  return slot.kind === 'pen'
    ? { ...s, activeSlot: slot.id, tool: 'pen', color: slot.color, penSize: slot.size, penBrush: isBrushKind(slot.brush) ? slot.brush : 'fountain', penStyle: slot.penStyle, penDash: slot.dash }
    : { ...s, activeSlot: slot.id, tool: 'highlighter', highlighterColor: slot.color, highlighterSize: slot.size, highlighterStyle: slot.penStyle };
}

const ALL_TOOLS: ToolKind[] = ['pen', 'highlighter', 'eraser', 'lasso', 'laser', 'text', 'shape', 'tape'];
/**
 * Tools kept in hand across launches (pens are restored from their slot). Never the hand: the
 * Pencil would seem not to write.
 */
const STICKY_TOOLS: ToolKind[] = ['eraser', 'lasso', 'laser', 'text', 'shape', 'tape'];

const DEFAULT_SETTINGS: ToolSettings = withSlot(
  {
    tool: 'pen',
    color: PEN_COLORS[0]!,
    highlighterColor: '#ffe14d',
    penSize: 2.5,
    highlighterSize: 20,
    eraserSize: 18,
    penBrush: 'fountain',
    eraserMode: 'stroke',
    shapeSnap: true,
    fingerDraws: false,
    hoverPalette: true,
    slots: DEFAULT_SLOTS,
    activeSlot: DEFAULT_SLOTS[0]!.id,
    text: DEFAULT_TEXT,
    shape: DEFAULT_SHAPE,
    tape: DEFAULT_TAPE,
    pointer: DEFAULT_POINTER,
  },
  DEFAULT_SLOTS[0]!.id,
);

function loadSettings(): ToolSettings {
  try {
    const saved = JSON.parse(localStorage.getItem('noteboard.tools') ?? '{}') as Partial<ToolSettings>;
    const merged: ToolSettings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      // Settings saved by older versions lack the newer tools: fill in their defaults.
      text: { ...DEFAULT_TEXT, ...saved.text },
      shape: { ...DEFAULT_SHAPE, ...saved.shape },
      tape: { ...DEFAULT_TAPE, ...saved.tape },
      pointer: { ...DEFAULT_POINTER, ...saved.pointer },
    };
    if (!Array.isArray(saved.slots) || !saved.slots.length) merged.slots = DEFAULT_SLOTS;
    if (!ALL_TOOLS.includes(merged.tool)) merged.tool = 'pen';
    // Keep using the eraser/lasso/… if that was in hand; otherwise restore the pen in hand.
    return STICKY_TOOLS.includes(merged.tool)
      ? { ...withSlot(merged, merged.activeSlot), tool: merged.tool }
      : withSlot(merged, merged.activeSlot);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function NotebookEditor({
  notebookId,
  initialPageId,
  onClose,
  onOpenNotebook,
}: {
  notebookId: string;
  /** Open at this page (e.g. from a search result). */
  initialPageId?: string;
  onClose: () => void;
  /** Follow a link to another notebook. */
  onOpenNotebook?: (id: string) => void;
}) {
  const notebook = useLiveQuery(() => db.items.get(notebookId), [notebookId]);
  // Only the notebook's page list is watched here; each page loads itself (see PageSlot).
  const pageIds = notebook?.kind === 'notebook' ? notebook.pageIds : [];
  const pagesById = useRef(new Map<string, Page>()).current;

  const [settings, setSettings] = useState<ToolSettings>(loadSettings);
  const [paletteLayout, setPaletteLayout] = usePaletteLayout();
  const appDark = useAppIsDark();
  const [guideKind, setGuideKind] = useState(() => getGuide()?.kind ?? null);
  useEffect(() => onGuideChange(() => setGuideKind(getGuide()?.kind ?? null)), []);
  // The ruler is put away when leaving the notebook.
  useEffect(() => () => setGuide(null), []);
  // Leaving the editor: thumbnails and exports elsewhere draw in normal colours again.
  useEffect(() => () => void setInkDark(false), []);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const previousTool = useRef<ToolKind>('pen');
  const [zoom, setZoom] = useState(1);
  const [containerWidth, setContainerWidth] = useState(800);
  const [renaming, setRenaming] = useState(false);
  const [, setUnlockTick] = useState(0);
  // Closing a "lock when closed" notebook locks it again.
  const notebookRef = useRef(notebook);
  notebookRef.current = notebook;
  useEffect(() => () => notebookClosed(notebookRef.current?.kind === 'notebook' ? notebookRef.current : undefined), []);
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
    setSettings((s) => ({ ...s, tool: 'laser' }));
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
  const [studyPanel, setStudyPanel] = useState<null | 'contents' | 'cards'>(null);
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
  const [palette, setPalette] = useState<{ x: number; y: number } | null>(null);
  const openPalette = useCallback((x: number, y: number) => setPalette({ x, y }), []);
  const closePalette = useCallback(() => setPalette(null), []);
  const requestSelect = useCallback(() => setSettings((s) => (s.tool === 'lasso' ? s : { ...s, tool: 'lasso' })), []);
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
  const tapHidesBars = !!paletteLayout.tapHidesBars;
  const [barsHiddenState, setBarsHidden] = useState(false);
  const barsHidden = tapHidesBars && barsHiddenState;
  const topBarRef = useRef<HTMLElement>(null);
  useEmptySpaceTap(tapHidesBars && !settings.fingerDraws, scrollRef, () => setBarsHidden((h) => !h));
  useSlideAwayBar(barsHidden, topBarRef);

  useEffect(() => {
    try {
      localStorage.setItem('noteboard.tools', JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  // ---- Toolbar presets: the pens in the tray belong to the preset in hand -------------------
  const presetState = usePresets();
  const [presetId, setPresetId] = useState<string | null>(activePresetId);
  /** Slots this device last saved into the preset (so our own write isn't applied back). */
  const lastPresetWrite = useRef<string | null>(null);
  const creatingPreset = useRef(false);
  const [presetDialog, setPresetDialog] = useState<null | { kind: 'new' } | { kind: 'rename'; id: string }>(null);
  const applySlots = (slots: PenSlot[]) =>
    setSettings((s) => withSlot({ ...s, slots }, slots.some((x) => x.id === s.activeSlot) ? s.activeSlot : slots[0]!.id));
  useEffect(() => {
    if (!presetState) return;
    if (!presetState.presets.length) {
      // First run: the current tray becomes the "Default" preset (once, while the save lands).
      if (creatingPreset.current) return;
      creatingPreset.current = true;
      const id = makeId();
      const now = Date.now();
      lastPresetWrite.current = JSON.stringify(settings.slots);
      void writePresets({ ...presetState, presets: [{ id, name: 'Default', slots: settings.slots, updatedAt: now }], defaultId: id, defaultAt: now }).then(() => sync.syncSoon());
      setActivePresetId(id);
      setPresetId(id);
      return;
    }
    const current =
      presetState.presets.find((x) => x.id === presetId) ??
      presetState.presets.find((x) => x.id === presetState.defaultId) ??
      presetState.presets[0]!;
    if (current.id !== presetId) {
      setActivePresetId(current.id);
      setPresetId(current.id);
    }
    // Changed on another device (or switched): put its pens in the tray.
    const incoming = JSON.stringify(current.slots);
    if (incoming !== lastPresetWrite.current && incoming !== JSON.stringify(settings.slots) && current.slots.length) {
      lastPresetWrite.current = incoming;
      applySlots(current.slots);
    } else if (incoming === JSON.stringify(settings.slots)) lastPresetWrite.current = incoming; // known: not news when another part of the preset changes
  }, [presetState, presetId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pens edited in the tray are saved into the preset in hand.
  useEffect(() => {
    if (!presetState || !presetId) return;
    const json = JSON.stringify(settings.slots);
    const current = presetState.presets.find((x) => x.id === presetId);
    if (!current || JSON.stringify(current.slots) === json) return;
    const timer = window.setTimeout(() => {
      lastPresetWrite.current = json;
      void updatePreset(presetId, { slots: settings.slots }).then(() => sync.syncSoon());
    }, 800);
    return () => window.clearTimeout(timer);
  }, [settings.slots, presetId]); // eslint-disable-line react-hooks/exhaustive-deps
  const presetActions = {
    switchTo: (id: string) => {
      const target = presetState?.presets.find((x) => x.id === id);
      if (!target) return;
      lastPresetWrite.current = JSON.stringify(target.slots);
      setActivePresetId(id);
      setPresetId(id);
      applySlots(target.slots);
    },
    create: () => setPresetDialog({ kind: 'new' }),
    rename: (id: string) => setPresetDialog({ kind: 'rename', id }),
    setDefault: (id: string) =>
      void readPresets()
        .then((st) => writePresets({ ...st, defaultId: id, defaultAt: Date.now() }))
        .then(() => sync.syncSoon()),
    remove: (id: string) => {
      const target = presetState?.presets.find((x) => x.id === id);
      if (!target || (presetState?.presets.length ?? 0) <= 1) return;
      if (!confirm(`Delete the preset “${target.name}”? The pens in it will be removed from this toolbar preset.`)) return;
      void readPresets()
        .then((st) => {
          const presets = st.presets.filter((x) => x.id !== id);
          return writePresets({ ...st, presets, deletedIds: [...st.deletedIds, id], defaultId: st.defaultId === id ? presets[0]!.id : st.defaultId, defaultAt: st.defaultId === id ? Date.now() : st.defaultAt });
        })
        .then(() => sync.syncSoon());
    },
  };

  const preset = presetState?.presets.find((x) => x.id === presetId);
  const [customizing, setCustomizing] = useState(false);

  const update = (patch: Partial<ToolSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const selectTool = useCallback((tool: ToolKind) => {
    if (tool === 'pen' || tool === 'highlighter') {
      setSettings((s) => withSlot(s, s.slots.find((x) => x.kind === tool)?.id ?? s.activeSlot));
      return;
    }
    setSettings((s) => ({ ...s, tool }));
  }, []);
  const selectSlot = useCallback((id: string) => setSettings((s) => withSlot(s, id)), []);
  const updateSlot = useCallback(
    (patch: Partial<PenSlot>) =>
      setSettings((s) => withSlot({ ...s, slots: s.slots.map((x) => (x.id === s.activeSlot ? { ...x, ...patch } : x)) }, s.activeSlot)),
    [],
  );
  const addSlot = useCallback(() => {
    // A new pen starts as a copy of the one in hand, ready for a different colour or size.
    const id = makeId();
    setSettings((s) => {
      const base = s.slots.find((x) => x.id === s.activeSlot) ?? DEFAULT_SLOTS[0]!;
      const index = s.slots.findIndex((x) => x.id === base.id);
      const slots = [...s.slots];
      slots.splice(index + 1, 0, { ...base, id });
      return withSlot({ ...s, slots }, id);
    });
  }, []);
  /** Drag to reorder: the tray (and the hover palette) use this order; it's saved in the preset. */
  const moveSlot = useCallback((id: string, toIndex: number) => {
    setSettings((s) => {
      const from = s.slots.findIndex((x) => x.id === id);
      if (from < 0) return s;
      const slots = [...s.slots];
      const [moved] = slots.splice(from, 1);
      slots.splice(Math.max(0, Math.min(slots.length, toIndex)), 0, moved!);
      return { ...s, slots };
    });
  }, []);
  const removeSlot = useCallback((id: string) => {
    setSettings((s) => {
      if (s.slots.length <= 1) return s;
      const index = s.slots.findIndex((x) => x.id === id);
      const slots = s.slots.filter((x) => x.id !== id);
      const next = slots[Math.max(0, index - 1)]!;
      return withSlot({ ...s, slots }, next.id);
    });
  }, []);

  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    setContainerWidth(el.clientWidth || 800);
    const observer = new ResizeObserver(([entry]) => setContainerWidth(entry?.contentRect.width ?? 800));
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollEl]);

  // Page sizes (small records, no ink). As one string, so saving ink doesn't re-render the editor.
  const sizeKey = useLiveQuery(
    async () =>
      (await db.pages.where('notebookId').equals(notebookId).toArray()).map((p) => `${p.id}:${p.width}:${p.height}`).join('|'),
    [notebookId],
  );
  const pageSizes = useMemo(() => {
    const map = new Map<string, { width: number; height: number }>();
    for (const part of (sizeKey ?? '').split('|')) {
      const [id, w, h] = part.split(':');
      if (id && w && h) map.set(id, { width: Number(w), height: Number(h) });
    }
    return map;
  }, [sizeKey]);
  const widest = Math.max(PAGE_WIDTH, ...pageIds.map((id) => pageSizes.get(id)?.width ?? PAGE_WIDTH));
  const fitScale = Math.min((containerWidth - 32) / widest, 1.6);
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
        await applyStrokeChange(db, pageId, added, removedIds);
        sync.syncSoon();
      },
      existing: (pageId, ids) => existingStrokes(db, pageId, ids),
    },
    () => {
      setCanUndo(history.canUndo);
      setCanRedo(history.canRedo);
    },
  ));
  // A failed save is reported by the history itself, and the page is read again (onLocalEdit).
  const ignore = () => undefined;

  const onChange = useCallback(
    (pageId: string, added: Stroke[], removedIds: string[]) => {
      void history.change(pageId, added, removedIds).catch(ignore);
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

  // ---- Keyboard, Pencil gestures --------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing into a text box, field or menu is not a shortcut.
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (!mod) {
        const map: Record<string, ToolKind> = { p: 'pen', h: 'highlighter', e: 'eraser', l: 'lasso', k: 'laser', t: 'text', s: 'shape', a: 'tape', g: 'hand' };
        const tool = map[e.key.toLowerCase()];
        if (tool) selectTool(tool);
      }
    };
    window.addEventListener('keydown', onKey);
    // Pencil gestures forwarded by the Noteboard Shell app (web pages can't receive them).
    const offPencil = onPencilGesture(({ gesture, point }) => {
      if (gesture === 'doubleTap') {
        // Like Apple Notes: double-tap flips between the current tool and the eraser.
        const current = settingsRef.current.tool;
        if (current === 'eraser') {
          if (previousTool.current === 'lasso' || previousTool.current === 'hand') selectTool(previousTool.current);
          else selectSlot(settingsRef.current.activeSlot);
        } else {
          previousTool.current = current;
          selectTool('eraser');
        }
      } else {
        // Squeeze (Pencil Pro): open the quick palette right under the Pencil tip.
        setPalette(point ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 });
      }
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      offPencil();
    };
  }, [undo, redo, selectTool, selectSlot]);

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
    pagesWrapRef.current?.querySelectorAll<HTMLElement>('.ink-page').forEach((p, page) => {
      const r = p.getBoundingClientRect();
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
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
    const pageEl = wrap?.querySelectorAll<HTMLElement>('.ink-page')[target.page];
    if (!wrap || !el || !pageEl) return;
    const off = () => {
      const r = pageEl.getBoundingClientRect();
      return { x: r.left + target.u * r.width - target.x, y: r.top + target.v * r.height - target.y };
    };
    const d = off();
    el.scrollLeft += d.x;
    el.scrollTop += d.y;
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
    if (pendingZoomScroll.current) deferPageLayout();
    setZoom(next);
  };
  useLayoutEffect(() => {
    const target = pendingZoomScroll.current;
    if (!target) return;
    pendingZoomScroll.current = null;
    // Same frame as the re-render at the new zoom: drop the temporary scale and scroll so the
    // same spot of the same page is under the fingers again — no jump, no shake.
    restoreSpotRef.current(target);
    // Pages stretch their picture to the new zoom now, and redraw it sharply one by one.
    relayoutPages();
  }, [zoom]);
  useEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const fingers = new Map<number, { x: number; y: number }>();
    /** A gesture only starts once the touch has moved `slop` px, so a resting hand moves nothing. */
    let slop = 0;
    /** One of the touches landed beside fresh ink. */
    let nearInk = false;
    let pan: { gate: SwipeGate; moving: boolean; x: number; y: number; t: number; vx: number; vy: number; samples: { x: number; y: number; t: number }[] } | null = null;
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
        window.dispatchEvent(new Event(PINCH));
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
      const on = settingsRef.current.systemScroll !== false && (!settingsRef.current.fingerDraws || settingsRef.current.tool === 'hand');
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
      deferPageLayout();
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

    const onDown = (e: PointerEvent) => {
      // Touching a menu or slider on the page is not a scroll or the palm.
      if (isControl(e.target)) return;
      const hand = settingsRef.current.tool === 'hand';
      if (hand && e.pointerType === 'mouse' && e.button === 0) startGrab(e);
      if (e.pointerType === 'pen') {
        penNear();
        // The Pencil wins: any finger gesture still going stops. If it was the palm landing just
        // before the Pencil, its small nudge is undone; a finished scroll stays where it is.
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
        before = null;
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
          pan = { gate: pan.gate, moving: true, x: p.x, y: p.y, t: now, vx: 0, vy: 0, samples: [{ x: p.x, y: p.y, t: now }] };
          return;
        }
        const dx = p.x - pan.x;
        const dy = p.y - pan.y;
        el.scrollLeft -= dx;
        el.scrollTop -= dy;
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
      if (performance.now() - pan.t > 60) vx = vy = 0; // finger stopped before lifting
      pan = null;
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
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    return () => {
      stopInertia();
      endGrab();
      if (pinchFrame != null) cancelAnimationFrame(pinchFrame);
      setPinching(false);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      if (panTimer != null) clearTimeout(panTimer);
      el.style.overflow = '';
    };
  }, [undo, redo, scrollEl]);

  /** The page mostly on screen. */
  const visiblePageId = () => {
    const el = scrollRef.current;
    const slots = el ? [...el.querySelectorAll<HTMLElement>('.page-slot')] : [];
    if (!el || !slots.length) return pageIds[0];
    const middle = el.getBoundingClientRect().top + el.clientHeight / 2;
    let best = 0;
    slots.forEach((slot, i) => {
      if (slot.getBoundingClientRect().top <= middle) best = i;
    });
    return pageIds[Math.min(best, pageIds.length - 1)];
  };
  const pageAction = (detail: Omit<PageAction, 'pageId'>) => {
    const pageId = visiblePageId();
    if (pageId) window.dispatchEvent(new CustomEvent<PageAction>(PAGE_ACTION, { detail: { ...detail, pageId } }));
  };
  const pageActionRef = useRef(pageAction);
  pageActionRef.current = pageAction;

  // Paste from the keyboard (⌘V) or the iPad's paste menu: pictures from other apps, or
  // Noteboard's own copied ink, onto the page on screen.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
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
  }, []);

  // ---- Links: follow them, with a Back button to where you were ----
  const [backStack, setBackStack] = useState<number[]>([]);
  const followRef = useRef<(r: FollowRequest) => void>(() => {});
  // ---- Templates: pages added to the notebook open as soon as they are in the list ----
  const [templatesOpen, setTemplatesOpen] = useState(false);
  /** "+ Add type / topic / chapter" was tapped: asks for its name. */
  const [naming, setNaming] = useState<{ link: AddLink; pageId: string } | null>(null);
  const [openWhenReady, setOpenWhenReady] = useState<string | null>(null);
  const adding = useRef(false);
  const goWhenReady = (pageId: string) => {
    const el = scrollRef.current;
    if (el) setBackStack((s) => [...s.slice(-19), el.scrollTop]);
    setOpenWhenReady(pageId);
  };
  useEffect(() => {
    if (!openWhenReady || !pageIds.includes(openWhenReady)) return;
    setOpenWhenReady(null);
    openPage(openWhenReady);
  }, [openWhenReady, pageIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const addFromLink = async (link: AddLink, pageId: string, name?: string) => {
    if (adding.current) return; // a double tap adds one
    adding.current = true;
    try {
      const added = await addToForm(db, pageId, link, name);
      sync.syncSoon();
      if (added === 'full') setNotice(link.what === 'problem' ? 'This list is full. Add another type for more problems.' : 'This page is full.');
      else if (added) goWhenReady(added.pageId);
    } catch {
      setNotice('The page could not be added. Please try again.');
    } finally {
      adding.current = false;
    }
  };
  followRef.current = (request: FollowRequest) => {
    if (request.kind === 'url') {
      window.open(request.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (request.kind === 'notebook') {
      onOpenNotebook?.(request.notebookId);
      return;
    }
    if (request.kind === 'add') {
      const { pageId, ...link } = request;
      if (!pageId) return;
      if (link.what === 'page' || link.what === 'problem') void addFromLink(link, pageId);
      else setNaming({ link, pageId });
      return;
    }
    void (async () => {
      let target = request.kind === 'page' ? request.pageId : undefined;
      if (request.kind === 'pdfPage') {
        const pages = await db.pages.where('notebookId').equals(notebookId).toArray();
        target = pages.find((p) => p.background?.fileId === request.fileId && p.background.pageIndex === request.pageIndex)?.id;
      }
      if (!target || !pageIds.includes(target)) {
        setNotice('That page is no longer in this notebook');
        return;
      }
      const el = scrollRef.current;
      if (el) setBackStack((s) => [...s.slice(-19), el.scrollTop]);
      openPage(target);
    })();
  };
  useEffect(() => {
    const on = (e: Event) => followRef.current((e as CustomEvent<FollowRequest>).detail);
    window.addEventListener(FOLLOW_LINK, on);
    return () => window.removeEventListener(FOLLOW_LINK, on);
  }, []);
  // ---- Templates: rename or delete a row, change the headings ----
  const [editingTemplate, setEditingTemplate] = useState<Page | null>(null);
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
      if (page) setEditingTemplate(page);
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
    if (confirm(`Delete ${what}?${details.length ? `\n\n${details.join(' ')}` : ''}`)) moveFormRows(pageId, () => deleteFormRow(db, pageId, index));
  };
  const onFormActionRef = useRef(onFormAction);
  onFormActionRef.current = onFormAction;
  useEffect(() => {
    const on = (e: Event) => void onFormActionRef.current((e as CustomEvent<FormAction>).detail);
    window.addEventListener(FORM_ACTION, on);
    return () => window.removeEventListener(FORM_ACTION, on);
  }, []);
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
    const top = backStack[backStack.length - 1];
    setBackStack((s) => s.slice(0, -1));
    if (top !== undefined && scrollRef.current) scrollRef.current.scrollTop = top;
  };

  // Opened from a search result: go to that page once the pages are laid out.
  const openedAt = useRef(false);
  useEffect(() => {
    if (openedAt.current || !initialPageId || !pageIds.includes(initialPageId)) return;
    openedAt.current = true;
    window.setTimeout(() => openPage(initialPageId), 120);
  }, [pageIds.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const openPage = (pageId: string) => {
    setPagesOpen(false);
    requestAnimationFrame(() => {
      const index = pageIds.indexOf(pageId);
      const slot = scrollRef.current?.querySelectorAll<HTMLElement>('.page-slot')[index];
      slot?.scrollIntoView({ block: 'start' });
    });
  };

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

  // Night mode: the notebook's own choice, or follow the app's appearance.
  const darkPages = notebook.pageTheme ? notebook.pageTheme === 'dark' : appDark;
  setInkDark(darkPages); // read while pages draw (idempotent)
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

  return (
    <div className={`editor${presenting ? ' presenting' : ''}`}>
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
          <button className="top-pill top-button" onClick={onClose} aria-label="Back to library" title="Library">
            <Icon name="chevronLeft" size={24} />
          </button>
          <PagesButton
            name={notebook.name}
            pageIds={pageIds}
            scroller={scrollEl}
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
          <RecordingsButton notebook={notebook} open={recordingsOpen} onOpenChange={setRecordingsOpen} />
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
                  <MenuItem icon="fileImport" label={addingPdf ? 'Adding PDF…' : 'PDF pages at the end'} disabled={addingPdf} onClick={() => { close(); pdfInputRef.current?.click(); }} />
                  <MenuItem
                    icon="board"
                    label="Whiteboard page at the end"
                    onClick={() => {
                      close();
                      void addPage(db, notebook.id)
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
                  onZoomWindow={() => setZoomPage((z) => (z ? null : visiblePageId() ?? null))}
                  onPresent={startPresenting}
                  onBookmark={() => addBookmark(notebook, visiblePageId())}
                  templatePage={async () => {
                    const id = visiblePageId();
                    const page = id ? await loadPage(db, id) : undefined;
                    return page && isEditableTemplate(page) ? page : null;
                  }}
                  onEditTemplate={setEditingTemplate}
                  onRename={() => setRenaming(true)}
                  onPageOptions={() => {
                    const id = visiblePageId();
                    if (id) void loadPage(db, id).then((p) => p && setPageMenu(p));
                  }}
                  pageTheme={notebook.pageTheme}
                  onPageTheme={(pageTheme) => setPageLook({ pageTheme })}
                  invertPdf={!!notebook.invertPdf}
                  onInvertPdf={() => setPageLook({ invertPdf: notebook.invertPdf ? undefined : true })}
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
            void appendPdf(db, notebook.id, file)
              .then((count) => {
                sync.syncSoon();
                setNotice(`Added ${count} page${count === 1 ? '' : 's'} from ${file.name}`);
                // Show the first new page.
                requestAnimationFrame(() => {
                  const el = scrollRef.current;
                  if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
                });
              })
              .catch(() => alert('This PDF could not be opened.'))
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

      <div className={`editor-body palette-${barsHidden ? 'floating' : paletteLayout.style} palette-${paletteLayout.side}`}>
      <ToolPalette
        settings={settings}
        update={update}
        selectTool={selectTool}
        selectSlot={selectSlot}
        updateSlot={updateSlot}
        addSlot={addSlot}
        removeSlot={removeSlot}
        moveSlot={moveSlot}
        toolbar={toolbarOf(preset?.toolbar)}
        onCustomize={() => setCustomizing(true)}
        quickColors={preset?.quickColors}
        onQuickColors={(quickColors) => presetId && void updatePreset(presetId, { quickColors }).then(() => sync.syncSoon())}
        history={{ undo, redo, canUndo, canRedo }}
        guide={guideKind}
        onGuide={toggleGuide}
        layout={paletteLayout}
        setLayout={setPaletteLayout}
        onSelectAll={() => pageAction({ action: 'selectAll', files: [] })}
        barsHidden={barsHidden}
        backShown={backStack.length > 0}
        presets={presetState?.presets ?? []}
        presetId={presetId}
        defaultPresetId={presetState?.defaultId ?? null}
        presetActions={presetActions}
        onShowBars={() => setBarsHidden(false)}
      />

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
        <div className="pages" ref={pagesWrapRef}>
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
        <ZoomWindow pageId={zoomPage} settings={settings} onCommit={(id, strokes) => onChange(id, strokes, [])} onClose={() => setZoomPage(null)} />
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
          onClose={() => setTemplatesOpen(false)}
        />
      )}
      {naming && (
        <PromptDialog
          title={{ type: 'New type of problem', topic: 'New topic', chapter: 'New chapter' }[naming.link.what as 'type' | 'topic' | 'chapter']}
          confirmLabel="Add"
          onConfirm={(name) => void addFromLink(naming.link, naming.pageId, name)}
          onClose={() => setNaming(null)}
        />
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

      {customizing && <CustomizeToolbar presetId={presetId} onClose={() => setCustomizing(false)} />}
      {presetDialog && (
        <PromptDialog
          title={presetDialog.kind === 'new' ? 'New toolbar preset' : 'Rename preset'}
          initial={presetDialog.kind === 'new' ? 'New preset' : presetState?.presets.find((x) => x.id === presetDialog.id)?.name ?? ''}
          confirmLabel={presetDialog.kind === 'new' ? 'Create' : 'Rename'}
          onConfirm={(name) => {
            const clean = name.trim().slice(0, 40) || 'Preset';
            if (presetDialog.kind === 'new') {
              // A new preset starts with the pens and tools now in the toolbar.
              const id = makeId();
              void readPresets()
                .then((st) => writePresets({ ...st, presets: [...st.presets, { id, name: clean, slots: settings.slots, ...(preset?.toolbar && { toolbar: preset.toolbar }), ...(preset?.quickColors && { quickColors: preset.quickColors }), updatedAt: Date.now() }] }))
                .then(() => {
                  lastPresetWrite.current = JSON.stringify(settings.slots);
                  setActivePresetId(id);
                  setPresetId(id);
                  sync.syncSoon();
                });
            } else {
              const id = presetDialog.id;
              void updatePreset(id, { name: clean }).then(() => sync.syncSoon());
            }
          }}
          onClose={() => setPresetDialog(null)}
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
      {studyPanel === 'cards' && !findOpen && (
        <FlashcardPanel
          notebook={notebook}
          onShowCard={(pageId, y) => {
            const index = pageIds.indexOf(pageId);
            const slot = scrollRef.current?.querySelectorAll<HTMLElement>('.page-slot')[index];
            const el = scrollRef.current;
            if (!slot || !el) return;
            // The card a third of the way down the screen.
            el.scrollTop += slot.getBoundingClientRect().top - el.getBoundingClientRect().top + y * scale - el.clientHeight / 3;
          }}
          onClose={() => {
            setStudyPanel(null);
          }}
        />
      )}
      {findOpen && <FindPanel notebookId={notebook.id} pageIds={pageIds} onOpenPage={openPage} onClose={() => setFindOpen(false)} />}
      {showDiagnostics && <DiagnosticsOverlay />}
      {sharing && <ShareDialog item={notebook} onClose={() => setSharing(false)} />}
      {backStack.length > 0 && (
        <button className="link-back" aria-label="Back" onClick={goBack}>
          <Icon name="chevronLeft" size={18} /> <span>Back</span>
        </button>
      )}
      <GuideOverlay scale={scale} />

      {palette && (
        <QuickPalette
          x={palette.x}
          y={palette.y}
          settings={settings}
          selectSlot={selectSlot}
          selectTool={selectTool}
          updateSlot={updateSlot}
          undo={undo}
          redo={redo}
          onClose={closePalette}
        />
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
          onSize={() => setSizingPage(pageMenu)}
          onEditTemplate={isEditableTemplate(pageMenu) ? () => setEditingTemplate(pageMenu) : undefined}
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
          onDelete={() => {
            if (confirm('Delete this page?')) void deletePage(db, notebook.id, pageMenu.id).then(() => sync.syncSoon());
          }}
          onClose={() => setPageMenu(null)}
        />
      )}
    </div>
  );
}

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

