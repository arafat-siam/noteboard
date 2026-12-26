import { FavoriteColors } from "../ui/FavoriteColors";
import { CropOverlay } from "../ui/CropOverlay";
import { cropped } from "./crop";
import { askConfirm, askText, showToCopy, tell } from '../ui/ask';
import { leaveDevice } from '../ui/leaveDevice';
import { saveSticker, stickerInk } from '../db/savedInk';
import type { SavedContent } from '../db/collections';
import { act } from '../ui/useLibrary';
import { notify } from '../ui/tasks';
import { hiddenIsOpen } from '../hidden';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { newId, type Page, type Stroke } from "../model/types";
import {
  applyRegion,
  DEFAULT_FILL_OPACITY,
  drawAdded,
  drawPage,
  drawPageParts,
  drawStroke,
  drawStrokes,
  type CanvasRegion,
  type PixelRect,
} from "./render";
import {
  adjustShape,
  polylinePoints,
  recognizeShape,
  type ShapeKind,
} from "./shapes";
import {
  buildGuides,
  sameSnap,
  snapLineEnd,
  snapToPoint,
  type SnapGuides,
  type SnapResult,
} from "./snapping";
import { pencilHaptic } from "../pencil/haptics";
import {
  makeImageStroke,
  onImageLoaded,
  preloadImages,
  readDropped,
  resolveDropped,
  storeImage,
} from "./images";
import { shareOrDownload } from "../export/exporters";
import { arrange, type ArrangeAction } from "./layers";
import { getClip, inkForPaste, onClipChange, setClip } from "./clipboard";
import { Slider } from "./Slider";
import {
  reshape,
  shapeVertices,
  strokeAlong,
  type ShapeVertices,
} from "./shapeEdit";
import {
  boundsOf,
  rectContains,
  strokeBounds,
  strokeHit,
  strokeInLasso,
  strokePoints,
  translateStroke,
  scaleStrokeXY,
  recolorStroke,
  fillStroke,
  rotateStroke,
  unionRects,
  type Point,
  type Rect,
} from "./geometry";
import { eraseFromStroke } from "./erase";
import { scribbledOver, type ScribbleSensitivity } from "./scribble";
import type { BrushKind } from "./brushes";
import {
  PEN_COLORS,
  SHAPE_SIZE_RANGE,
  type PenSlot,
  type PointerSettings,
  type ShapeToolSettings,
  type TapeToolSettings,
  type TextToolSettings,
} from "./palette";
import { pageIsNight, templateStyle } from "./templates";
import { warmInk } from "./warm";
import {
  cancelPaint,
  isPaintQueued,
  isPinching,
  paintNowIfQueued,
  paintSoon,
  PINCH,
} from "./zoomPaint";
import { InkFilter } from "./inkFilter";
import {
  fastInkSupported,
  keepScreenFast,
  sizeSurface,
  surfaceOf,
} from "./fastCanvas";
import type { DashStyle, PenStyle, TextContent } from "../model/types";
import {
  boxCorners,
  DEFAULT_TEXT_WIDTH,
  makeTextStroke,
  retextStroke,
  TEXT_FONT_ORDER,
  TEXT_FONTS,
} from "./text";
import { canName, rowAt, type FormRow } from "./formEdit";
import { askFormAction } from "./links";
import { laserSamples, traceLaser } from "./laser";
import { makeShapeStroke, makeTapeStroke } from "./shapeTool";
import { isPrepared, revealedTape, TAPE_CHANGE } from "./render";
import { noteTapHandled } from "./tapSignal";
import {
  handwriting,
  inkImage,
  recognitionLanguage,
  typedTextOf,
} from "../search/textIndex";
import { getToken } from "../sync/auth";
import { DriveClient } from "../sync/drive";
import { displayColor, withInk } from "./inkTheme";
import {
  audioStamp,
  arePinsHidden,
  getAudioPlacing,
  getPlayback,
  onRecordingChange,
  askAudio,
  setAudioPlacing,
  setPinsHidden,
} from "./recording";
import { DashSample, Icon } from "../ui/Icon";
import { describeLink, followLink, linkFrom, OpenBeside, pdfLinks, type FollowRequest, type PdfLinkArea } from "./links";
import { DragAcross, INK_DRAG, type InkDrag } from "./dragAcross";
import { LinkDialog, LinkGlyph } from "../ui/LinkDialog";
import { AudioPins, AudioPlacer, type AudioSpot } from "../ui/AudioPins";
import { makePin, onPage, spotBeside, writingAround } from "./audioPins";
import {
  chooseRay,
  edgeNear,
  formatLength,
  getGuide,
  projectOnEdge,
  protractorDegrees,
  type GuideEdge,
} from "./guides";
import {
  alignStrokes,
  distributeStrokes,
  expandGroups,
  flipStrokes,
  guideTargets,
  isSelectable,
  isPlannerLayout,
  isUnlockable,
  kindOf,
  regroup,
  setLocked,
  snapMove,
  getKeepAspect,
  setKeepAspect,
  type AlignMode,
  type Guide,
  type ItemKind,
} from "./selection";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { db } from "../db/db";
import { useLiveQuery } from "dexie-react-hooks";
import { getPdf, pdfPageText, renderPdfRegion } from "../pdf/pdf";
import {
  lineAt,
  pageTextFromRuns,
  snapHighlight,
  textInRect,
} from "../pdf/pdfText";
import type { PdfTextRun } from "../db/db";
import {
  isPalmSized,
  likelyPalm,
  noteHover,
  notePen,
  PALM_GUARD_MS,
  penActiveWithin,
} from "./penState";
import { diagnostics, recordEvent, recordFrame } from "./diagnostics";
import { hideHoverCursor, showHoverCursor } from "./hoverCursor";

export type ToolKind =
  | "pen"
  | "highlighter"
  | "eraser"
  | "lasso"
  | "laser"
  | "text"
  | "shape"
  | "tape"
  /** Moves the page; changes nothing on it. */
  | "hand";

export interface ToolSettings {
  tool: ToolKind;
  color: string;
  highlighterColor: string;
  penSize: number;
  highlighterSize: number;
  /** Look of the highlighter in hand (only its opacity). */
  highlighterStyle?: PenStyle;
  eraserSize: number;
  shapeSnap: boolean;
  /** A zigzag over handwriting erases it (on unless turned off; see scribble.ts). */
  scribbleErase?: boolean;
  scribbleSensitivity?: ScribbleSensitivity;
  /** Scribbling also erases highlighter (off unless turned on). */
  scribbleHighlighter?: boolean;
  fingerDraws: boolean;
  /** Hold the hovering Pencil still to open the quick tool palette. */
  hoverPalette: boolean;
  /** Fingers scroll with the iPad's own scrolling (on unless turned off). */
  systemScroll?: boolean;
  /** Pages lie side by side and are turned one by one (see ui/pager.ts); missing = below each other. */
  sideways?: boolean;
  /** Draw the line being written at up to 120 Hz (off unless turned on; see fastCanvas.ts). */
  fastInk?: boolean;
  /** Show the hover cursor for pens (on unless turned off; the eraser ring always shows). */
  hoverPreview?: boolean;
  /** Pen type used by the pen tool. */
  penBrush: BrushKind;
  /** Eraser removes whole strokes, or only the ink under it. */
  eraserMode: "stroke" | "partial";
  /** The user's pens (tray order) and which one is in hand. color/penSize/... mirror it. */
  slots: PenSlot[];
  activeSlot: string;
  /** Fine-tuning of the pen in hand (mirrors its slot). */
  penStyle?: PenStyle;
  /** Line style of the pen in hand (missing = solid). */
  penDash?: DashStyle;
  /** Eraser leaves pen ink alone and only removes highlighter. */
  eraseHighlighterOnly?: boolean;
  text: TextToolSettings;
  shape: ShapeToolSettings;
  tape: TapeToolSettings;
  pointer: PointerSettings;
  /** Lasso: freehand loop or rectangle, and which kinds of items it picks up. */
  lasso?: { mode: "free" | "rect"; kinds: ItemKind[] };
}

/** An item pressed down into the page. */
const FlattenGlyph = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3.5v9M8.5 9.5l3.5 3.5 3.5-3.5M4 17h16M7 20.5h10" />
  </svg>
);

interface Props {
  page: Page;
  /** CSS pixels per page unit. */
  scale: number;
  settings: ToolSettings;
  /** The scrolling element; canvases cover only the part of the page visible in it. */
  scroller: HTMLElement | null;
  /** `together`: changes with the same mark are undone as one. */
  onChange: (pageId: string, added: Stroke[], removedIds: string[], together?: string) => void;
  /** Makes items part of the page for good. */
  onFlatten: (pageId: string, items: Stroke[]) => void;
  /** Pencil hovered still above the page (client coordinates). */
  onHoverHold?: (clientX: number, clientY: number) => void;
  /** A finger long-press selected ink: switch to the lasso tool so the selection can be edited. */
  onRequestSelect?: () => void;
  /** Night mode: dark paper, ink shown with flipped lightness (see inkTheme.ts). */
  dark?: boolean;
  /** In night mode, imported PDF pages are inverted too. */
  invertPdf?: boolean;
}

interface Gesture {
  /** Steadies the line being written (pens and highlighter). */
  filter: InkFilter;
  /** The newest true position of the Pencil (page units) and its pressure. */
  tip?: [number, number, number];
  pointerId: number;
  kind:
    | "ink"
    | "erase"
    | "lasso"
    | "move"
    | "scale"
    | "rotate"
    | "laser"
    | "vertex"
    | "shape"
    | "tape"
    | "text";
  /** Page position on screen at gesture start; reading layout on every sample would stall the pen. */
  origin: { left: number; top: number };
  points: number[];
  hasPressure: boolean;
  predicted: number[];
  /** Union of everything drawn on the live layer this gesture (page units), for partial clears. */
  dirty: Rect | null;
  needsDraw: boolean;
  lastSampleAt: number;
  holdAnchor: Point;
  holdSince: number;
  snapped: boolean;
  erased: Set<string>;
  lasso: Point[];
  moveStart: Point;
  offset: Point;
  /** Partial eraser: original stroke id -> the pieces left of it so far. */
  pieces: Map<string, Stroke[]>;
  /** Resizing a selection: fixed point, the dragged handle's start, stretch per axis. */
  anchor: Point;
  scaleFrom: Point;
  sx: number;
  sy: number;
  /** Which directions a resize handle stretches (corners: both; side handles: one). */
  axis: { x: boolean; y: boolean };
  /** Dragging one point of a shape (line end, rectangle corner, polygon corner). */
  vertex: {
    index: number;
    shape: ShapeVertices;
    stroke: Stroke;
    current: Point[];
    /** The line through the points in their new places (missing: nothing moved yet). */
    line?: Point[];
  } | null;
  /** Rotating a selection: pointer angle at start and current rotation (radians). */
  startAngle: number;
  angle: number;
  /** Snapped shape that keeps following the Pencil until it lifts (Drawboard-style). */
  shape: {
    kind: ShapeKind;
    base: Point[];
    from: Point;
    pressure: number;
  } | null;
  /** When the gesture started (performance.now), to tell a tap from a stroke. */
  startedAt: number;
  /** Straight ink on the page a snapped line can snap to (built once, when the line snaps). */
  guides: SnapGuides | null;
  /** What the snapped line is currently snapped to, shown as a guide. */
  snap: SnapResult | null;
  /** Moving a selection: edges it can line up with, and the guides currently shown. */
  moveTargets: { xs: number[]; ys: number[] } | null;
  moveGuides: Guide[];
  /** Moving a selection: can also go onto the other notebook, side by side. */
  across?: DragAcross | null;
  /** Drawing along the ruler's edge or the protractor's arc (client px). */
  guideEdge: GuideEdge | null;
}

interface Selection {
  ids: Set<string>;
  bounds: Rect;
}

/** A text box being typed into. */
interface TextDraft {
  /** The box being changed, or null for a new one. */
  editing: Stroke | null;
  /** Top-left corner (page units). */
  at: Point;
  /** Box width in the text's own units. */
  width: number;
  /** On-page size of one text unit (a resized box keeps its scale while editing). */
  factor: number;
  content: string;
  color: string;
  style: Omit<TextToolSettings, "color">;
}

const HOLD_TO_SNAP_MS = 500;
/** A finger touch shorter than this (that didn't move) is a tap: on ink it selects it, like Drawboard. */
const TAP_MS = 300;
type Corner = "nw" | "ne" | "se" | "sw";
type Side = "n" | "e" | "s" | "w";
type Handle = Corner | Side | "rotate" | `v${number}`;
/** Rotation snaps to every 15° when within this many degrees. */
const ROTATE_SNAP_DEG = 3;
const LONG_PRESS_MS = 480;

const HOVER_HOLD_MS = 900;
/** Laser pointer trail: how long each bit stays visible (ms). Never saved. */
const LASER_LIFE_MS = 900;
/** Extra area rendered around the visible part, so small scrolls need no redraw. */
const VIEW_MARGIN = 0.3;
/** On the biggest screens the extra area shrinks, down to this, to keep the ink fully sharp. */
const MIN_VIEW_MARGIN = 0.12;
/** Of the extra canvas above and below together, this share goes ahead of the scrolling. */
const VIEW_AHEAD = 0.8;
/** Ink of pages within this many screens is prepared ahead of scrolling there (see warm.ts). */
const WARM_SCREENS = 4;
/** When zoomed in, the PDF is redrawn for the new place once scrolling has paused this long. */
const PDF_SETTLE_MS = 140;
/** iPad Safari refuses canvases above ~16.7M pixels; stay well under per canvas. */
/** Most pixels in the rough picture of a page that comes into view during a pinch. */
const COVER_PIXELS = 600_000;
const MAX_CANVAS_PIXELS = 10_000_000;
/**
 * The canvas is moved along before the visible part reaches its edge, by this fraction of the
 * screen height, so the newly drawn strip is still off screen.
 */
const VIEW_LEAD = 0.1;

/** Menus, buttons and sliders on the page (the Pencil and fingers operate them, not write). */
/** What can be done with a row of a template page. */
function RowMenu({ row, beside, onOpen, onAction }: { row: FormRow; beside: string | null; onOpen: (beside: boolean) => void; onAction: (action: "rename" | "delete") => void }) {
  return (
    <>
      {row.pageIds.length > 0 && (
        <button role="menuitem" onClick={() => onOpen(false)}>
          Open
        </button>
      )}
      {row.pageIds.length > 0 && beside && (
        <button role="menuitem" onClick={() => onOpen(true)}>
          {beside}
        </button>
      )}
      {canName(row) && (
        <button role="menuitem" onClick={() => onAction("rename")}>
          {row.name ? "Rename" : "Add name"}
        </button>
      )}
      {(row.kind !== "exam" || row.name) && (
        <button role="menuitem" onClick={() => onAction("delete")}>
          Delete
        </button>
      )}
    </>
  );
}

export function isControl(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.(
    'button, input, select, textarea, label, [role="slider"], .crop-overlay, .selection-menu, .canvas-menu, .text-editor',
  );
}

/** Swaps replaced items' ids in a selection (recolour / fill make new strokes). */
function replaceIds(
  ids: Set<string>,
  before: Stroke[],
  after: Stroke[],
): Set<string> {
  const next = new Set(ids);
  before.forEach((s, i) => {
    next.delete(s.id);
    next.add(after[i]!.id);
  });
  return next;
}

/** Editor → page requests (the page currently on screen handles them). */
export const PAGE_ACTION = "noteboard-page-action";
/** Editor → pages: recompute the visible area now (after a zoom's scroll jump). */
export const RELAYOUT = "noteboard-relayout";
/**
 * After a pinch, the editor first puts the scroll position back and only then asks the pages to
 * draw at the new zoom. Without this each page drew twice (new canvases + all ink, both times).
 */
const layoutDeferred = new Set<HTMLElement | null>();
export function deferPageLayout(scroller: HTMLElement): void {
  layoutDeferred.add(scroller);
}
export function relayoutPages(scroller: HTMLElement): void {
  layoutDeferred.delete(scroller);
  window.dispatchEvent(new CustomEvent(RELAYOUT, { detail: scroller }));
}
export type PageAction = {
  pageId: string;
  /** The side of the screen it is for: the same notebook may be open twice. */
  scroller: HTMLElement | null;
  action: "insertPictures" | "insertInk" | "paste" | "selectAll";
  files: Blob[];
  /** For insertInk: a sticker. */
  content?: SavedContent;
};

function getLiveContext(
  canvas: HTMLCanvasElement | null,
): CanvasRenderingContext2D | null {
  // Plain context on purpose: the low-latency 'desynchronized' mode changes how Safari composites
  // the page and is a suspect for the hover pointer's ghost copy.
  return canvas?.getContext("2d") ?? null;
}

const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

export function InkPage({
  page,
  scale,
  settings,
  scroller,
  onChange,
  onHoverHold,
  onRequestSelect,
  onFlatten,
  dark: night = false,
  invertPdf = false,
}: Props) {
  const dark = pageIsNight(page, night);
  const containerRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
  /** Rough picture of the whole page, shown where the sharp one ends while zooming out. */
  const coverRef = useRef<HTMLCanvasElement>(null);
  /** What the rough picture shows: 'ink' alone or with the PDF page; null = none. */
  const coveredRef = useRef<"ink" | "pdf" | null>(null);
  const coverTimerRef = useRef<number | null>(null);
  /** This page in the queue of pages waiting to be redrawn after a zoom. */
  const paintKey = useRef({}).current;
  const fast = !!settings.fastInk && fastInkSupported();
  const fastRef = useRef(fast);
  fastRef.current = fast;
  /** Ink of the last line is still on the live layer; and for how many frames it must stay. */
  const liveStaleRef = useRef(false);
  const liveHoldRef = useRef(0);
  const lastLiveDraw = useRef(0);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  /** Laser pointer trails (page units + time), fading out; one array per touch. */
  const laserRef = useRef<{ x: number; y: number; t: number }[][]>([]);
  const hiddenRef = useRef<Set<string>>(new Set());
  const frameRef = useRef<number | null>(null);
  const hoverRef = useRef<{
    x: number;
    y: number;
    timer: number | null;
  } | null>(null);
  const pressRef = useRef<{
    id: number;
    x: number;
    y: number;
    at: Point;
    t: number;
    timer: number;
  } | null>(null);
  const selectionBoxRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const textEditorRef = useRef<HTMLDivElement>(null);
  const formatBarRef = useRef<HTMLDivElement>(null);
  /** A text box is open for typing (mirrors textEdit, which is declared further down). */
  const [textEditOpen, setTextEditOpen] = useState(false);
  // Imported PDF page under the ink.
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const pdfRenderRef = useRef<{ task: RenderTask | null; generation: number }>({
    task: null,
    generation: 0,
  });
  /** The part of the PDF page on the PDF canvas, and the part being drawn now. */
  const pdfShownRef = useRef<CanvasRegion | null>(null);
  const pdfPendingRef = useRef<CanvasRegion | null>(null);
  const pdfTimerRef = useRef<number | null>(null);
  const scrolledAtRef = useRef(0);
  /** The ink last handed to warm.ts. */
  const warmedRef = useRef<Stroke[] | null>(null);
  const [pdfMissing, setPdfMissing] = useState<false | "missing" | "unreadable">(false);
  /** Links inside the imported PDF page (tap with a finger to follow). */
  const [pdfLinkAreas, setPdfLinkAreas] = useState<PdfLinkArea[]>([]);
  /** Text of the imported PDF page (copying text, text-aware highlighter). */
  const [pdfRuns, setPdfRuns] = useState<PdfTextRun[]>([]);
  // Stable identity (the page object is re-read after every save; the PDF behind it isn't).
  const bgFile = page.background?.fileId;
  const bgIndex = page.background?.pageIndex;
  const background = useMemo(
    () =>
      bgFile !== undefined && bgIndex !== undefined
        ? { kind: "pdf" as const, fileId: bgFile, pageIndex: bgIndex }
        : undefined,
    [bgFile, bgIndex],
  );
  const lastScrollTop = useRef(0);
  const scrollDirection = useRef(0);
  /** Which part of the page the canvases currently show, at what resolution. */
  const regionRef = useRef<CanvasRegion | null>(null);
  /** What is painted on the ink canvas, to skip needless full redraws. */
  const paintedRef = useRef<{ region: CanvasRegion | null; ids: Set<string> }>({
    region: null,
    ids: new Set(),
  });
  const darkRef = useRef(dark);
  darkRef.current = dark;
  const strokesRef = useRef(page.strokes);
  strokesRef.current = page.strokes;
  const [selection, setSelectionState] = useState<Selection | null>(null);
  /** Locked items that were tapped: framed, with Unlock and Flatten, but not movable. */
  const [lockedPick, setLockedPick] = useState<Selection | null>(null);
  const setSelection = useCallback((next: React.SetStateAction<Selection | null>) => {
    setLockedPick(null);
    setSelectionState(next);
  }, []);

  const pageWidth = page.width;
  const pageHeight = page.height;
  const cssWidth = page.width * scale;
  const cssHeight = page.height * scale;
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  diagnostics.devicePixelRatio = dpr;

  // ---- Rendering ---------------------------------------------------------------------------
  const paintInk = useCallback((force = false) => {
    const canvas = inkRef.current;
    const region = regionRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !region) return;
    const strokes = strokesRef.current;
    const hidden = hiddenRef.current;
    const painted = paintedRef.current;
    // Fast path: a committed stroke was already painted, so the saved page coming back from
    // the database needs no repaint.
    const unchanged =
      !force &&
      painted.region === region &&
      hidden.size === 0 &&
      painted.ids.size === strokes.length &&
      strokes.every((s) => painted.ids.has(s.id));
    if (unchanged) return;
    withInk(darkRef.current, () => drawPage(ctx, strokes, region, hidden));
    paintedRef.current = {
      region,
      ids: hidden.size ? new Set() : new Set(strokes.map((s) => s.id)),
    };
  }, []);

  /** Puts the PDF canvas where its picture belongs at the current zoom. */
  const placePdf = useCallback(() => {
    const target = pdfCanvasRef.current;
    const shown = pdfShownRef.current;
    if (!target || !shown) return;
    target.style.left = `${shown.x * scale}px`;
    target.style.top = `${shown.y * scale}px`;
    target.style.width = `${(target.width / shown.k) * scale}px`;
    target.style.height = `${(target.height / shown.k) * scale}px`;
  }, [scale]);

  /**
   * Draws the PDF page behind the ink; the previous picture stays until the new one is ready.
   * The whole page is drawn once when it fits a canvas at full sharpness, so scrolling never
   * redraws it. Zoomed in further, only the area around the screen is drawn: scrolling then
   * waits for a pause (`settle`) as long as the picture still covers what is on screen.
   */
  const renderPdf = useCallback(async (settle?: Rect) => {
    const doc = pdfDocRef.current;
    const ink = regionRef.current;
    const target = pdfCanvasRef.current;
    if (!doc || !ink || !target || !background) return;
    const region: CanvasRegion =
      pageWidth * pageHeight * ink.k * ink.k <= MAX_CANVAS_PIXELS
        ? { x: 0, y: 0, width: pageWidth, height: pageHeight, k: ink.k }
        : ink;
    const same = (a: CanvasRegion | null) =>
      !!a &&
      a.x === region.x &&
      a.y === region.y &&
      a.width === region.width &&
      a.height === region.height &&
      Math.abs(a.k - region.k) < 1e-6;
    if (pdfTimerRef.current != null) clearTimeout(pdfTimerRef.current);
    pdfTimerRef.current = null;
    if (pdfPendingRef.current ? same(pdfPendingRef.current) : same(pdfShownRef.current))
      return;
    const covers = (a: CanvasRegion | null) =>
      !!a && !!settle && Math.abs(a.k - region.k) < 1e-6 && contains(a, settle);
    if (covers(pdfPendingRef.current) || covers(pdfShownRef.current)) {
      const whenStill = () => {
        pdfTimerRef.current = null;
        if (performance.now() - scrolledAtRef.current < PDF_SETTLE_MS)
          pdfTimerRef.current = window.setTimeout(whenStill, PDF_SETTLE_MS);
        else void renderPdfRef.current();
      };
      pdfTimerRef.current = window.setTimeout(whenStill, PDF_SETTLE_MS);
      return;
    }
    const state = pdfRenderRef.current;
    state.task?.cancel();
    const generation = ++state.generation;
    pdfPendingRef.current = region;
    const pixelWidth = Math.max(1, Math.ceil(region.width * region.k));
    const pixelHeight = Math.max(1, Math.ceil(region.height * region.k));
    try {
      const { canvas, task } = await renderPdfRegion(
        doc,
        background.pageIndex,
        region,
        pixelWidth,
        pixelHeight,
      );
      if (generation !== state.generation) return task.cancel();
      state.task = task;
      await task.promise;
      if (generation !== state.generation) return;
      target.width = pixelWidth;
      target.height = pixelHeight;
      pdfShownRef.current = region;
      placePdfRef.current();
      target.getContext("2d")!.drawImage(canvas, 0, 0);
      if (coveredRef.current && !isPinching()) dropCoverRef.current();
      canvas.width = canvas.height = 0; // Safari frees canvas memory late: let go of it now
    } catch {
      // Cancelled by a newer render, or a broken page: keep whatever is showing.
    } finally {
      if (generation === state.generation) pdfPendingRef.current = null;
    }
  }, [background, pageWidth, pageHeight]);
  const dropCoverRef = useRef<() => void>(() => {});
  const renderPdfRef = useRef(renderPdf);
  renderPdfRef.current = renderPdf;
  const placePdfRef = useRef(placePdf);
  placePdfRef.current = placePdf;
  /** Stops drawing the PDF and forgets what is on its canvas. */
  const dropPdf = useCallback(() => {
    if (pdfTimerRef.current != null) clearTimeout(pdfTimerRef.current);
    pdfTimerRef.current = null;
    pdfRenderRef.current.task?.cancel();
    pdfRenderRef.current.generation++;
    pdfPendingRef.current = null;
    pdfShownRef.current = null;
  }, []);

  const dropCover = useCallback(() => {
    if (coverTimerRef.current != null) clearTimeout(coverTimerRef.current);
    coverTimerRef.current = null;
    coveredRef.current = null;
    const canvas = coverRef.current;
    if (canvas) canvas.width = canvas.height = 0;
  }, []);

  dropCoverRef.current = dropCover;

  /** During a pinch: gives this page a rough picture if part of what is on screen has none. */
  const cover = useCallback((e: Event) => {
    // A few pages at a time; the rest get theirs the next time the fingers move.
    if (performance.now() - e.timeStamp > 5) return;
    const container = containerRef.current;
    const canvas = coverRef.current;
    if (!container || !canvas || !scroller || coveredRef.current) return;
    const pr = container.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    const left = Math.max(pr.left, sr.left);
    const right = Math.min(pr.right, sr.right);
    const top = Math.max(pr.top, sr.top);
    const bottom = Math.min(pr.bottom, sr.bottom);
    if (right <= left || bottom <= top) return;
    const shownScale = pr.width / pageWidth;
    const region = regionRef.current;
    const visible: Rect = {
      x: (left - pr.left) / shownScale,
      y: (top - pr.top) / shownScale,
      width: (right - left) / shownScale,
      height: (bottom - top) / shownScale,
    };
    if (region && contains(region, visible)) return;
    if (!isPrepared(strokesRef.current)) {
      warmInk(strokesRef.current);
      return;
    }
    const k = Math.min(
      shownScale * dpr,
      Math.sqrt(COVER_PIXELS / (pageWidth * pageHeight)),
    );
    const whole: CanvasRegion = {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      k,
    };
    const doc = pdfDocRef.current;
    const needsPdf =
      !!doc &&
      !!background &&
      !(pdfShownRef.current && contains(pdfShownRef.current, visible));
    const w = Math.max(1, Math.ceil(pageWidth * k));
    const h = Math.max(1, Math.ceil(pageHeight * k));
    const draw = (pdf?: HTMLCanvasElement) => {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      withInk(darkRef.current, () => drawPage(ctx, strokesRef.current, whole, hiddenRef.current));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (pdf) {
        ctx.globalCompositeOperation = "destination-over";
        if (invertPdf) {
          // Night mode shows PDF pages inverted (the PDF canvas does that with a CSS filter).
          const p = pdf.getContext("2d")!;
          p.setTransform(1, 0, 0, 1, 0, 0);
          p.globalCompositeOperation = "difference";
          p.fillStyle = "#fff";
          p.fillRect(0, 0, w, h);
        }
        ctx.drawImage(pdf, 0, 0);
        ctx.globalCompositeOperation = "source-over";
        pdf.width = pdf.height = 0;
      }
      // Where the sharp picture is, only that one shows.
      const r = regionRef.current;
      if (r) ctx.clearRect(r.x * k, r.y * k, r.width * k, r.height * k);
    };
    coveredRef.current = needsPdf ? "pdf" : "ink";
    draw();
    if (needsPdf)
      void renderPdfRegion(doc, background.pageIndex, whole, w, h)
        .then(async ({ canvas: pdf, task }) => {
          await task.promise;
          if (coveredRef.current === "pdf") draw(pdf);
        })
        .catch(() => undefined);
  }, [scroller, dpr, pageWidth, pageHeight, background, invertPdf]);

  /** Stretches what is drawn to the new zoom, until it is this page's turn to be redrawn. */
  const restretch = () => {
    const region = regionRef.current;
    if (!region) return;
    for (const c of [inkRef.current, liveRef.current]) {
      if (!c) continue;
      const ink = inkRef.current!;
      c.style.left = `${region.x * scale}px`;
      c.style.top = `${region.y * scale}px`;
      c.style.width = `${(ink.width / region.k) * scale}px`;
      c.style.height = `${(ink.height / region.k) * scale}px`;
    }
    placePdf();
  };
  const restretchRef = useRef(restretch);
  restretchRef.current = restretch;

  /** Sizes the canvases to the visible part of the page (+ margin) at full screen sharpness. */
  const layout = useCallback(
    (force = false) => {
      const container = containerRef.current;
      if (!container || !scroller) return;
      // Mid-pinch the page is only stretched, and right after it waits for its turn.
      if (isPinching() || (!force && isPaintQueued(paintKey))) return;
      if (force) cancelPaint(paintKey);
      const pr = container.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      const toPage = (
        left: number,
        top: number,
        right: number,
        bottom: number,
      ): Rect => ({
        x: (left - pr.left) / scale,
        y: (top - pr.top) / scale,
        width: (right - left) / scale,
        height: (bottom - top) / scale,
      });
      const visibleLeft = Math.max(pr.left, sr.left);
      const visibleRight = Math.min(pr.right, sr.right);
      const visibleTop = Math.max(pr.top, sr.top);
      const visibleBottom = Math.min(pr.bottom, sr.bottom);
      // Zoomed in on a 13" iPad the usual margin makes the canvas too big; drawing it at a lower
      // sharpness instead (as before) blurred the ink.
      let margin = VIEW_MARGIN;
      const pixels = (m: number) =>
        Math.min(pageWidth * scale, sr.width * (1 + 2 * m)) *
        Math.min(pageHeight * scale, sr.height * (1 + 2 * m)) *
        dpr *
        dpr;
      while (margin > MIN_VIEW_MARGIN && pixels(margin) > MAX_CANVAS_PIXELS)
        margin -= 0.01;
      const mx = sr.width * margin;
      // Extra canvas ahead of where the page is scrolling, less behind (same total size).
      const scrollTop = scroller.scrollTop;
      const direction = Math.sign(scrollTop - lastScrollTop.current);
      if (direction) scrollDirection.current = direction;
      lastScrollTop.current = scrollTop;
      const ahead = sr.height * margin * 2 * VIEW_AHEAD;
      const behind = sr.height * margin * 2 * (1 - VIEW_AHEAD);
      const above =
        scrollDirection.current < 0
          ? ahead
          : scrollDirection.current > 0
            ? behind
            : sr.height * margin;
      const below =
        scrollDirection.current > 0
          ? ahead
          : scrollDirection.current < 0
            ? behind
            : sr.height * margin;
      const left = Math.max(pr.left, sr.left - mx);
      const right = Math.min(pr.right, sr.right + mx);
      const top = Math.max(pr.top, sr.top - above);
      const bottom = Math.min(pr.bottom, sr.bottom + below);

      const canvases = [inkRef.current].filter(
        (c): c is HTMLCanvasElement => !!c,
      );
      if (right <= left || bottom <= top) {
        // Coming up soon: have its ink ready before it has to be drawn.
        const away = Math.max(pr.top - sr.bottom, sr.top - pr.bottom);
        // With pages in a row only the ones beside this one.
        const aside = Math.max(pr.left - sr.right, sr.left - pr.right);
        if (
          away < sr.height * WARM_SCREENS &&
          aside < sr.width * 1.5 &&
          warmedRef.current !== strokesRef.current
        ) {
          warmedRef.current = strokesRef.current;
          warmInk(strokesRef.current);
        }
        // Far from view: free the canvas memory.
        if (coveredRef.current) dropCover();
        if (regionRef.current) {
          const live = liveRef.current;
          if (live) {
            sizeSurface(surfaceOf(live, false), 0, 0);
            live.style.width = live.style.height = "0px";
          }
          // Their size on the page too: left at an earlier zoom it would stick out past the page
          // and let the view scroll sideways into nothing.
          if (pdfCanvasRef.current) canvases.push(pdfCanvasRef.current);
          for (const c of canvases) {
            c.width = c.height = 0;
            c.style.width = c.style.height = "0px";
          }
          dropPdf();
          regionRef.current = null;
          paintedRef.current = { region: null, ids: new Set() };
        }
        return;
      }

      const needed = toPage(left, top, right, bottom);
      const visible =
        visibleRight > visibleLeft && visibleBottom > visibleTop
          ? toPage(visibleLeft, visibleTop, visibleRight, visibleBottom)
          : needed;
      // The canvas keeps one size for a given zoom and screen (the screen plus its margins, or
      // the whole page if that is smaller) and slides along the page. A canvas that never
      // changes size is never re-created, and what it already shows can be kept when it moves.
      const width = Math.min(
        pageWidth,
        (sr.width * (1 + 2 * margin)) / scale,
      );
      const height = Math.min(
        pageHeight,
        (sr.height * (1 + 2 * margin)) / scale,
      );
      const k = Math.min(
        scale * dpr,
        Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
      );
      const pixelWidth = Math.max(1, Math.ceil(width * k));
      const pixelHeight = Math.max(1, Math.ceil(height * k));
      const ink = inkRef.current;
      const live = liveRef.current;
      const current = regionRef.current;
      // The live layer (ink being written) is only needed on a page that is actually on screen;
      // pages waiting in the margin do without it, which saves a full canvas of memory each.
      const onScreen = visibleRight > visibleLeft && visibleBottom > visibleTop;
      const fitLive = (region: CanvasRegion) => {
        if (!live) return;
        const w = onScreen || gestureRef.current ? pixelWidth : 0;
        const h = w ? pixelHeight : 0;
        sizeSurface(surfaceOf(live, fastRef.current && w > 0), w, h);
        live.style.left = `${region.x * scale}px`;
        live.style.top = `${region.y * scale}px`;
        live.style.width = `${(pixelWidth / k) * scale}px`;
        live.style.height = `${(pixelHeight / k) * scale}px`;
      };
      const sameSize =
        !!current &&
        !!ink &&
        Math.abs(current.k - k) < 1e-6 &&
        ink.width === pixelWidth &&
        ink.height === pixelHeight;
      if (!force && current && sameSize) {
        // Move on a little before the visible part reaches the canvas edge (in the direction of
        // scrolling), so the strip that has to be drawn is still off screen.
        const lead = (sr.height * VIEW_LEAD) / scale;
        const direction = scrollDirection.current;
        const y0 = Math.max(0, visible.y - (direction < 0 ? lead : 0));
        const y1 = Math.min(
          pageHeight,
          visible.y + visible.height + (direction > 0 ? lead : 0),
        );
        if (
          contains(current, {
            x: visible.x,
            y: y0,
            width: visible.width,
            height: y1 - y0,
          })
        ) {
          if (
            live &&
            surfaceOf(live, false).width > 1 !== onScreen &&
            !gestureRef.current
          )
            fitLive(current);
          // A PDF redraw is waiting for the scroll to pause: check it still covers the screen.
          if (pdfTimerRef.current != null) void renderPdf(visible);
          return;
        }
      }

      // On whole canvas pixels, so kept ink lines up exactly after a move.
      const snap = (v: number) => Math.round(v * k) / k;
      const region: CanvasRegion = {
        x: snap(Math.max(0, Math.min(needed.x, pageWidth - width))),
        y: snap(Math.max(0, Math.min(needed.y, pageHeight - height))),
        width,
        height,
        k,
      };
      regionRef.current = region;
      diagnostics.canvasPixels = pixelWidth * pixelHeight;

      const dx = current ? Math.round((current.x - region.x) * k) : 0;
      const dy = current ? Math.round((current.y - region.y) * k) : 0;
      const ctx = ink?.getContext("2d");
      if (
        !force &&
        sameSize &&
        ctx &&
        paintedRef.current.region === current &&
        !gestureRef.current &&
        !laserRef.current.length &&
        Math.abs(dx) < pixelWidth &&
        Math.abs(dy) < pixelHeight
      ) {
        // Scrolling: slide the picture inside the canvas and draw only the uncovered strips.
        ink.style.left = `${region.x * scale}px`;
        ink.style.top = `${region.y * scale}px`;
        fitLive(region);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "copy";
        ctx.drawImage(ink, dx, dy);
        ctx.restore();
        const keptTop = Math.max(0, dy);
        const keptBottom = pixelHeight + Math.min(0, dy);
        const parts: PixelRect[] = [];
        if (dy > 0) parts.push({ x: 0, y: 0, width: pixelWidth, height: dy });
        else if (dy < 0)
          parts.push({ x: 0, y: keptBottom, width: pixelWidth, height: -dy });
        if (dx > 0)
          parts.push({
            x: 0,
            y: keptTop,
            width: dx,
            height: keptBottom - keptTop,
          });
        else if (dx < 0)
          parts.push({
            x: pixelWidth + dx,
            y: keptTop,
            width: -dx,
            height: keptBottom - keptTop,
          });
        withInk(darkRef.current, () =>
          drawPageParts(ctx, strokesRef.current, region, hiddenRef.current, parts),
        );
        paintedRef.current.region = region;
      } else {
        if (ink) {
          // Setting a canvas size re-creates (and clears) it: only when the size really changes.
          if (ink.width !== pixelWidth || ink.height !== pixelHeight) {
            ink.width = pixelWidth;
            ink.height = pixelHeight;
          }
          ink.style.left = `${region.x * scale}px`;
          ink.style.top = `${region.y * scale}px`;
          ink.style.width = `${(pixelWidth / k) * scale}px`;
          ink.style.height = `${(pixelHeight / k) * scale}px`;
        }
        fitLive(region);
        const surface = live ? surfaceOf(live, false) : null;
        const liveCtx =
          surface && surface.width > 1 ? surface.getContext("2d") : null;
        liveCtx?.setTransform(1, 0, 0, 1, 0, 0);
        liveCtx?.clearRect(0, 0, pixelWidth, pixelHeight);
        paintInk(true);
      }
      placePdf();
      void renderPdf(force ? undefined : visible);
      if (coveredRef.current) {
        // The sharp ink is there; a PDF page needs a moment longer.
        if (!pdfPendingRef.current) dropCover();
        else coverTimerRef.current ??= window.setTimeout(dropCover, 1500);
      }
    },
    [scroller, scale, dpr, pageWidth, pageHeight, paintInk, renderPdf, placePdf, dropPdf, dropCover, paintKey],
  );

  // Always the layout for the zoom being shown: the editor asks for a relayout from its own
  // layout effect, before this page's listeners below have been re-attached for the new zoom.
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // Re-open once a PDF that was still syncing arrives on this device.
  const pdfAvailable = useLiveQuery(
    async () =>
      background
        ? (await db.files.where("id").equals(background.fileId).count()) > 0
        : false,
    [background],
  );

  // Open the PDF behind this page (if any).
  useEffect(() => {
    if (!background) return;
    let alive = true;
    void getPdf(db, background.fileId).then((doc) => {
      if (!alive) return;
      pdfDocRef.current = doc;
      dropPdf();
      setPdfMissing(doc ? false : "missing");
      void renderPdf();
      if (doc)
        void pdfLinks(
          doc,
          background.fileId,
          background.pageIndex,
          page.width,
          page.height,
        ).then((areas) => alive && setPdfLinkAreas(areas));
      if (doc)
        void pdfPageText(doc, background.pageIndex)
          .then((t) => alive && setPdfRuns(t.runs))
          .catch(() => undefined);
    }).catch(() => alive && setPdfMissing("unreadable"));
    return () => {
      alive = false;
      dropPdf();
    };
  }, [background, renderPdf, pdfAvailable, dropPdf]);

  // Re-layout when zoom changes (before paint, so nothing flashes) …
  useLayoutEffect(() => {
    if (!layoutDeferred.has(scroller)) layout(true);
  }, [layout]);

  // … and when scrolling or resizing.
  useEffect(() => {
    if (!scroller) return;
    let raf: number | null = null;
    const onScroll = () => {
      scrolledAtRef.current = performance.now();
      if (raf == null) {
        raf = requestAnimationFrame(() => {
          raf = null;
          if (!gestureRef.current) layout();
        });
      }
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    // Zoomed: keep the stretched picture, and redraw it sharply when it is this page's turn.
    const relayout = (e: Event) => {
      if ((e as CustomEvent).detail !== scroller) return;
      restretchRef.current();
      const r = containerRef.current?.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      const mid = (s.top + s.bottom) / 2;
      const middle = (s.left + s.right) / 2;
      const distance = r
        ? Math.max(0, r.top - mid, mid - r.bottom) +
          Math.max(0, r.left - middle, middle - r.right)
        : 0;
      paintSoon(paintKey, distance, () => layoutRef.current(true));
    };
    const onPinch = (e: Event) => {
      if ((e as CustomEvent).detail === scroller) cover(e);
    };
    window.addEventListener(RELAYOUT, relayout);
    window.addEventListener(PINCH, onPinch);
    const observer = new ResizeObserver(() => layout());
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener(RELAYOUT, relayout);
      window.removeEventListener(PINCH, onPinch);
      observer.disconnect();
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, [scroller, layout, cover, paintKey]);
  useEffect(
    () => () => {
      cancelPaint(paintKey);
      if (coverTimerRef.current != null) clearTimeout(coverTimerRef.current);
    },
    [paintKey],
  );
  // The live canvas was replaced (its kind can't change): size and place the new one.
  const firstFast = useRef(fast);
  useLayoutEffect(() => {
    if (firstFast.current === fast) return;
    firstFast.current = fast;
    layoutRef.current(true);
  }, [fast]);

  // New strokes from the database (or undo, sync…).
  useEffect(() => {
    if (!gestureRef.current && hiddenRef.current.size) {
      hiddenRef.current = new Set();
      paintInk(true);
    } else {
      paintInk();
    }
  }, [page.strokes, paintInk]);

  useEffect(() => {
    if (settings.tool === "eraser" || settings.tool === "hand") setSelection(null);
    if (settings.tool === "hand") setLockedPick(null);
  }, [settings.tool]);

  // Playback moved on: ink appears as the recording reaches it.
  useEffect(() => {
    let last = "";
    return onRecordingChange(() => {
      const p = getPlayback();
      const key = p ? `${p.rec}|${Math.floor(p.t / 250)}` : "";
      if (key === last) return;
      last = key;
      if (p ? page.strokes.some((s) => s.audio?.rec === p.rec) : true)
        paintInk(true);
    });
  });

  // Night mode switched: redraw the ink in its new colours.
  const firstDark = useRef(true);
  useEffect(() => {
    if (firstDark.current) {
      firstDark.current = false;
      return;
    }
    paintInk(true);
  }, [dark, paintInk]);

  useEffect(() => {
    const stillThere = (sel: Selection | null) =>
      sel && page.strokes.some((s) => sel.ids.has(s.id)) ? sel : null;
    setSelectionState(stillThere);
    setLockedPick(stillThere);
  }, [page.strokes]);

  const pressureOf = (e: PointerEvent) =>
    e.pointerType === "pen" ? Math.max(0.05, e.pressure || 0.5) : 0.5;

  /** Draws the fading laser trails; returns true while anything is still visible. */
  const drawLaser = (
    ctx: CanvasRenderingContext2D,
    region: CanvasRegion,
  ): boolean => {
    const now = performance.now();
    const drawing = gestureRef.current?.kind === "laser";
    const { laserColor, laserSize, laserTrail } = settings.pointer ?? {
      laserColor: "#ff3b30",
      laserSize: 10,
      laserTrail: LASER_LIFE_MS,
    };
    const life = Math.max(120, laserTrail || 0);
    // Drop faded points (the trail being drawn keeps at least its tip).
    laserRef.current = laserRef.current
      .map((trail, i, all) => {
        const live = drawing && i === all.length - 1;
        // "Dot only": no trail, just the tip while it moves.
        if (!laserTrail)
          return live && trail.length ? [trail[trail.length - 1]!] : [];
        const kept = trail.filter((q) => now - q.t < life);
        return live && !kept.length && trail.length
          ? [trail[trail.length - 1]!]
          : kept;
      })
      .filter((trail) => trail.length);
    clearLive(ctx, null);
    if (!laserRef.current.length) return false;
    applyRegion(ctx, region);
    const px = 1 / scale;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.fillStyle = laserColor;
    const size = laserSize * px;
    for (const trail of laserRef.current) {
      const live = drawing && trail === laserRef.current[laserRef.current.length - 1];
      // While it is held still, the dot stays and only the trail behind it fades.
      const samples = laserSamples(trail, live ? Math.max(now, trail[trail.length - 1]!.t) : now, life, size * 0.3);
      if (live) samples[samples.length - 1]!.w = 1;
      // Soft glow, then a bright core; each is filled once, so nothing overlaps.
      for (const [alpha, half, dot] of [[0.25, 0.6, 1], [1, 0.24, 0.5]] as const) {
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        traceLaser(ctx, samples, half * size, dot * size);
        ctx.fill();
      }
    }
    ctx.restore();
    return true;
  };

  // ---- Shape points, size / angle readout ---------------------------------------------------
  /** A single selected straight-edged shape is edited by its points (line: 2, rectangle: 4…). */
  const editShape = useMemo(() => {
    if (!selection || selection.ids.size !== 1) return null;
    const stroke = page.strokes.find((s) => selection.ids.has(s.id));
    const shape = stroke ? shapeVertices(stroke) : null;
    return stroke && shape ? { stroke, shape } : null;
  }, [selection, page.strokes]);

  /** Moves the point handles during a drag (no React re-render per frame). */
  const placeVertexHandles = (
    vertices: Point[],
    stroke?: Stroke,
  ) => {
    const box = selectionBoxRef.current;
    if (!box || !selection) return;
    // The frame (and the menu on it) follows the shape while a point is dragged.
    const b = stroke ? strokeBounds(stroke) : selection.bounds;
    box.style.left = `${b.x * scale}px`;
    box.style.top = `${b.y * scale}px`;
    box.style.width = `${b.width * scale}px`;
    box.style.height = `${b.height * scale}px`;
    vertices.forEach((q, i) => {
      const el = box.querySelector<HTMLElement>(`[data-handle="v${i}"]`);
      if (!el) return;
      el.style.left = `${(q.x - b.x) * scale}px`;
      el.style.top = `${(q.y - b.y) * scale}px`;
    });
  };

  /** Tapping or dragging on the selection (generous area, so a thin line is easy to grab). */
  const onSelectionBody = (p: Point) => {
    if (!selection) return false;
    const pad = 12 / scale;
    const b = selection.bounds;
    const inBox =
      p.x >= b.x - pad &&
      p.x <= b.x + b.width + pad &&
      p.y >= b.y - pad &&
      p.y <= b.y + b.height + pad;
    if (!inBox) return false;
    if (!editShape || editShape.shape.closed) return true;
    // A line: only near the line itself, not the whole empty box around a diagonal.
    return strokeHit(editShape.stroke, p, pad);
  };

  const badgeRef = useRef<HTMLDivElement>(null);
  /** Size / angle readout; at the selection's centre, or at (left, top) in page CSS px. */
  const showBadge = (text: string, left?: number, top?: number) => {
    const el = badgeRef.current;
    if (!el) return;
    if (left === undefined || top === undefined) {
      const box = selectionBoxRef.current?.getBoundingClientRect();
      const page = containerRef.current?.getBoundingClientRect();
      if (!box || !page) return;
      left = box.left + box.width / 2 - page.left;
      top = box.top + box.height / 2 - page.top - 14;
    }
    el.textContent = text;
    el.style.display = "block";
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };
  const hideBadge = () => {
    if (badgeRef.current) badgeRef.current.style.display = "none";
  };

  /** How close (page units) the Pencil must come to a point for it to snap: ~12 screen px. */
  const snapRadius = () => Math.max(4, 12 / scale);

  /** Makes the live stroke a straight line a→b. */
  const setLine = (g: Gesture, a: Point, b: Point) => {
    const pr = g.shape?.pressure ?? 0.5;
    const pts = polylinePoints([a, b], false);
    g.points = pts.flatMap((q) => [q.x, q.y, pr]);
    for (const q of pts) growDirty(g, q.x, q.y);
    g.needsDraw = true;
  };

  /** Shows what a snapped line is aligned to (Drawboard-style guide). */
  const drawSnapGuide = (ctx: CanvasRenderingContext2D, g: Gesture) => {
    const snap = g.snap;
    if (!snap) return;
    const px = 1 / scale;
    ctx.save();
    ctx.strokeStyle = "#637381";
    ctx.fillStyle = "#637381";
    ctx.lineWidth = 1.5 * px;
    if (snap.kind === "end" || snap.kind === "mid") {
      ctx.beginPath();
      ctx.arc(snap.point.x, snap.point.y, 6 * px, 0, Math.PI * 2);
      ctx.stroke();
      if (snap.kind === "mid") {
        ctx.font = `${11 * px}px -apple-system, system-ui, sans-serif`;
        ctx.fillText("midpoint", snap.point.x + 9 * px, snap.point.y - 9 * px);
      }
    } else {
      const a = g.shape?.base[0];
      if (a) {
        // Dashed guide along the snapped direction, across the page.
        const dx = snap.point.x - a.x;
        const dy = snap.point.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const far = 2000;
        ctx.setLineDash([6 * px, 5 * px]);
        ctx.globalAlpha = 0.7;
        ctx.beginPath();
        ctx.moveTo(a.x - (dx / len) * far, a.y - (dy / len) * far);
        ctx.lineTo(a.x + (dx / len) * far, a.y + (dy / len) * far);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      if (snap.segment) {
        ctx.lineWidth = 3 * px;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.moveTo(snap.segment.a.x, snap.segment.a.y);
        ctx.lineTo(snap.segment.b.x, snap.segment.b.y);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      const label =
        snap.kind === "perpendicular"
          ? "⊥ 90°"
          : snap.kind === "parallel"
            ? "∥ parallel"
            : `${Math.round((((snap.degrees ?? 0) % 180) + 180) % 180)}°`;
      ctx.font = `${11 * px}px -apple-system, system-ui, sans-serif`;
      ctx.fillText(label, snap.point.x + 9 * px, snap.point.y - 9 * px);
    }
    ctx.restore();
  };

  const liveStroke = (g: Gesture, withPrediction: boolean): Stroke => {
    const highlighter = settings.tool === "highlighter";
    return {
      id: "live",
      tool: highlighter ? "highlighter" : "pen",
      color: highlighter ? settings.highlighterColor : settings.color,
      size: highlighter ? settings.highlighterSize : settings.penSize,
      points:
        withPrediction && !g.snapped ? g.points.concat(g.predicted) : g.points,
      hasPressure: g.hasPressure,
      createdAt: Date.now(),
      ...(highlighter
        ? settings.highlighterStyle?.opacity
          ? { penStyle: { opacity: settings.highlighterStyle.opacity } }
          : {}
        : { brush: settings.penBrush }),
      ...(!highlighter &&
      settings.penStyle &&
      Object.keys(settings.penStyle).length
        ? { penStyle: settings.penStyle }
        : {}),
      ...(!highlighter && settings.penDash ? { dash: settings.penDash } : {}),
    };
  };

  /** The shape or tape being dragged out, as it would be saved. */
  const dragItem = (g: Gesture, id = "live"): Stroke | null => {
    const a = g.moveStart;
    const b = g.scaleFrom;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 3) return null;
    if (g.kind === "tape")
      return makeTapeStroke(a, b, settings.tape.color, settings.tape.width, id);
    const s = settings.shape;
    return makeShapeStroke(
      s.kind,
      a,
      b,
      {
        color: s.color,
        size: s.size,
        dash: s.dash,
        fill: s.fill,
        fillOpacity: s.fillOpacity,
      },
      id,
    );
  };

  const growDirty = (g: Gesture, x: number, y: number) => {
    const pad = Math.max(settings.penSize, settings.highlighterSize) * 2 + 4;
    if (!g.dirty)
      g.dirty = { x: x - pad, y: y - pad, width: pad * 2, height: pad * 2 };
    else {
      const minX = Math.min(g.dirty.x, x - pad);
      const minY = Math.min(g.dirty.y, y - pad);
      const maxX = Math.max(g.dirty.x + g.dirty.width, x + pad);
      const maxY = Math.max(g.dirty.y + g.dirty.height, y + pad);
      g.dirty = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  };

  const clearLive = (ctx: CanvasRenderingContext2D, area: Rect | null) => {
    const region = regionRef.current;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (!area || !region) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      return;
    }
    ctx.clearRect(
      Math.floor((area.x - region.x) * region.k) - 2,
      Math.floor((area.y - region.y) * region.k) - 2,
      Math.ceil(area.width * region.k) + 4,
      Math.ceil(area.height * region.k) + 4,
    );
  };

  const renderLive = () => withInk(dark, paintLive);
  const paintLive = () => {
    frameRef.current = null;
    const g = gestureRef.current;
    const region = regionRef.current;
    const ctx = getLiveContext(
      liveRef.current && surfaceOf(liveRef.current, fastRef.current),
    );
    if (!ctx || !region) return;
    if (laserRef.current.length) {
      if (drawLaser(ctx, region)) requestRender();
      if (!g || g.kind === "laser") return;
    }
    if (!g) {
      // The two layers may not reach the screen together: clear this one a frame later.
      if (liveHoldRef.current > 0) {
        liveHoldRef.current--;
        requestRender();
        return;
      }
      liveStaleRef.current = false;
      clearLive(ctx, null);
      return;
    }

    if (g.kind === "ink") {
      if (
        settings.shapeSnap &&
        !g.snapped &&
        Date.now() - g.holdSince > HOLD_TO_SNAP_MS &&
        g.points.length > 12
      ) {
        const pts: Point[] = [];
        let pressure = 0;
        for (let i = 0; i < g.points.length; i += 3) {
          pts.push({ x: g.points[i]!, y: g.points[i + 1]! });
          pressure += g.points[i + 2]!;
        }
        const shape = recognizeShape(pts);
        if (shape) {
          const avg = pressure / pts.length;
          g.points = shape.points.flatMap((p) => [p.x, p.y, avg]);
          for (const p of shape.points) growDirty(g, p.x, p.y);
          g.snapped = true;
          g.shape = {
            kind: shape.kind,
            base: shape.points,
            from: pts[pts.length - 1]!,
            pressure: avg,
          };
          if (shape.kind === "line") {
            g.guides = buildGuides(page.strokes);
            // Start the line exactly on a nearby end / midpoint, so lines connect.
            const start = snapToPoint(shape.points[0]!, g.guides, snapRadius());
            const a = start?.point ?? shape.points[0]!;
            const end = shape.points[shape.points.length - 1]!;
            g.shape.base = [a, end];
            setLine(g, a, end);
          }
          pencilHaptic(
            "pathCompleted",
            g.origin.left + pts[pts.length - 1]!.x * scale,
            g.origin.top + pts[pts.length - 1]!.y * scale,
          );
          g.needsDraw = true;
        } else {
          g.holdSince = Infinity; // don't retry on every frame
        }
      }
      if (g.needsDraw) {
        const start = performance.now();
        clearLive(ctx, g.guides || liveStaleRef.current ? null : g.dirty);
        liveStaleRef.current = false;
        applyRegion(ctx, region);
        if (g.snap) drawSnapGuide(ctx, g);
        drawStroke(ctx, liveStroke(g, true), true);
        g.needsDraw = false;
        if (diagnostics.enabled)
          recordFrame(
            performance.now() - start,
            performance.now() - g.lastSampleAt,
          );
      }
      // Keep ticking while the pen is down so hold-to-snap fires even without movement.
      requestRender();
      return;
    }

    clearLive(ctx, null);
    applyRegion(ctx, region);
    if (g.kind === "shape" || g.kind === "tape") {
      const item = dragItem(g);
      if (item) drawStroke(ctx, item, true);
      if (item && g.kind === "shape") {
        const b = strokeBounds(item);
        showBadge(
          `${Math.round(b.width)} × ${Math.round(b.height)}`,
          (b.x + b.width / 2) * scale,
          b.y * scale - 22,
        );
      }
    } else if (g.kind === "lasso" && g.lasso.length > 1) {
      ctx.setLineDash([6 / scale, 5 / scale]);
      ctx.lineWidth = 1.5 / scale;
      // Dotted grey line with a soft fill.
      ctx.strokeStyle = dark ? "#919eab" : "#637381";
      ctx.fillStyle = dark ? "rgba(145, 158, 171, 0.16)" : "rgba(99, 115, 129, 0.1)";
      ctx.beginPath();
      g.lasso.forEach((p, i) =>
        i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y),
      );
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (g.kind === "move" && selection) {
      if (g.moveGuides.length) {
        ctx.save();
        ctx.strokeStyle = "#919eab";
        ctx.lineWidth = 1 / scale;
        ctx.setLineDash([5 / scale, 4 / scale]);
        ctx.beginPath();
        for (const guide of g.moveGuides) {
          if (guide.axis === "x") {
            ctx.moveTo(guide.at, 0);
            ctx.lineTo(guide.at, page.height);
          } else {
            ctx.moveTo(0, guide.at);
            ctx.lineTo(page.width, guide.at);
          }
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.translate(g.offset.x, g.offset.y);
      drawStrokes(ctx, page.strokes.filter((s) => selection.ids.has(s.id)));
      setBoxTransform(
        `translate(${g.offset.x * scale}px, ${g.offset.y * scale}px)`,
      );
    } else if (g.kind === "scale" && selection) {
      ctx.translate(g.anchor.x, g.anchor.y);
      ctx.scale(g.sx, g.sy);
      ctx.translate(-g.anchor.x, -g.anchor.y);
      drawStrokes(ctx, page.strokes.filter((s) => selection.ids.has(s.id)));
      const b = selection.bounds;
      setBoxTransform(
        `scale(${g.sx}, ${g.sy})`,
        `${(g.anchor.x - b.x) * scale}px ${(g.anchor.y - b.y) * scale}px`,
      );
      showBadge(
        `${Math.round(b.width * g.sx)} × ${Math.round(b.height * g.sy)}`,
      );
    } else if (g.kind === "rotate" && selection) {
      ctx.translate(g.anchor.x, g.anchor.y);
      ctx.rotate(g.angle);
      ctx.translate(-g.anchor.x, -g.anchor.y);
      drawStrokes(ctx, page.strokes.filter((s) => selection.ids.has(s.id)));
      setBoxTransform(`rotate(${g.angle}rad)`, "50% 50%");
      // Angle readout, like Drawboard: -180° … 180°.
      let deg = Math.round((g.angle * 180) / Math.PI) % 360;
      if (deg > 180) deg -= 360;
      if (deg <= -180) deg += 360;
      showBadge(`${deg}°`);
    } else if (g.kind === "vertex" && g.vertex) {
      const v = g.vertex;
      // live = true: draw the new outline (the saved outline for this id is the old shape).
      drawStroke(
        ctx,
        v.line ? strokeAlong(v.stroke, v.line, v.stroke.id) : v.stroke,
        true,
      );
      if (g.snap) {
        g.shape = {
          kind: "line",
          base: [v.shape.vertices[1 - v.index]!],
          from: { x: 0, y: 0 },
          pressure: 0.5,
        };
        drawSnapGuide(ctx, g);
        g.shape = null;
      }
    } else if (g.kind === "erase" && g.pieces.size) {
      for (const pieces of g.pieces.values())
        drawStrokes(ctx, pieces);
    }
  };

  /** Moves the selection frame with the ink during a drag (no React re-render per frame). */
  const setBoxTransform = (transform: string, origin = "0 0") => {
    const box = selectionBoxRef.current;
    if (!box) return;
    box.style.transformOrigin = origin;
    box.style.transform = transform;
    // The menu hides while the selection is being moved, resized or rotated.
    box.classList.toggle("transforming", !!transform);
  };

  /** Paints strokes on the ink layer right away, so nothing blinks while the save completes. */
  const paintNow = (strokes: Stroke[]) => {
    const ctx = inkRef.current?.getContext("2d");
    const region = regionRef.current;
    if (!ctx || !region) return;
    withInk(dark, () => drawAdded(ctx, page.strokes, region, hiddenRef.current, strokes));
    for (const s of strokes) paintedRef.current.ids.add(s.id);
  };

  // A new selection (or new bounds) resets the frame's drag transform.
  useLayoutEffect(() => {
    setBoxTransform("");
  }, [selection]);

  /**
   * Keeps the selection menu (and its pop-up panel) fully on screen: above the selection if it
   * fits, else below it, else floating inside the visible area. Never under a floating tool bar.
   */
  /**
   * The part of the screen where floating menus may go: the visible page area (without scroll
   * bars), above the on-screen keyboard, and not under a floating tool bar.
   */
  const visibleBounds = () => {
    const view = (scroller ?? document.documentElement).getBoundingClientRect();
    // Inner size (without scroll bars): a menu must never make the page scroll sideways.
    const innerRight = scroller ? view.left + scroller.clientWidth : view.right;
    const innerBottom = scroller
      ? view.top + scroller.clientHeight
      : view.bottom;
    let top = Math.max(view.top, 0) + 8;
    let bottom = Math.min(innerBottom, window.innerHeight) - 8;
    let left = Math.max(view.left, 0) + 8;
    let right = Math.min(innerRight, window.innerWidth) - 8;
    // The iPad keyboard covers the bottom of the screen without changing the window size.
    const vv = window.visualViewport;
    if (vv) {
      top = Math.max(top, vv.offsetTop + 8);
      bottom = Math.min(bottom, vv.offsetTop + vv.height - 8);
    }
    // The buttons floating in the top corners.
    const corners = scroller?.closest(".editor")?.querySelector(".editor-top")?.getBoundingClientRect();
    if (corners?.height) top = Math.max(top, corners.bottom + 8);
    const palette = document.querySelector<HTMLElement>(
      ".tool-palette.floating:not(.minimized)",
    );
    if (palette) {
      const p = palette.getBoundingClientRect();
      if (palette.classList.contains("side-top"))
        top = Math.max(top, p.bottom + 8);
      else if (palette.classList.contains("side-bottom"))
        bottom = Math.min(bottom, p.top - 8);
      else if (palette.classList.contains("side-left"))
        left = Math.max(left, p.right + 8);
      else if (palette.classList.contains("side-right"))
        right = Math.min(right, p.left - 8);
    }
    return { top, bottom, left, right };
  };

  /** The text formatting bar: above the text box if it fits, else below, else inside the screen. */
  const placeFormatBar = () => {
    const bar = formatBarRef.current;
    const editor = textEditorRef.current;
    if (!bar || !editor) return;
    const { top, bottom, left, right } = visibleBounds();
    bar.style.left = "0px";
    bar.style.maxWidth = `${Math.max(200, right - left)}px`;
    const e = editor.getBoundingClientRect();
    const h = bar.offsetHeight;
    const above = e.top - h - 10;
    const below = e.bottom + 10;
    const y =
      above >= top
        ? above
        : below + h <= bottom
          ? below
          : Math.max(top, Math.min(bottom - h, above));
    bar.style.top = `${y - e.top}px`;
    const r = bar.getBoundingClientRect();
    let dx = 0;
    if (r.right > right) dx = right - r.right;
    if (r.left + dx < left) dx = left - r.left;
    bar.style.left = `${dx}px`;
  };

  const placeMenu = () => {
    const menu = menuRef.current;
    const box = selectionBoxRef.current;
    if (!menu || !box) return;
    menu.style.transform = "";
    menu.style.left = "0px";
    const { top, bottom, left, right } = visibleBounds();
    // Never wider than the visible area (it wraps onto two rows instead).
    menu.style.maxWidth = `${Math.max(200, right - left)}px`;
    const b = box.getBoundingClientRect();
    const h = menu.offsetHeight;
    const above = b.top - h - 12;
    // Below the selection means below its rotate handle.
    const below = b.bottom + 46;
    const y =
      above >= top
        ? above
        : below + h <= bottom
          ? below
          : Math.max(top, Math.min(bottom - h, above));
    menu.style.top = `${y - b.top}px`;
    const r = menu.getBoundingClientRect();
    let dx = 0;
    if (r.right > right) dx = right - r.right;
    if (r.left + dx < left) dx = left - r.left;
    // Moved with `left` (not a transform), so it never widens the scrollable area.
    if (dx) menu.style.left = `${dx}px`;
    const panel = menu.querySelector<HTMLElement>(".sel-panel");
    if (panel) {
      panel.classList.remove("up");
      panel.style.left = "0px";
      if (
        panel.getBoundingClientRect().bottom > bottom &&
        y - panel.offsetHeight - 6 >= top
      )
        panel.classList.add("up");
      const pr = panel.getBoundingClientRect();
      let px = 0;
      if (pr.right > right) px = right - pr.right;
      if (pr.left + px < left) px = left - pr.left;
      if (px) panel.style.left = `${px}px`;
    }
  };
  const placeMenuRef = useRef(placeMenu);
  placeMenuRef.current = placeMenu;
  const placeFormatBarRef = useRef(placeFormatBar);
  placeFormatBarRef.current = placeFormatBar;
  useLayoutEffect(() => {
    if (selection || lockedPick) placeMenu();
    if (textEditRef.current) placeFormatBar();
  });
  // Follow scrolling, resizing and the keyboard while something is selected or being typed.
  const floating = !!selection || !!lockedPick || !!textEditOpen;
  useEffect(() => {
    if (!floating) return;
    let raf: number | null = null;
    const onMove = () => {
      if (raf == null)
        raf = requestAnimationFrame(() => {
          raf = null;
          placeMenuRef.current();
          placeFormatBarRef.current();
        });
    };
    const vv = window.visualViewport;
    scroller?.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    vv?.addEventListener("resize", onMove);
    vv?.addEventListener("scroll", onMove);
    return () => {
      scroller?.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
      vv?.removeEventListener("resize", onMove);
      vv?.removeEventListener("scroll", onMove);
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, [floating, scroller]);

  const requestRender = () => {
    if (frameRef.current == null)
      frameRef.current = requestAnimationFrame(renderLive);
  };

  /** New samples of a line being written: shown at once with high refresh ink on. */
  const renderInk = () => {
    const now = performance.now();
    if (!fastRef.current || now - lastLiveDraw.current < 6) {
      requestRender();
      return;
    }
    lastLiveDraw.current = now;
    keepScreenFast();
    if (frameRef.current != null) cancelAnimationFrame(frameRef.current);
    renderLive();
  };

  /** What the eraser may touch: never pictures or text; only highlighter if so set. */
  const erasable = (s: Stroke) =>
    !s.locked &&
    s.tool !== "image" &&
    s.tool !== "text" &&
    s.tool !== "audio" &&
    (!settings.eraseHighlighterOnly || s.tool === "highlighter");

  const eraseAt = (g: Gesture, p: Point) => {
    const radius = settings.eraserSize / 2;
    let changed = false;
    if (settings.eraserMode === "partial") {
      for (const s of page.strokes) {
        if (!erasable(s)) continue;
        if (s.tool === "tape") {
          // Tape comes off whole.
          if (
            !g.erased.has(s.id) &&
            !g.pieces.has(s.id) &&
            strokeHit(s, p, radius)
          ) {
            g.pieces.set(s.id, []);
            hiddenRef.current.add(s.id);
            changed = true;
          }
          continue;
        }
        const current = g.pieces.get(s.id) ?? (g.erased.has(s.id) ? [] : [s]);
        let touched = false;
        const next: Stroke[] = [];
        for (const piece of current) {
          const result = eraseFromStroke(piece, p, radius, newId);
          if (result) touched = true;
          next.push(...(result ?? [piece]));
        }
        if (touched) {
          g.pieces.set(s.id, next);
          hiddenRef.current.add(s.id);
          changed = true;
        }
      }
      if (changed) {
        paintInk(true);
        requestRender();
      }
      return;
    }
    for (const s of page.strokes) {
      if (!erasable(s)) continue;
      if (!g.erased.has(s.id) && strokeHit(s, p, radius)) {
        g.erased.add(s.id);
        hiddenRef.current.add(s.id);
        changed = true;
      }
    }
    if (changed) paintInk(true);
  };

  // ---- Pencil hover (iPad Pro with Apple Pencil 2 / Pro) --------------------------------
  const endHover = () => {
    if (hoverRef.current?.timer != null) clearTimeout(hoverRef.current.timer);
    hoverRef.current = null;
    hideHoverCursor();
  };

  /** The topmost stroke under a point (for tap / long-press selection). */
  const strokeAt = (p: Point): Stroke | undefined => {
    const radius = Math.max(5, 12 / scale);
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const s = page.strokes[i]!;
      // (Pins are buttons of their own, and may be switched off.)
      if (isSelectable(s) && s.tool !== "audio" && strokeHit(s, p, radius)) return s;
    }
    return undefined;
  };

  /** The topmost locked item under a point (long-press it to unlock). */
  const lockedAt = (p: Point): Stroke | undefined => {
    const radius = Math.max(5, 12 / scale);
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const s = page.strokes[i]!;
      if (s.locked && !s.flat && strokeHit(s, p, radius)) return s;
    }
    return undefined;
  };
  /** The locked item a tap here picks: one with nothing editable on top of it. */
  const unlockableAt = (p: Point, hit: Stroke | undefined): Stroke | undefined => {
    const radius = Math.max(5, 12 / scale);
    const from = hit ? page.strokes.indexOf(hit) + 1 : 0;
    for (let i = page.strokes.length - 1; i >= from; i--) {
      const s = page.strokes[i]!;
      if (isUnlockable(s) && strokeHit(s, p, radius)) return s;
    }
    return undefined;
  };

  /** The topmost tape under a point. */
  const tapeAt = (p: Point): Stroke | undefined => {
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const s = page.strokes[i]!;
      if (s.tool === "tape" && strokeHit(s, p, 2)) return s;
    }
    return undefined;
  };

  /** Peek under tape, or cover it up again (this device, this session only). */
  // Flashcard mode reveals and covers tape from outside the page.
  useEffect(() => {
    const repaint = () => paintInk(true);
    window.addEventListener(TAPE_CHANGE, repaint);
    return () => window.removeEventListener(TAPE_CHANGE, repaint);
  }, [paintInk]);

  const toggleTape = (s: Stroke) => {
    if (revealedTape.has(s.id)) revealedTape.delete(s.id);
    else revealedTape.add(s.id);
    paintInk(true);
  };

  /** The topmost text box under a point. */
  const textAt = (p: Point): Stroke | undefined => {
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const s = page.strokes[i]!;
      if (s.tool === "text" && !s.locked && strokeHit(s, p, 2)) return s;
    }
    return undefined;
  };

  /** Selects items (whole groups), or clears the selection when none are left. */
  const selectIds = (ids: Iterable<string>) => {
    const all = expandGroups(page.strokes, ids);
    const picked = page.strokes.filter((x) => all.has(x.id));
    const bounds = unionRects(picked.map(strokeBounds));
    setSelection(
      picked.length && bounds
        ? { ids: new Set(picked.map((x) => x.id)), bounds }
        : null,
    );
  };
  const selectStroke = (s: Stroke) => selectIds([s.id]);
  /** Frames locked items (whole groups), to unlock or flatten them. */
  const pickLocked = (items: Stroke[]) => {
    const all = expandGroups(page.strokes, items.map((s) => s.id));
    const picked = page.strokes.filter((s) => all.has(s.id) && s.locked && !s.flat);
    const bounds = unionRects(picked.map(strokeBounds));
    setSelection(null);
    if (bounds) setLockedPick({ ids: new Set(picked.map((s) => s.id)), bounds });
  };

  const cancelPress = () => {
    if (pressRef.current) clearTimeout(pressRef.current.timer);
    pressRef.current = null;
  };

  const onHover = (e: React.PointerEvent<HTMLDivElement>) => {
    noteHover();
    const tool = settings.tool;
    // Preview exactly where (and how big) ink will land.
    const size =
      tool === "laser"
        ? (settings.pointer?.laserSize ?? 10)
        : tool === "eraser"
          ? settings.eraserSize * scale
          : tool === "highlighter"
            ? settings.highlighterSize * scale
            : tool === "tape"
              ? settings.tape.width * scale
              : tool === "shape"
                ? 11
                : settings.penSize * scale;
    if (tool === "eraser" || settings.hoverPreview !== false) {
      showHoverCursor(e.nativeEvent, {
        tool,
        size,
        variant: settings.pointer?.cursor,
        color:
          tool === "highlighter"
            ? settings.highlighterColor
            : tool === "laser"
              ? (settings.pointer?.laserColor ?? "#ff3b30")
              : tool === "tape"
                ? settings.tape.color
                : tool === "shape"
                  ? displayColor(settings.shape.color, dark)
                  : displayColor(settings.color, dark),
      });
    } else {
      hideHoverCursor();
    }

    // Hover-hold palette, but never right after writing (pausing between words isn't a request).
    if (!settings.hoverPalette || !onHoverHold || penActiveWithin(1200)) return;
    const h = hoverRef.current;
    if (!h || Math.hypot(e.clientX - h.x, e.clientY - h.y) > 6) {
      if (h?.timer != null) clearTimeout(h.timer);
      const { clientX, clientY } = e;
      hoverRef.current = {
        x: clientX,
        y: clientY,
        timer: window.setTimeout(() => {
          endHover();
          onHoverHold(clientX, clientY);
        }, HOVER_HOLD_MS),
      };
    }
  };

  useEffect(() => endHover, []);

  const beside = useContext(OpenBeside);
  /** The link to another page at this spot, in an imported PDF or a planner. */
  const pageLinkAt = (at: Point): FollowRequest | undefined => {
    const area = background && pdfLinkAreas.find((a) => a.pageIndex !== undefined && rectContains(a, at));
    if (area) return { kind: "pdfPage", fileId: background.fileId, pageIndex: area.pageIndex! };
    const day = page.strokes.find((s) => s.link && isPlannerLayout(s) && rectContains(strokeBounds(s), at));
    return day && canOpenBeside(day) ? linkFrom(day.link!, page.id) : undefined;
  };
  const canOpenBeside = (s: Stroke) => s.link?.kind === "page" || s.link?.kind === "notebook";
  /** Press and hold on a link: where to open it. */
  const openLinkMenu = (at: Point, link: FollowRequest | undefined): boolean => {
    if (!link || !beside) return false;
    navigator.vibrate?.(10);
    setCanvasMenu({ ...at, link });
    return true;
  };
  /** Press and hold on a row of a template page: open, rename or delete it. */
  const openRowMenu = (at: Point): boolean => {
    const row = rowAt(page.strokes, at);
    if (!row || (row.kind === "exam" && !row.name && !canName(row))) return false;
    navigator.vibrate?.(10);
    const side = 130 / scale;
    setCanvasMenu({ x: Math.min(page.width - side, Math.max(side, at.x)), y: at.y, row });
    return true;
  };
  /** Holding the number or name in a row: the buttons over them do not reach onPointerDown. */
  const linkHold = useRef<{ timer: number; x: number; y: number; held: boolean } | null>(null);
  const endLinkHold = () => {
    if (linkHold.current) clearTimeout(linkHold.current.timer);
  };
  useEffect(() => endLinkHold, []);
  /** For a link button: holding it opens a menu, a tap follows the link. */
  const linkButton = (s: Stroke) => ({
    onPointerDown: (e: React.PointerEvent) => {
      endLinkHold();
      const box = containerRef.current!.getBoundingClientRect();
      const at = { x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale };
      const hold = { timer: 0, x: e.clientX, y: e.clientY, held: false };
      hold.timer = window.setTimeout(
        () => (hold.held = openRowMenu(at) || openLinkMenu(at, canOpenBeside(s) ? linkFrom(s.link!, page.id) : undefined)),
        LONG_PRESS_MS,
      );
      linkHold.current = hold;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = linkHold.current;
      if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 10) endLinkHold();
    },
    onPointerUp: endLinkHold,
    onPointerCancel: endLinkHold,
    onPointerLeave: endLinkHold,
    onClick: () => {
      if (linkHold.current?.held) linkHold.current = null; // the menu is open
      else followLink(linkFrom(s.link!, page.id));
    },
  });

  // ---- Pointer input (on the page itself; canvases only display) --------------------------
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isControl(e.target)) return; // menus, buttons, sliders: not writing
    endHover();
    const native = e.nativeEvent;
    if (diagnostics.enabled) {
      diagnostics.pointerType = e.pointerType;
      diagnostics.coalescedSupported =
        typeof native.getCoalescedEvents === "function";
      diagnostics.predictedSupported =
        typeof native.getPredictedEvents === "function";
    }
    if (e.pointerType === "pen") notePen(true, e);
    const handle = (e.target as Element)
      .closest("[data-handle]")
      ?.getAttribute("data-handle") as Handle | null;
    const box = containerRef.current!.getBoundingClientRect();
    const at = {
      x: (e.clientX - box.left) / scale,
      y: (e.clientY - box.top) / scale,
    };
    // The hand only moves the page (NotebookEditor does that). A tap may follow a link or peek
    // under tape, but nothing is drawn, selected or changed. The same while the place
    // for audio is being chosen.
    if (settings.tool === "hand" || getAudioPlacing()?.notebookId === page.notebookId) {
      cancelPress();
      if (
        e.pointerType === "touch" &&
        (isPalmSized(e) || penActiveWithin(PALM_GUARD_MS))
      )
        return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const { clientX: x, clientY: y, pointerId: id } = e;
      pressRef.current = { id, x, y, at, t: performance.now(), timer: 0 };
      return;
    }
    const onSelection =
      !!selection && (!!handle || rectContains(selection.bounds, at));
    // The writing hand: never selects, opens menus or draws. A finger may still grab the
    // selection right after the Pencil made it, just not while the Pencil is down.
    if (
      e.pointerType === "touch" &&
      (isPalmSized(e) || penActiveWithin(onSelection ? 0 : PALM_GUARD_MS))
    )
      return;
    // Fingers scroll/zoom (handled by the editor) unless finger drawing is on — but a finger
    // may always move or resize a selection.
    if (e.pointerType === "touch" && !settings.fingerDraws && !onSelection) {
      // Tap ink with a finger to select it (like Drawboard), or long-press it (like Apple Notes).
      cancelPress();
      if (!onRequestSelect) return;
      const resting = likelyPalm(e); // a hand resting beside the ink is not a long press
      pressRef.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        at,
        t: performance.now(),
        timer: window.setTimeout(() => {
          pressRef.current = null;
          if (resting || penActiveWithin(PALM_GUARD_MS)) return;
          const hit = strokeAt(at);
          if (!hit) {
            if (openRowMenu(at)) return;
            const locked = lockedAt(at);
            setCanvasMenu({ ...at, lockedId: locked?.id, link: beside ? pageLinkAt(at) : undefined });
            return;
          }
          selectStroke(hit);
          onRequestSelect();
          navigator.vibrate?.(10);
        }, LONG_PRESS_MS),
      };
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    paintNowIfQueued(paintKey); // zoomed a moment ago: sharp before writing on it
    if (gestureRef.current || !regionRef.current) return;
    if (lockedPick) setLockedPick(null);
    e.preventDefault();
    e.stopPropagation();
    try {
      containerRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Capture is an optimisation (keeps strokes going past the page edge); never let it block ink.
    }

    const rect = containerRef.current!.getBoundingClientRect();
    const origin = { left: rect.left, top: rect.top };
    const p = {
      x: (e.clientX - origin.left) / scale,
      y: (e.clientY - origin.top) / scale,
    };
    const g: Gesture = {
      filter: new InkFilter(e.clientX, e.clientY, e.timeStamp),
      pointerId: e.pointerId,
      kind: "ink",
      origin,
      points: [p.x, p.y, pressureOf(native)],
      hasPressure: e.pointerType === "pen",
      predicted: [],
      dirty: null,
      needsDraw: true,
      lastSampleAt: performance.now(),
      holdAnchor: p,
      holdSince: Date.now(),
      snapped: false,
      erased: new Set(),
      lasso: [p],
      moveStart: p,
      offset: { x: 0, y: 0 },
      shape: null,
      pieces: new Map(),
      anchor: p,
      scaleFrom: p,
      sx: 1,
      sy: 1,
      axis: { x: true, y: true },
      vertex: null,
      startAngle: 0,
      angle: 0,
      startedAt: performance.now(),
      guides: null,
      snap: null,
      moveTargets: null,
      moveGuides: [],
      guideEdge: null,
    };
    growDirty(g, p.x, p.y);

    if (handle === "rotate" && selection) {
      const b = selection.bounds;
      g.kind = "rotate";
      g.anchor = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      g.startAngle = Math.atan2(p.y - g.anchor.y, p.x - g.anchor.x);
      for (const id of selection.ids) hiddenRef.current.add(id);
      paintInk(true);
    } else if (handle?.startsWith("v") && selection && editShape) {
      // Drag one point of the shape.
      g.kind = "vertex";
      g.vertex = {
        index: Number(handle.slice(1)),
        shape: editShape.shape,
        stroke: editShape.stroke,
        current: editShape.shape.vertices,
      };
      g.guides = buildGuides(page.strokes, selection.ids);
      hiddenRef.current.add(editShape.stroke.id);
      paintInk(true);
    } else if (handle && handle !== "rotate" && selection) {
      const b = selection.bounds;
      const x0 = b.x;
      const x1 = b.x + b.width;
      const y0 = b.y;
      const y1 = b.y + b.height;
      const xm = b.x + b.width / 2;
      const ym = b.y + b.height / 2;
      // [dragged point, fixed point, stretches x, stretches y]
      const spec: Record<Corner | Side, [Point, Point, boolean, boolean]> = {
        nw: [{ x: x0, y: y0 }, { x: x1, y: y1 }, true, true],
        ne: [{ x: x1, y: y0 }, { x: x0, y: y1 }, true, true],
        se: [{ x: x1, y: y1 }, { x: x0, y: y0 }, true, true],
        sw: [{ x: x0, y: y1 }, { x: x1, y: y0 }, true, true],
        n: [{ x: xm, y: y0 }, { x: xm, y: y1 }, false, true],
        s: [{ x: xm, y: y1 }, { x: xm, y: y0 }, false, true],
        e: [{ x: x1, y: ym }, { x: x0, y: ym }, true, false],
        w: [{ x: x0, y: ym }, { x: x1, y: ym }, true, false],
      };
      const [from, anchor, ax, ay] = spec[handle as Corner | Side];
      g.kind = "scale";
      g.anchor = anchor;
      g.scaleFrom = from;
      g.axis = { x: ax, y: ay };
      for (const id of selection.ids) hiddenRef.current.add(id);
      paintInk(true);
    } else if (selection && settings.tool !== "eraser" && onSelectionBody(p)) {
      g.kind = "move";
      g.moveTargets = guideTargets(page.strokes, selection.ids, page);
      g.across = DragAcross.from(containerRef.current!, selectedStrokes(), p);
      for (const id of selection.ids) hiddenRef.current.add(id);
      paintInk(true);
    } else if (settings.tool === "laser") {
      g.kind = "laser";
      laserRef.current.push([{ ...p, t: performance.now() }]);
    } else if (
      settings.tool === "shape" ||
      settings.tool === "tape" ||
      settings.tool === "text"
    ) {
      if (selection) setSelection(null);
      g.kind = settings.tool;
      g.moveStart = p;
      g.scaleFrom = p;
    } else if (settings.tool === "lasso") {
      setSelection(null);
      g.kind = "lasso";
    } else {
      if (selection) setSelection(null);
      if (settings.tool === "eraser") {
        g.kind = "erase";
        eraseAt(g, p);
      }
    }
    // Started next to the ruler or protractor: the stroke follows its edge.
    const drawingGuide = getGuide();
    if (g.kind === "ink" && drawingGuide) {
      const edge = edgeNear(drawingGuide, { x: e.clientX, y: e.clientY });
      if (edge) {
        g.guideEdge = edge;
        g.holdSince = Infinity; // no hold-to-snap shapes along a ruler
        const q = guidedPoint(g, e.clientX, e.clientY);
        g.points = [q.x, q.y, pressureOf(native)];
      }
    }
    gestureRef.current = g;
    requestRender();
  };

  /** A client point moved onto the guide edge, in page units. */
  const guidedPoint = (g: Gesture, clientX: number, clientY: number): Point => {
    const inset =
      ((settings.tool === "highlighter"
        ? settings.highlighterSize
        : settings.penSize) *
        scale) /
      2;
    const q = g.guideEdge
      ? projectOnEdge(g.guideEdge, { x: clientX, y: clientY }, inset)
      : { x: clientX, y: clientY };
    return {
      x: (q.x - g.origin.left) / scale,
      y: (q.y - g.origin.top) / scale,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    if (
      press &&
      press.id === e.pointerId &&
      Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10
    )
      cancelPress();
    const g = gestureRef.current;
    if (diagnostics.enabled && e.pointerType === "pen") {
      const n = e.nativeEvent as PointerEvent & {
        altitudeAngle?: number;
        azimuthAngle?: number;
      };
      if (e.buttons === 0) diagnostics.hover = "yes";
      const deg = (r: number) => Math.round((r * 180) / Math.PI);
      diagnostics.tilt =
        n.altitudeAngle != null
          ? `altitude ${deg(n.altitudeAngle)}° azimuth ${deg(n.azimuthAngle ?? 0)}°`
          : `x ${e.tiltX} y ${e.tiltY}`;
      diagnostics.twist = e.twist;
    }
    if (!g && e.pointerType === "pen" && e.buttons === 0) {
      // Over a menu the Pencil is pointing at controls: no ink cursor, no hover palette.
      if (isControl(e.target)) endHover();
      else onHover(e);
      return;
    }
    // Only contact counts for palm rejection; a hovering Pencil must not block finger scrolling.
    if (e.pointerType === "pen" && e.buttons > 0) notePen(undefined, e);
    if (!g || g.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const native = e.nativeEvent;
    // Coalesced events carry every digitizer sample between frames — the key to precise ink.
    const samples = native.getCoalescedEvents?.() ?? [];
    const events = samples.length ? samples : [native];
    if (diagnostics.enabled) {
      recordEvent(events.length);
      diagnostics.pressure = Math.round(native.pressure * 100) / 100;
    }

    const times =
      g.kind === "ink" ? g.filter.times(events.map((ev) => ev.timeStamp)) : [];
    for (const [i, ev] of events.entries()) {
      const p = {
        x: (ev.clientX - g.origin.left) / scale,
        y: (ev.clientY - g.origin.top) / scale,
      };
      switch (g.kind) {
        case "ink":
          if (g.snapped) {
            if (g.shape?.kind === "line") {
              const a = g.shape.base[0]!;
              const snap = g.guides
                ? snapLineEnd(a, p, g.guides, snapRadius())
                : null;
              if (snap && !sameSnap(snap, g.snap)) {
                pencilHaptic(
                  "alignment",
                  g.origin.left + snap.point.x * scale,
                  g.origin.top + snap.point.y * scale,
                );
              }
              g.snap = snap;
              setLine(g, a, snap?.point ?? p);
            } else if (g.shape) {
              const pts = adjustShape(
                g.shape.kind,
                g.shape.base,
                g.shape.from,
                p,
              );
              const pr = g.shape.pressure;
              g.points = pts.flatMap((q) => [q.x, q.y, pr]);
              for (const q of pts) growDirty(g, q.x, q.y);
              g.needsDraw = true;
            }
            break;
          }
          if (g.guideEdge) {
            if (g.guideEdge.kind === "corner") {
              // From the protractor's centre: along the arm or the flat side, whichever way it goes.
              g.guideEdge = chooseRay(g.guideEdge, { x: ev.clientX, y: ev.clientY });
              if (g.guideEdge.kind === "corner") break;
            }
            const q = guidedPoint(g, ev.clientX, ev.clientY);
            g.points.push(q.x, q.y, pressureOf(ev));
            growDirty(g, q.x, q.y);
            break;
          }
          {
            const s = g.filter.add(ev.clientX, ev.clientY, times[i]!);
            const x = (s.x - g.origin.left) / scale;
            const y = (s.y - g.origin.top) / scale;
            g.points.push(x, y, pressureOf(ev));
            growDirty(g, x, y);
          }
          if (Math.hypot(p.x - g.holdAnchor.x, p.y - g.holdAnchor.y) > 3) {
            g.holdAnchor = p;
            g.holdSince = Date.now();
          }
          break;
        case "erase":
          eraseAt(g, p);
          break;
        case "lasso":
          if (settings.lasso?.mode === "rect") {
            const a = g.moveStart;
            g.lasso = [a, { x: p.x, y: a.y }, p, { x: a.x, y: p.y }];
          } else g.lasso.push(p);
          break;
        case "laser":
          laserRef.current[laserRef.current.length - 1]?.push({
            ...p,
            // The Pencil reports several points at once: each has its own time.
            t: Math.min(ev.timeStamp || Infinity, performance.now()),
          });
          break;
        case "move":
          // Over the other notebook: a copy follows the pointer, and the ink waits at its place.
          if (g.across?.move(ev.clientX, ev.clientY)) {
            g.offset = { x: 0, y: 0 };
            g.moveGuides = [];
          } else {
            const raw = { x: p.x - g.moveStart.x, y: p.y - g.moveStart.y };
            if (selection && g.moveTargets) {
              const snapped = snapMove(
                selection.bounds,
                raw,
                g.moveTargets,
                Math.max(3, 8 / scale),
              );
              g.offset = snapped.offset;
              g.moveGuides = snapped.guides;
            } else g.offset = raw;
          }
          break;
        case "shape":
        case "tape":
        case "text":
          g.scaleFrom = p;
          break;
        case "rotate": {
          let angle =
            Math.atan2(p.y - g.anchor.y, p.x - g.anchor.x) - g.startAngle;
          // Snap to every 15° (0°, 15°, 30°, 45°, 90°…) when close, with a Pencil tick.
          const step = Math.PI / 12;
          const snapped = Math.round(angle / step) * step;
          const isSnapped =
            Math.abs(angle - snapped) < (ROTATE_SNAP_DEG * Math.PI) / 180;
          if (isSnapped) {
            if (Math.abs(snapped - g.angle) > 1e-6)
              pencilHaptic("alignment", ev.clientX, ev.clientY);
            angle = snapped;
          }
          g.angle = angle;
          break;
        }
        case "scale": {
          // Free resize: width and height stretch separately (corners), or one of them (sides).
          const stretch = (from: number, anchor: number, to: number) => {
            const d0 = from - anchor;
            if (Math.abs(d0) < 2) return 1; // a flat line has no height to stretch
            return Math.min(20, Math.max(0.05, (to - anchor) / d0));
          };
          g.sx = g.axis.x ? stretch(g.scaleFrom.x, g.anchor.x, p.x) : 1;
          g.sy = g.axis.y ? stretch(g.scaleFrom.y, g.anchor.y, p.y) : 1;
          // Corner handles keep the proportions (unless turned off in Arrange).
          if (g.axis.x && g.axis.y && getKeepAspect()) {
            const k = Math.max(Math.abs(g.sx), Math.abs(g.sy));
            g.sx = Math.sign(g.sx || 1) * k;
            g.sy = Math.sign(g.sy || 1) * k;
          }
          break;
        }
        case "vertex": {
          const v = g.vertex;
          if (!v) break;
          let to = p;
          if (v.shape.vertices.length === 2 && g.guides) {
            // A line's end snaps like when drawing it (ends, midpoints, perpendicular, angles).
            const fixed = v.shape.vertices[1 - v.index]!;
            const snap = snapLineEnd(fixed, p, g.guides, snapRadius());
            if (snap && !sameSnap(snap, g.snap))
              pencilHaptic("alignment", ev.clientX, ev.clientY);
            g.snap = snap;
            to = snap?.point ?? p;
          }
          const bent = reshape(v.shape, v.index, to);
          v.current = bent.vertices;
          v.line = bent.line;
          placeVertexHandles(v.current, strokeAlong(v.stroke, v.line, v.stroke.id));
          break;
        }
      }
    }
    if (g.kind === "ink" && g.snapped) {
      g.lastSampleAt = performance.now();
    } else if (g.kind === "ink" && g.guideEdge) {
      // Along a guide: show the length (ruler) or angle (protractor) instead of predicting.
      g.predicted = [];
      g.needsDraw = true;
      g.lastSampleAt = performance.now();
      const n = g.points.length;
      const last = { x: g.points[n - 3]!, y: g.points[n - 2]! };
      const guide = getGuide();
      const text =
        g.guideEdge.kind === "arc" && guide?.kind === "protractor"
          ? `${protractorDegrees(guide, { x: g.origin.left + last.x * scale, y: g.origin.top + last.y * scale })}°`
          : formatLength(Math.hypot(last.x - g.points[0]!, last.y - g.points[1]!));
      showBadge(text, last.x * scale, last.y * scale - 36);
    } else if (g.kind === "ink") {
      const predicted = native.getPredictedEvents?.() ?? [];
      g.predicted = predicted.flatMap((ev) => {
        const x = (ev.clientX - g.origin.left) / scale;
        const y = (ev.clientY - g.origin.top) / scale;
        growDirty(g, x, y);
        return [x, y, pressureOf(ev)];
      });
      // The line still reaches the true tip, ahead of the steadied part.
      const tip = events[events.length - 1]!;
      const tx = (tip.clientX - g.origin.left) / scale;
      const ty = (tip.clientY - g.origin.top) / scale;
      growDirty(g, tx, ty);
      g.predicted.unshift(tx, ty, pressureOf(tip));
      g.tip = [tx, ty, pressureOf(tip)];
      g.needsDraw = true;
      g.lastSampleAt = performance.now();
    }
    if (g.kind === "ink") renderInk();
    else requestRender();
  };

  const finish = (
    e: React.PointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) => {
    const press = pressRef.current;
    const hand = settings.tool === "hand";
    const placing = getAudioPlacing();
    if (press?.id === e.pointerId && placing?.notebookId === page.notebookId) {
      cancelPress();
      if (!cancelled) {
        noteTapHandled();
        setAudioPlacing(null);
        if (placing.moment) {
          setPinsHidden(false);
          onChange(page.id, [makePin(onPage(press.at, page), placing.moment)], []);
          askAudio({ kind: "placed" });
        } else setAudioSpot({ at: press.at, x: press.x + 24, y: press.y - 20 });
      }
      if (e.pointerType === "pen") notePen(false);
      return;
    }
    if (press?.id === e.pointerId) {
      cancelPress();
      // A quick finger tap that didn't move (moving cancels the press): select the ink under it.
      if (
        !cancelled &&
        performance.now() - press.t < TAP_MS &&
        (hand || !penActiveWithin(0))
      ) {
        // A link in the imported PDF: follow it.
        const pdfLink = pdfLinkAreas.find((a) => rectContains(a, press.at));
        if (pdfLink && background) {
          noteTapHandled();
          if (pdfLink.url) followLink({ kind: "url", url: pdfLink.url });
          else if (pdfLink.pageIndex !== undefined)
            followLink({
              kind: "pdfPage",
              fileId: background.fileId,
              pageIndex: pdfLink.pageIndex,
            });
          return;
        }
        // Playing a recording: tapping ink written during it jumps the audio there.
        const playing = getPlayback();
        if (playing) {
          const timed = strokeAt(press.at);
          if (timed?.audio?.rec === playing.rec) {
            noteTapHandled();
            askAudio({ kind: "play", rec: playing.rec, t: Math.max(0, timed.audio.t - 1500) });
            return;
          }
        }
        // Tapping tape peeks under it (like flash cards); tapping ink selects it.
        const tape = tapeAt(press.at);
        const hit = strokeAt(press.at);
        const locked = unlockableAt(press.at, hit);
        // A day of the planner: tapping its square opens it.
        const day =
          !tape && (hand || (!hit && !locked && !lockedPick && !selection))
            ? page.strokes.find((s) => s.link && isPlannerLayout(s) && rectContains(strokeBounds(s), press.at))
            : undefined;
        if (day) {
          noteTapHandled();
          followLink(linkFrom(day.link!, page.id));
          return;
        }
        if (tape && hand) {
          noteTapHandled();
          toggleTape(tape);
        }
        if (hand) return;
        if (tape || hit || locked || lockedPick) noteTapHandled();
        if (lockedPick) setLockedPick(null);
        if (
          tape &&
          (!hit || hit.id === tape.id || hit.createdAt < tape.createdAt)
        )
          toggleTape(tape);
        else if (locked) pickLocked([locked]);
        else if (hit && selection && !selection.ids.has(hit.id)) {
          // Something is already selected: a finger tap adds to it (tap empty paper to clear).
          selectIds([...selection.ids, hit.id]);
        } else if (hit) selectStroke(hit);
      }
    }
    if (e.pointerType === "pen") notePen(false);
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    const copiedAcross = !!g.across?.end(!cancelled);
    if (cancelled) diagnostics.cancels += 1;
    hideBadge();
    // Also when nothing moved in the end: otherwise the menu would stay hidden.
    setBoxTransform("");

    // A cancelled pen stroke (iPadOS occasionally cancels) is still kept: losing ink is worse.
    const keepInk = g.kind === "ink" && g.points.length >= 3;
    if (!cancelled || keepInk) {
      switch (g.kind) {
        case "ink": {
          // The line ends exactly where the Pencil lifted.
          if (g.tip && !g.snapped && !g.guideEdge) {
            const n = g.points.length;
            if (
              Math.hypot(
                g.tip[0] - g.points[n - 3]!,
                g.tip[1] - g.points[n - 2]!,
              ) > 0.05
            )
              g.points.push(...g.tip);
          }
          if (
            settings.tool === "pen" &&
            settings.scribbleErase !== false &&
            !cancelled &&
            !g.snapped &&
            !g.guideEdge
          ) {
            const gone = scribbledOver(g.points, page.strokes, scale, {
              sensitivity: settings.scribbleSensitivity,
              highlighter: settings.scribbleHighlighter,
            });
            if (gone) {
              for (const id of gone) hiddenRef.current.add(id);
              paintInk(true);
              pencilHaptic("pathCompleted", e.clientX, e.clientY);
              onChange(page.id, [], gone);
              break;
            }
          }
          if (g.points.length === 3)
            g.points.push(g.points[0]! + 0.1, g.points[1]! + 0.1, g.points[2]!); // a dot
          // Written while recording: remember the moment, for synced playback.
          const stamp = audioStamp(page.notebookId);
          const stroke: Stroke = {
            ...liveStroke(g, false),
            id: newId(),
            ...(stamp ? { audio: stamp } : {}),
          };
          // Text-aware highlighter: a sideways swipe over PDF text becomes neat bands on the lines.
          const bands =
            stroke.tool === "highlighter" && !g.snapped
              ? snapHighlight(stroke.points, stroke.size, pdfRuns)
              : null;
          const made: Stroke[] = bands
            ? bands.map((b, i) => ({
                ...stroke,
                id: i ? newId() : stroke.id,
                points: [b.x0, b.y, 0.5, b.x1, b.y, 0.5],
                size: b.height,
                hasPressure: false,
              }))
            : [stroke];
          if (bands) requestRender();
          const ctx = inkRef.current?.getContext("2d");
          const region = regionRef.current;
          if (ctx && region && !bands) {
            withInk(dark, () => drawAdded(ctx, page.strokes, region, hiddenRef.current, [stroke])); // show immediately; the saved page won't need a repaint
            paintedRef.current.ids.add(stroke.id);
          }
          onChange(page.id, made, []);
          // Like Drawboard: a recognised shape stays selected, ready to move, resize or rotate.
          if (g.snapped)
            setSelection({
              ids: new Set([stroke.id]),
              bounds: strokeBounds(stroke),
            });
          break;
        }
        case "shape":
        case "tape": {
          const item = dragItem(g, newId());
          if (!item) {
            // A tap with the tape tool peeks under tape.
            const tape = g.kind === "tape" ? tapeAt(g.moveStart) : undefined;
            if (tape) toggleTape(tape);
            break;
          }
          paintNow([item]);
          onChange(page.id, [item], []);
          if (g.kind === "shape")
            setSelection({
              ids: new Set([item.id]),
              bounds: strokeBounds(item),
            });
          break;
        }
        case "text": {
          const existing = textAt(g.moveStart);
          if (
            existing &&
            Math.hypot(
              g.scaleFrom.x - g.moveStart.x,
              g.scaleFrom.y - g.moveStart.y,
            ) < 6
          ) {
            startTextEdit(existing);
            break;
          }
          // Drag sideways to choose the box width; a tap gives the standard width.
          const dx = g.scaleFrom.x - g.moveStart.x;
          const width = Math.min(
            page.width - 16,
            Math.abs(dx) > 40 ? Math.abs(dx) : DEFAULT_TEXT_WIDTH,
          );
          const start =
            Math.abs(dx) > 40
              ? Math.min(g.moveStart.x, g.scaleFrom.x)
              : g.moveStart.x;
          // Near the right edge the box slides left, so it keeps its width instead of being squeezed.
          const x = Math.max(8, Math.min(start, page.width - width - 8));
          startTextEdit(
            null,
            { x, y: Math.max(4, g.moveStart.y - settings.text.size * 0.9) },
            width,
          );
          break;
        }
        case "erase":
          if (g.pieces.size) {
            onChange(page.id, [...g.pieces.values()].flat(), [
              ...g.pieces.keys(),
            ]);
          } else if (g.erased.size) {
            onChange(page.id, [], [...g.erased]);
          }
          break;
        case "rotate": {
          if (!selection) break;
          if (Math.abs(g.angle) < 0.005) {
            hiddenRef.current = new Set();
            paintInk(true);
            break;
          }
          const rotated = page.strokes
            .filter((s) => selection.ids.has(s.id))
            .map((s) => rotateStroke(s, g.anchor, g.angle, newId()));
          paintNow(rotated);
          onChange(page.id, rotated, [...selection.ids]);
          const bounds = unionRects(rotated.map(strokeBounds));
          if (bounds)
            setSelection({ ids: new Set(rotated.map((s) => s.id)), bounds });
          break;
        }
        case "vertex": {
          const v = g.vertex;
          if (!v || !selection) break;
          const moved = v.current.some(
            (q, i) =>
              Math.hypot(
                q.x - v.shape.vertices[i]!.x,
                q.y - v.shape.vertices[i]!.y,
              ) > 0.3,
          );
          if (!moved || !v.line) {
            hiddenRef.current = new Set();
            paintInk(true);
            placeVertexHandles(v.shape.vertices);
            break;
          }
          const edited = strokeAlong(v.stroke, v.line, newId());
          paintNow([edited]);
          onChange(page.id, [edited], [v.stroke.id]);
          setSelection({
            ids: new Set([edited.id]),
            bounds: strokeBounds(edited),
          });
          break;
        }
        case "scale": {
          if (!selection) break;
          if (Math.abs(g.sx - 1) < 0.005 && Math.abs(g.sy - 1) < 0.005) {
            hiddenRef.current = new Set();
            paintInk(true);
            break;
          }
          const { sx, sy } = g;
          const scaled = page.strokes
            .filter((s) => selection.ids.has(s.id))
            .map((s) => scaleStrokeXY(s, g.anchor, sx, sy, newId()));
          paintNow(scaled);
          onChange(page.id, scaled, [...selection.ids]);
          const b = selection.bounds;
          const x0 = g.anchor.x + (b.x - g.anchor.x) * sx;
          const y0 = g.anchor.y + (b.y - g.anchor.y) * sy;
          const x1 = g.anchor.x + (b.x + b.width - g.anchor.x) * sx;
          const y1 = g.anchor.y + (b.y + b.height - g.anchor.y) * sy;
          setSelection({
            ids: new Set(scaled.map((s) => s.id)),
            bounds: {
              x: Math.min(x0, x1),
              y: Math.min(y0, y1),
              width: Math.abs(x1 - x0),
              height: Math.abs(y1 - y0),
            },
          });
          break;
        }
        case "lasso": {
          // A tap (no real loop) selects the ink under the tip.
          const loop = boundsOf(g.lasso);
          if (loop.width < 8 && loop.height < 8) {
            const hit = strokeAt(g.lasso[0]!);
            const locked = unlockableAt(g.lasso[0]!, hit);
            if (locked) pickLocked([locked]);
            else if (hit) selectStroke(hit);
            break;
          }
          const kinds = settings.lasso?.kinds;
          const inLoop = page.strokes.filter(
            (s) =>
              (isSelectable(s) || isUnlockable(s)) &&
              !(s.tool === "audio" && arePinsHidden()) &&
              (!kinds?.length || kinds.includes(kindOf(s))) &&
              strokeInLasso(s, g.lasso),
          );
          const picked = inLoop.filter(isSelectable);
          if (picked.length) selectIds(picked.map((s) => s.id));
          else if (inLoop.length) pickLocked(inLoop); // only locked items: offer to unlock them
          break;
        }
        case "move": {
          if (!selection) break;
          const { x: dx, y: dy } = g.offset;
          if (Math.hypot(dx, dy) < 0.5) {
            if (copiedAcross) setSelection(null); // the copy on the other side is selected now
            hiddenRef.current = new Set();
            paintInk(true);
            break;
          }
          const moved = page.strokes
            .filter((s) => selection.ids.has(s.id))
            .map((s) => translateStroke(s, dx, dy, newId()));
          paintNow(moved);
          onChange(page.id, moved, [...selection.ids]);
          setSelection({
            ids: new Set(moved.map((s) => s.id)),
            bounds: {
              ...selection.bounds,
              x: selection.bounds.x + dx,
              y: selection.bounds.y + dy,
            },
          });
          break;
        }
      }
    } else if (
      g.erased.size ||
      g.pieces.size ||
      g.kind === "move" ||
      g.kind === "scale" ||
      g.kind === "rotate" ||
      g.kind === "vertex"
    ) {
      hiddenRef.current = new Set();
      paintInk(true);
    }
    if (g.kind === "shape") hideBadge();
    liveStaleRef.current = true;
    liveHoldRef.current = fastRef.current ? 1 : 0;
    requestRender(); // clears the live layer
  };

  const recolorSelection = (color: string) => {
    if (!selection) return;
    const targets = page.strokes.filter(
      (s) => selection.ids.has(s.id) && s.tool !== "image",
    );
    if (!targets.length) return;
    const recolored = targets.map((s) => recolorStroke(s, color, newId()));
    paintNow(recolored);
    onChange(
      page.id,
      recolored,
      targets.map((s) => s.id),
    );
    keepPanelRef.current = true;
    setSelection({
      ...selection,
      ids: replaceIds(selection.ids, targets, recolored),
    });
  };

  /** Fills the selected strokes (null = remove fill). */
  const fillSelection = (fill: string | null, opacity: number) => {
    if (!selection) return;
    const targets = page.strokes.filter(
      (s) =>
        selection.ids.has(s.id) &&
        (s.tool === "pen" || s.tool === "highlighter"),
    );
    if (!targets.length) return;
    const filled = targets.map((s) => fillStroke(s, fill, opacity, newId()));
    paintNow(filled);
    onChange(
      page.id,
      filled,
      targets.map((s) => s.id),
    );
    keepPanelRef.current = true;
    setSelection({
      ...selection,
      ids: replaceIds(selection.ids, targets, filled),
    });
  };
  const selectedFill = selection
    ? page.strokes.find((s) => selection.ids.has(s.id) && s.fill)
    : undefined;

  /** Shows the selection with a different fill opacity while the slider moves (not saved yet). */
  const previewFill = (opacity: number) => {
    if (!selection || !selectedFill?.fill) return;
    const targets = page.strokes.filter(
      (s) =>
        selection.ids.has(s.id) &&
        (s.tool === "pen" || s.tool === "highlighter"),
    );
    hiddenRef.current = new Set(targets.map((s) => s.id));
    paintInk(true);
    const ctx = inkRef.current?.getContext("2d");
    const region = regionRef.current;
    if (!ctx || !region) return;
    applyRegion(ctx, region);
    withInk(dark, () => {
      for (const s of targets)
        drawStroke(ctx, s.fill ? fillStroke(s, s.fill, opacity, s.id) : s);
    });
  };
  const endPreview = () => {
    if (!hiddenRef.current.size) return;
    hiddenRef.current = new Set();
    paintInk(true);
  };
  const [fillOpacity, setFillOpacity] = useState(DEFAULT_FILL_OPACITY);
  const [linking, setLinking] = useState(false);
  /** Where audio is about to be put. */
  const [audioSpot, setAudioSpot] = useState<AudioSpot | null>(null);
  const [keepAspect, setKeepAspectState] = useState(getKeepAspect);
  /** Which pop-up of the selection menu is open. */
  const [menuPanel, setMenuPanel] = useState<
    "color" | "fill" | "arrange" | "style" | null
  >(null);
  /** The picture whose edges are being moved. */
  const [cropping, setCropping] = useState<string | null>(null);
  const croppedPicture = cropping ? page.strokes.find((s) => s.id === cropping && s.image) : undefined;
  const onlyPictures =
    !!selection &&
    page.strokes.every((s) => !selection.ids.has(s.id) || s.tool === "image");
  /** Fill applies to ink and shapes, not to pictures, text or tape. */
  const canFill =
    !!selection &&
    page.strokes.some(
      (s) =>
        selection.ids.has(s.id) &&
        (s.tool === "pen" || s.tool === "highlighter"),
    );
  const singleText =
    !!selection &&
    selection.ids.size === 1 &&
    page.strokes.some((s) => selection.ids.has(s.id) && s.tool === "text");
  const selectedColor =
    (selection && page.strokes.find((s) => selection.ids.has(s.id))?.color) ||
    settings.color;
  // A new selection starts with the pop-ups closed and the slider showing its current fill.
  const selectionKey = selection ? [...selection.ids].join() : "";
  /** Set when the menu itself changed the selection (recolour, fill, arrange): keep its pop-up open. */
  const keepPanelRef = useRef(false);
  useEffect(() => {
    if (keepPanelRef.current) {
      keepPanelRef.current = false;
      return;
    }
    setMenuPanel(null);
  }, [selectionKey]);
  useEffect(() => {
    if (selectedFill?.fillOpacity != null)
      setFillOpacity(selectedFill.fillOpacity);
  }, [selectedFill?.fillOpacity]);

  useEffect(() => {
    if (!selection) return;
    let tap: { id: number; x: number; y: number; t: number } | null = null;
    const isInside = (e: PointerEvent) => {
      const target = e.target as Element | null;
      // Selection menu/handles, the tool palette, the quick palette and dialogs never deselect.
      if (
        target?.closest?.(
          ".selection-box, .tool-palette, .quick-palette, .modal-backdrop, .editor-top",
        )
      )
        return true;
      const box = selectionBoxRef.current?.getBoundingClientRect();
      return (
        !!box &&
        e.clientX >= box.left &&
        e.clientX <= box.right &&
        e.clientY >= box.top &&
        e.clientY <= box.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      if (isInside(e)) return;
      // A finger may be starting to scroll: only a tap deselects. Pencil/mouse deselect at once.
      if (e.pointerType === "touch")
        tap = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          t: performance.now(),
        };
      else setSelection(null);
    };
    const onUp = (e: PointerEvent) => {
      if (
        tap &&
        tap.id === e.pointerId &&
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 10 &&
        performance.now() - tap.t < 400
      ) {
        setSelection(null);
      }
      tap = null;
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
    };
  }, [selection]);

  // ---- Copy / cut / paste, layering, pictures ------------------------------------------------
  /** Long-press menu on the paper (with the locked item under the finger, if any). */
  const [canvasMenu, setCanvasMenu] = useState<
    (Point & { lockedId?: string; row?: FormRow; link?: FollowRequest }) | null
  >(null);
  const [clipKind, setClipKind] = useState(() => getClip()?.kind ?? null);
  useEffect(() => onClipChange(() => setClipKind(getClip()?.kind ?? null)), []);
  const imageInputRef = useRef<HTMLInputElement>(null);
  /** Where "Insert picture…" from the canvas menu puts the picture. */
  const insertAtRef = useRef<Point | null>(null);

  // Pictures decode in the background; repaint when one arrives.
  useEffect(() => onImageLoaded(() => paintInk(true)), [paintInk]);

  const selectedStrokes = () =>
    selection ? page.strokes.filter((s) => selection.ids.has(s.id)) : [];

  const selectAll = (strokes: Stroke[]) => {
    const bounds = unionRects(strokes.map(strokeBounds));
    if (strokes.length && bounds)
      setSelection({ ids: new Set(strokes.map((s) => s.id)), bounds });
  };

  const copySelection = () => {
    const strokes = selectedStrokes();
    if (strokes.length) setClip({ kind: "ink", strokes });
    setMenuPanel(null);
  };

  const cutSelection = () => {
    copySelection();
    deleteSelection();
  };

  /** Pastes Noteboard's clipboard ink at a point (page units), or next to where it was copied. */
  const pasteInk = (at: Point | null) => {
    const clip = getClip();
    if (clip?.kind !== "ink") return false;
    const copies = inkForPaste(clip.strokes, at);
    if (!copies.length) return false;
    paintNow(copies);
    onChange(page.id, copies, []);
    selectAll(copies);
    return true;
  };

  // Ink dragged here from the other notebook (side by side).
  useEffect(() => {
    const el = containerRef.current;
    const onDrag = (e: Event) => {
      const drag = (e as CustomEvent<InkDrag>).detail;
      drag.page = { scale, dark: !!dark };
      if (!drag.drop) return;
      const box = el!.getBoundingClientRect();
      const centre = drag.centre(scale);
      const copies = inkForPaste(drag.strokes, { x: (centre.x - box.left) / scale, y: (centre.y - box.top) / scale });
      paintNow(copies);
      onChange(page.id, copies, []);
      selectAll(copies);
    };
    el?.addEventListener(INK_DRAG, onDrag);
    return () => el?.removeEventListener(INK_DRAG, onDrag);
  });

  /** The middle of the part of this page that's on screen. */
  const visibleCenter = (): Point => {
    const box = containerRef.current?.getBoundingClientRect();
    const view = (scroller ?? document.documentElement).getBoundingClientRect();
    if (!box) return { x: page.width / 2, y: page.height / 2 };
    const top = Math.max(box.top, view.top);
    const bottom = Math.min(box.bottom, view.bottom);
    const left = Math.max(box.left, view.left);
    const right = Math.min(box.right, view.right);
    return {
      x: Math.min(
        page.width,
        Math.max(0, ((left + right) / 2 - box.left) / scale),
      ),
      y: Math.min(
        page.height,
        Math.max(0, ((top + bottom) / 2 - box.top) / scale),
      ),
    };
  };

  /** Places pictures on the page (stored on this device and synced like PDFs). */
  const insertPictures = async (files: Blob[], at: Point | null) => {
    const center = at ?? visibleCenter();
    const added: Stroke[] = [];
    for (const [i, file] of files.entries()) {
      try {
        const { fileId, width, height } = await storeImage(
          file,
          (file as File).name || "Picture",
        );
        const pos = { x: center.x + i * 24, y: center.y + i * 24 };
        added.push({
          ...makeImageStroke(
            fileId,
            width,
            height,
            pos,
            page.width * 0.7,
            page.height * 0.5,
          ),
          createdAt: Date.now() + i,
        });
      } catch {
        tell("This picture could not be added.");
      }
    }
    if (!added.length) return;
    paintNow(added);
    onChange(page.id, added, []);
    selectAll(added);
  };

  /** Paste from the system clipboard (pictures copied in Photos, Safari…). */
  const pasteFromSystem = async (at: Point | null) => {
    try {
      const items = await navigator.clipboard.read();
      const blobs: Blob[] = [];
      for (const item of items) {
        const type = item.types.find((ty) => ty.startsWith("image/"));
        if (type) blobs.push(await item.getType(type));
      }
      if (blobs.length) {
        await insertPictures(blobs, at);
        return true;
      }
    } catch {
      // Not allowed or nothing there.
    }
    return false;
  };

  const paste = async (at: Point | null) => {
    setCanvasMenu(null);
    if (pasteInk(at)) return;
    if (!(await pasteFromSystem(at)))
      tell("Nothing to paste. Copy ink or a picture first.");
  };

  const arrangeSelection = (action: ArrangeAction) => {
    if (!selection) return;
    const result = arrange(page.strokes, selection.ids, action);
    if (!result) return;
    onChange(page.id, result.added, result.removedIds);
    keepPanelRef.current = true;
    setSelection({ ...selection, ids: new Set(result.added.map((s) => s.id)) });
  };

  // Requests from the editor (toolbar "Picture" button, keyboard paste) for the page on screen.
  useEffect(() => {
    const onAction = (e: Event) => {
      const detail = (e as CustomEvent<PageAction>).detail;
      if (detail.pageId !== page.id || detail.scroller !== scroller) return;
      if (detail.action === "selectAll") selectAllOnPage();
      else if (detail.action === "insertPictures")
        void insertPictures(detail.files, null);
      else if (detail.action === "insertInk" && detail.content) {
        const ink = stickerInk(detail.content, visibleCenter());
        paintNow(ink);
        onChange(page.id, ink, []);
        selectAll(ink);
      }
      else if (detail.action === "paste") {
        if (detail.files.length) void insertPictures(detail.files, null);
        else if (!pasteInk(visibleCenter()))
          void pasteFromSystem(visibleCenter());
      }
    };
    window.addEventListener(PAGE_ACTION, onAction);
    return () => window.removeEventListener(PAGE_ACTION, onAction);
  });

  // All of the canvas menu stays inside the notebook's area, also in a narrow side.
  const canvasMenuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = canvasMenuRef.current;
    const area = scroller?.getBoundingClientRect();
    if (!menu || !area) return;
    menu.style.maxWidth = `${area.width - 20}px`;
    menu.style.translate = "";
    const box = menu.getBoundingClientRect();
    const by = Math.max(area.left + 10 - box.left, Math.min(0, area.right - 10 - box.right));
    if (by) menu.style.translate = `${by}px 0`;
  }, [canvasMenu, scroller]);

  // The canvas menu closes on any touch elsewhere.
  useEffect(() => {
    if (!canvasMenu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(".canvas-menu"))
        setCanvasMenu(null);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [canvasMenu]);

  // ---- Text boxes ------------------------------------------------------------------------
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const [textEdit, setTextEdit] = useState<TextDraft | null>(null);
  const textEditRef = useRef(textEdit);
  textEditRef.current = textEdit;
  useEffect(() => setTextEditOpen(!!textEdit), [!!textEdit]);

  /** Opens the text editor on a box (or a new one at `at`). Focuses synchronously so the iPad keyboard opens. */
  const startTextEdit = (
    existing: Stroke | null,
    at?: Point,
    width?: number,
  ) => {
    if (textEditRef.current) commitText();
    let draft: TextDraft;
    if (existing?.text) {
      const [tl, tr] = boxCorners(existing);
      const t = existing.text;
      draft = {
        editing: existing,
        at: tl,
        width: t.width,
        factor: Math.hypot(tr.x - tl.x, tr.y - tl.y) / (t.width || 1),
        content: t.content,
        color: existing.color,
        style: {
          font: t.font,
          size: t.size,
          bold: !!t.bold,
          italic: !!t.italic,
          underline: !!t.underline,
          align: t.align ?? "left",
          background: t.background ?? null,
        },
      };
      hiddenRef.current.add(existing.id);
      paintInk(true);
      setSelection(null);
    } else {
      const s = settings.text;
      draft = {
        editing: null,
        at: at ?? visibleCenter(),
        width: width ?? DEFAULT_TEXT_WIDTH,
        factor: 1,
        content: "",
        color: s.color,
        style: {
          font: s.font,
          size: s.size,
          bold: s.bold,
          italic: s.italic,
          underline: s.underline,
          align: s.align,
          background: s.background,
        },
      };
    }
    const area = textAreaRef.current;
    if (area) {
      area.value = draft.content;
      area.focus({ preventScroll: true });
    }
    setTextEdit(draft);
  };

  const commitText = () => {
    const d = textEditRef.current;
    if (!d) return;
    textEditRef.current = null;
    setTextEdit(null);
    textAreaRef.current?.blur();
    const content = d.content.replace(/\s+$/, "");
    const { background, ...style } = d.style;
    const text: Omit<TextContent, "height"> = {
      ...style,
      ...(background ? { background } : {}),
      content,
      width: d.width,
    };
    if (d.editing?.text) {
      const before = d.editing.text;
      const same =
        content === before.content &&
        d.color === d.editing.color &&
        JSON.stringify({ ...before, height: 0 }) ===
          JSON.stringify({ ...text, height: 0 });
      if (same) {
        hiddenRef.current.delete(d.editing.id);
        paintInk(true);
        return;
      }
      if (!content) {
        onChange(page.id, [], [d.editing.id]);
        return;
      }
      const { background: _bg, ...rest } = before;
      const next = retextStroke(
        {
          ...d.editing,
          text: { ...rest, height: before.height } as TextContent,
        },
        text,
        d.color,
      );
      paintNow([next]);
      onChange(page.id, [next], [d.editing.id]);
      return;
    }
    if (!content) return;
    const stroke = makeTextStroke(d.at, text, d.color);
    paintNow([stroke]);
    onChange(page.id, [stroke], []);
  };
  const commitTextRef = useRef(commitText);
  commitTextRef.current = commitText;

  // Tapping anywhere outside the text box (or switching tools) finishes editing.
  useEffect(() => {
    if (!textEdit) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(".text-editor"))
        commitTextRef.current();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [!!textEdit]);
  useEffect(() => {
    if (settings.tool !== "text") commitTextRef.current();
  }, [settings.tool]);
  // Grow the box with its text.
  useLayoutEffect(() => {
    const area = textAreaRef.current;
    if (!area || !textEdit) return;
    area.style.height = "0px";
    area.style.height = `${area.scrollHeight}px`;
  }, [textEdit, scale]);

  const patchDraft = (
    patch: Partial<TextDraft["style"]> & { color?: string },
  ) => {
    const { color, ...style } = patch;
    setTextEdit((d) =>
      d
        ? { ...d, ...(color ? { color } : {}), style: { ...d.style, ...style } }
        : d,
    );
    // Keep the keyboard up while formatting.
    requestAnimationFrame(() =>
      textAreaRef.current?.focus({ preventScroll: true }),
    );
  };

  const editSelectedText = () => {
    const s =
      selection &&
      page.strokes.find((x) => selection.ids.has(x.id) && x.tool === "text");
    if (s) startTextEdit(s);
  };

  // ---- Line style of selected shapes / ink ---------------------------------------------------
  const restyleSelection = (patch: {
    dash?: DashStyle | null;
    arrowStart?: boolean;
    arrowEnd?: boolean;
    size?: number;
  }) => {
    if (!selection) return;
    const targets = page.strokes.filter(
      (s) => selection.ids.has(s.id) && s.tool === "pen",
    );
    if (!targets.length) return;
    const next = targets.map((s) => {
      const out: Stroke = { ...s, id: newId() };
      if ("dash" in patch) {
        if (patch.dash) out.dash = patch.dash;
        else delete out.dash;
      }
      if (patch.arrowStart !== undefined) {
        if (patch.arrowStart) out.arrowStart = true;
        else delete out.arrowStart;
      }
      if (patch.arrowEnd !== undefined) {
        if (patch.arrowEnd) out.arrowEnd = true;
        else delete out.arrowEnd;
      }
      if (patch.size !== undefined) out.size = patch.size;
      return out;
    });
    paintNow(next);
    onChange(
      page.id,
      next,
      targets.map((s) => s.id),
    );
    keepPanelRef.current = true;
    const bounds = unionRects(next.map(strokeBounds));
    setSelection({
      ids: replaceIds(selection.ids, targets, next),
      bounds: bounds ?? selection.bounds,
    });
  };
  const selectedPens = selection
    ? page.strokes.filter((s) => selection.ids.has(s.id) && s.tool === "pen")
    : [];
  const selectedLine =
    selectedPens.length === 1 && editShape && !editShape.shape.closed
      ? selectedPens[0]
      : undefined;
  const [lineWidth, setLineWidth] = useState(2);
  useEffect(() => {
    if (selectedPens[0]) setLineWidth(selectedPens[0].size);
  }, [selectedPens[0]?.size]);

  /** Replaces the selected items with changed copies (one undo step) and keeps them selected. */
  const replaceSelected = (
    targets: Stroke[],
    next: Stroke[],
    keepSelected = true,
  ) => {
    if (!next.length) return;
    hiddenRef.current = new Set(targets.map((s) => s.id));
    paintInk(true);
    paintNow(next);
    onChange(
      page.id,
      next,
      targets.map((s) => s.id),
    );
    keepPanelRef.current = true;
    if (!keepSelected) {
      setSelection(null);
      return;
    }
    const bounds = unionRects(next.map(strokeBounds));
    if (bounds) setSelection({ ids: new Set(next.map((s) => s.id)), bounds });
  };
  const alignSelection = (mode: AlignMode) => {
    const targets = selectedStrokes();
    const { before, after } = alignStrokes(targets, mode);
    replaceSelectedPartial(targets, before, after);
  };
  const distributeSelection = (axis: "horizontal" | "vertical") => {
    const targets = selectedStrokes();
    const { before, after } = distributeStrokes(targets, axis);
    replaceSelectedPartial(targets, before, after);
  };
  /** Like replaceSelected when only some of the selected items changed. */
  const replaceSelectedPartial = (
    all: Stroke[],
    changed: Stroke[],
    next: Stroke[],
  ) => {
    if (!next.length) return;
    hiddenRef.current = new Set(changed.map((s) => s.id));
    paintInk(true);
    paintNow(next);
    onChange(
      page.id,
      next,
      changed.map((s) => s.id),
    );
    keepPanelRef.current = true;
    const kept = all.filter((s) => !changed.includes(s));
    const items = [...kept, ...next];
    const bounds = unionRects(items.map(strokeBounds));
    if (bounds) setSelection({ ids: new Set(items.map((s) => s.id)), bounds });
  };
  const flipSelection = (axis: "horizontal" | "vertical") => {
    const targets = selectedStrokes();
    replaceSelected(targets, flipStrokes(targets, axis));
  };
  const selectedGroups = new Set(
    selectedStrokes()
      .map((s) => s.group)
      .filter(Boolean),
  );
  const canGroup =
    !!selection &&
    selection.ids.size > 1 &&
    !(selectedGroups.size === 1 && selectedStrokes().every((s) => s.group));
  const groupSelection = () => {
    const targets = selectedStrokes();
    replaceSelected(targets, regroup(targets, newId()));
  };
  const ungroupSelection = () => {
    const targets = selectedStrokes();
    replaceSelected(targets, regroup(targets, null));
  };
  const lockSelection = () => {
    const targets = selectedStrokes();
    replaceSelected(targets, setLocked(targets, true), false);
  };
  /** Unlocks locked items (and the rest of their groups) and selects them. */
  const unlockItems = (ids: Iterable<string>) => {
    const all = expandGroups(page.strokes, ids);
    const targets = page.strokes.filter((s) => all.has(s.id) && s.locked && !s.flat);
    if (!targets.length) return;
    const next = setLocked(targets, false);
    onChange(
      page.id,
      next,
      targets.map((s) => s.id),
    );
    const bounds = unionRects(next.map(strokeBounds));
    if (bounds) setSelection({ ids: new Set(next.map((s) => s.id)), bounds });
    onRequestSelect?.();
  };
  /** Makes items part of the page for good, after asking. */
  const flattenItems = async (ids: Iterable<string> | null) => {
    const wanted = ids && new Set(ids);
    const items = page.strokes.filter((s) => !s.flat && s.tool !== "audio" && (!wanted || wanted.has(s.id)));
    if (!items.length) return;
    const what = !ids ? "everything on this page" : items.length === 1 ? "this item" : `these ${items.length} items`;
    const ok = await askConfirm(`Flatten ${what}?`, {
      text: "It becomes a permanent part of the page. It can no longer be selected, moved, edited, erased or unlocked. This cannot be undone.",
      action: "Flatten",
    });
    if (!ok) return;
    onFlatten(page.id, items);
    setSelection(null);
  };
  const selectAllOnPage = () => {
    const ids = page.strokes.filter((s) => isSelectable(s) && !(s.tool === "audio" && arePinsHidden())).map((s) => s.id);
    if (ids.length) {
      selectIds(ids);
      onRequestSelect?.();
    }
  };
  /** Puts a picture of the selection on the clipboard (or the share sheet). */
  /** Reads the selected handwriting with Google Drive and copies it (plus any typed text). */
  const [copyingText, setCopyingText] = useState(false);
  const copySelectionAsText = async () => {
    const strokes = selectedStrokes();
    // Typed text boxes, plus the PDF text under the selection.
    const pdfUnder =
      pdfRuns.length && selection ? textInRect(pdfRuns, selection.bounds) : "";
    const typed = [typedTextOf(strokes), pdfUnder].filter(Boolean).join("\n");
    let text = typed;
    if (handwriting(strokes).length) {
      const token = getToken();
      if (!token || !navigator.onLine) {
        tell(
          "Reading handwriting requires an internet connection and Google Drive. Connect Google Drive from the account menu, then try again.",
        );
        return;
      }
      setCopyingText(true);
      try {
        const image = await inkImage(strokes, 1);
        const read = image
          ? await new DriveClient(token).readTextFromImage(
              image,
              recognitionLanguage(),
            )
          : "";
        text = [read, typed].filter(Boolean).join("\n");
      } catch {
        tell(
          "The handwriting could not be read. Check the connection and try again.",
        );
        return;
      } finally {
        setCopyingText(false);
      }
    }
    if (!text) {
      tell("No text was found in the selection.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      showToCopy(text);
    }
    setMenuPanel(null);
  };

  const saveAsSticker = async () => {
    const strokes = selectedStrokes();
    setMenuPanel(null);
    if (!(await leaveDevice(page.notebookId))) return;
    const name = await askText("Name of the sticker", "Sticker", "Save");
    if (!name) return;
    await act(async () => {
      if (await saveSticker(strokes, name.slice(0, 60)))
        notify({ text: "Saved. Place it with “+”, Sticker.", failed: false });
      else tell("There is nothing in the selection that can be a sticker.");
    });
  };
  const copySelectionAsImage = async () => {
    const strokes = selectedStrokes();
    const b = unionRects(strokes.map(strokeBounds));
    if (!b) return;
    const k = 3;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(b.width * k));
    canvas.height = Math.max(1, Math.ceil(b.height * k));
    const ctx = canvas.getContext("2d")!;
    await preloadImages(strokes);
    withInk(dark, () =>
      drawPage(ctx, strokes, { x: b.x, y: b.y, width: b.width, height: b.height, k }),
    );
    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob(r, "image/png"),
    );
    if (!blob) return;
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
    } catch {
      await shareOrDownload(blob, "Selection.png");
    }
    setMenuPanel(null);
  };

  // Keyboard (Magic Keyboard / Smart Keyboard): arrows nudge, Delete removes, Esc deselects.
  const keyActionsRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyActionsRef.current = (e: KeyboardEvent) => {
    if (
      !selection ||
      (e.target as HTMLElement | null)?.closest?.("input, textarea, select")
    )
      return;
    const step = e.shiftKey ? 10 : 1;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (move[e.key]) {
      e.preventDefault();
      const [dx, dy] = move[e.key]!;
      const targets = selectedStrokes();
      replaceSelected(
        targets,
        targets.map((s) => ({
          ...translateStroke(s, dx, dy, newId()),
          createdAt: s.createdAt,
        })),
      );
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      deleteSelection();
    } else if (e.key === "Escape") setSelection(null);
  };
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => keyActionsRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!!selection]);

  const deleteSelection = () => {
    if (!selection) return;
    onChange(page.id, [], [...selection.ids]);
    setSelection(null);
  };

  const duplicateSelection = () => {
    if (!selection) return;
    const copies = page.strokes.filter((s) => selection.ids.has(s.id)).map((s, i) => ({
      ...translateStroke(s, 20, 20, newId()),
      createdAt: Date.now() + i / 1000,
    }));
    onChange(page.id, copies, []);
    const b = boundsOf(copies.flatMap(strokePoints));
    setSelection({
      ids: new Set(copies.map((s) => s.id)),
      bounds: {
        ...b,
        x: b.x - 4,
        y: b.y - 4,
        width: b.width + 8,
        height: b.height + 8,
      },
    });
  };

  return (
    <div
      ref={containerRef}
      className={`ink-page${dark ? " night" : ""}${invertPdf ? " invert-pdf" : ""}`}
      data-page-width={page.width}
      style={{
        width: cssWidth,
        height: cssHeight,
        ...templateStyle(page.template, scale, dark, page, page.paper),
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onPointerLeave={endHover}
      onContextMenu={(e) => e.preventDefault()}
      // Accept every drag: while dragging, Safari hides what's being dragged, so we can only
      // check for pictures when it's dropped.
      onDragEnter={(e) => e.preventDefault()}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const dropped = readDropped(e.dataTransfer); // read now: the data is gone after this event
        const box = containerRef.current!.getBoundingClientRect();
        const at = {
          x: (e.clientX - box.left) / scale,
          y: (e.clientY - box.top) / scale,
        };
        void resolveDropped(dropped).then((blobs) => {
          if (blobs.length) void insertPictures(blobs, at);
          else if (dropped.files.length || dropped.urls.length)
            tell(
              "This picture could not be added. Save it to Photos first, then drag it from there.",
            );
        });
      }}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void insertPictures(files, insertAtRef.current);
        }}
      />
      {canvasMenu && (
        <div
          className="canvas-menu"
          ref={canvasMenuRef}
          role="menu"
          style={{ left: canvasMenu.x * scale, top: canvasMenu.y * scale }}
        >
          {canvasMenu.row ? (
            <RowMenu
              row={canvasMenu.row}
              beside={beside}
              onOpen={(aside) => {
                const target = canvasMenu.row!.pageIds[0]!;
                setCanvasMenu(null);
                followLink({ kind: "page", pageId: target }, aside);
              }}
              onAction={(action) => {
                const index = canvasMenu.row!.index;
                setCanvasMenu(null);
                askFormAction({ action, pageId: page.id, index });
              }}
            />
          ) : (<>
          {canvasMenu.link &&
            [false, true].map((aside) => (
              <button
                key={String(aside)}
                role="menuitem"
                onClick={() => {
                  const link = canvasMenu.link!;
                  setCanvasMenu(null);
                  followLink(link, aside);
                }}
              >
                {aside ? beside : "Open"}
              </button>
            ))}
          {canvasMenu.lockedId && (
            <button
              role="menuitem"
              onClick={() => {
                const id = canvasMenu.lockedId!;
                setCanvasMenu(null);
                unlockItems([id]);
              }}
            >
              Unlock
            </button>
          )}
          {pdfRuns.length > 0 &&
            lineAt(pdfRuns, canvasMenu.x, canvasMenu.y) && (
              <button
                role="menuitem"
                onClick={() => {
                  const line = lineAt(pdfRuns, canvasMenu.x, canvasMenu.y)!;
                  setCanvasMenu(null);
                  void navigator.clipboard
                    .writeText(line)
                    .catch(() => showToCopy(line));
                }}
              >
                Copy line
              </button>
            )}
          {pdfRuns.length > 0 && (
            <button
              role="menuitem"
              onClick={() => {
                const all = pageTextFromRuns(pdfRuns);
                setCanvasMenu(null);
                void navigator.clipboard
                  .writeText(all)
                  .catch(() => showToCopy(all));
              }}
            >
              Copy page text
            </button>
          )}
          <button
            role="menuitem"
            onClick={(e) => {
              const box = e.currentTarget.closest(".canvas-menu")!.getBoundingClientRect();
              setAudioSpot({ at: canvasMenu, x: box.left, y: box.bottom + 8 });
              setCanvasMenu(null);
            }}
          >
            Add audio
          </button>
          <button role="menuitem" onClick={() => void paste(canvasMenu)}>
            Paste{clipKind === "ink" ? "" : " picture"}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setCanvasMenu(null);
              selectAllOnPage();
            }}
          >
            Select all
          </button>
          <button
            role="menuitem"
            onClick={() => {
              insertAtRef.current = canvasMenu;
              setCanvasMenu(null);
              imageInputRef.current?.click();
            }}
          >
            Insert picture…
          </button>
          {page.strokes.some((s) => !s.flat) && (
            <button
              role="menuitem"
              onClick={() => {
                setCanvasMenu(null);
                flattenItems(null);
              }}
            >
              Flatten page
            </button>
          )}
          </>)}
        </div>
      )}
      {background && (
        <canvas
          ref={pdfCanvasRef}
          className="ink-layer pdf-layer"
          width={0}
          height={0}
        />
      )}
      {background && pdfMissing && (
        <div className="pdf-missing">
          {pdfMissing === "missing"
            ? "PDF is still downloading from Google Drive…"
            : "This PDF could not be read. Your writing is safe. Please close the notebook and open it again."}
        </div>
      )}
      <canvas
        ref={coverRef}
        className="ink-layer ink-cover"
        width={0}
        height={0}
      />
      <canvas ref={inkRef} className="ink-layer" width={0} height={0} />
      <canvas
        key={fast ? "fast" : "plain"}
        ref={liveRef}
        className="ink-layer ink-input"
        width={0}
        height={0}
      />
      {croppedPicture && (
        <CropOverlay
          key={croppedPicture.id}
          stroke={croppedPicture}
          page={page}
          scale={scale}
          scroller={scroller}
          onCancel={() => {
            setCropping(null);
            selectAll([croppedPicture]);
          }}
          onDone={(crop) => {
            const next = cropped(croppedPicture, crop);
            setCropping(null);
            onChange(page.id, [next], [croppedPicture.id]);
            selectAll([next]);
          }}
        />
      )}
      {selection && (
        <div
          ref={selectionBoxRef}
          className={`selection-box${editShape && !editShape.shape.closed ? " line-mode" : ""}`}
          style={{
            left: selection.bounds.x * scale,
            top: selection.bounds.y * scale,
            width: selection.bounds.width * scale,
            height: selection.bounds.height * scale,
          }}
        >
          <span className="ants top" />
          <span className="ants right" />
          <span className="ants bottom" />
          <span className="ants left" />
          <div
            ref={menuRef}
            className="selection-menu"
            role="toolbar"
            aria-label="Selection"
          >
            {!onlyPictures && (
              <button
                className={`sel-btn${menuPanel === "color" ? " open" : ""}`}
                aria-label="Colour"
                aria-expanded={menuPanel === "color"}
                onClick={() =>
                  setMenuPanel((p) => (p === "color" ? null : "color"))
                }
              >
                <span
                  className="sel-swatch"
                  style={{ background: selectedColor }}
                />
                <span className="sel-label">Colour</span>
              </button>
            )}
            <button
              className="sel-btn"
              aria-label="Link"
              onClick={() => setLinking(true)}
            >
              <LinkGlyph />
              <span className="sel-label">Link</span>
            </button>
            <button
              className="sel-btn"
              aria-label="Add audio"
              onClick={(e) => {
                const picked = selectedStrokes();
                // One letter was tapped: the words it belongs to.
                const writing = picked.length === 1 ? writingAround(page.strokes, picked[0]!) : picked;
                const box = e.currentTarget.getBoundingClientRect();
                const others = page.strokes.filter((s) => !s.locked && !writing.includes(s)).map(strokeBounds);
                setAudioSpot({ at: spotBeside(unionRects(writing.map(strokeBounds))!, others, page), x: box.left, y: box.bottom + 8, writing });
                setSelection(null);
              }}
            >
              <Icon name="mic" size={21} />
              <span className="sel-label">Audio</span>
            </button>
            {onlyPictures && selection.ids.size === 1 && (
              <button
                className="sel-btn"
                aria-label="Crop"
                onClick={() => {
                  setCropping([...selection.ids][0]!);
                  setSelection(null);
                }}
              >
                <Icon name="crop" size={21} />
                <span className="sel-label">Crop</span>
              </button>
            )}
            {singleText && (
              <button
                className="sel-btn"
                aria-label="Edit text"
                onClick={editSelectedText}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 6.5V5h14v1.5M12 5v14M9 19h6" />
                </svg>
                <span className="sel-label">Edit</span>
              </button>
            )}
            {selectedPens.length > 0 && (
              <button
                className={`sel-btn${menuPanel === "style" ? " open" : ""}`}
                aria-label="Line style"
                aria-expanded={menuPanel === "style"}
                onClick={() =>
                  setMenuPanel((p) => (p === "style" ? null : "style"))
                }
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 7h16" />
                  <path d="M4 12h3M10.5 12h3M17 12h3" />
                  <path
                    d="M4.5 17h.01M8.5 17h.01M12.5 17h.01M16.5 17h.01M20 17h.01"
                    strokeWidth="2.6"
                  />
                </svg>
                <span className="sel-label">Style</span>
              </button>
            )}
            {canFill && (
              <button
                className={`sel-btn${menuPanel === "fill" ? " open" : ""}`}
                aria-label="Fill"
                aria-expanded={menuPanel === "fill"}
                onClick={() =>
                  setMenuPanel((p) => (p === "fill" ? null : "fill"))
                }
              >
                <span
                  className={`sel-swatch fill${selectedFill?.fill ? "" : " none"}`}
                  style={
                    selectedFill?.fill
                      ? {
                          background: selectedFill.fill,
                          opacity: Math.max(
                            0.35,
                            selectedFill.fillOpacity ?? DEFAULT_FILL_OPACITY,
                          ),
                        }
                      : undefined
                  }
                />
                <span className="sel-label">Fill</span>
              </button>
            )}
            <button
              className={`sel-btn${menuPanel === "arrange" ? " open" : ""}`}
              aria-label="Arrange"
              aria-expanded={menuPanel === "arrange"}
              onClick={() =>
                setMenuPanel((p) => (p === "arrange" ? null : "arrange"))
              }
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3.5" y="3.5" width="11" height="11" rx="2" />
                <rect
                  x="9.5"
                  y="9.5"
                  width="11"
                  height="11"
                  rx="2"
                  fill="currentColor"
                  fillOpacity="0.25"
                />
              </svg>
              <span className="sel-label">Arrange</span>
            </button>
            <span className="sel-divider" />
            <button
              className="sel-btn"
              aria-label="Copy"
              onClick={copySelection}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8" y="8" width="12" height="12" rx="2.5" />
                <path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8" />
              </svg>
              <span className="sel-label">Copy</span>
            </button>
            <button className="sel-btn" aria-label="Cut" onClick={cutSelection}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="6.5" cy="17.5" r="2.8" />
                <circle cx="17.5" cy="17.5" r="2.8" />
                <path d="M8.5 15.5 18 4M15.5 15.5 6 4" />
              </svg>
              <span className="sel-label">Cut</span>
            </button>
            <button
              className="sel-btn"
              aria-label="Duplicate"
              onClick={duplicateSelection}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="4" y="4" width="11" height="11" rx="2.5" />
                <rect x="9" y="9" width="11" height="11" rx="2.5" />
                <path d="M14.5 12.5v4M12.5 14.5h4" />
              </svg>
              <span className="sel-label">Duplicate</span>
            </button>
            <button
              className="sel-btn"
              aria-label="Lock"
              title="Lock to prevent selecting or moving"
              onClick={lockSelection}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19v-7a1.5 1.5 0 0 1 1.5-1.5zM8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />
              </svg>
              <span className="sel-label">Lock</span>
            </button>
            <button
              className="sel-btn"
              aria-label="Flatten"
              title="Make a permanent part of the page"
              onClick={() => flattenItems(selection.ids)}
            >
              <FlattenGlyph />
              <span className="sel-label">Flatten</span>
            </button>
            <button
              className="sel-btn danger"
              aria-label="Delete"
              onClick={deleteSelection}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" />
              </svg>
              <span className="sel-label">Delete</span>
            </button>
            {menuPanel === "arrange" && (
              <div
                className="sel-panel sel-arrange"
                role="group"
                aria-label="Arrange"
              >
                <div className="sel-section">Layer</div>
                <div className="sel-grid four">
                  <button onClick={() => arrangeSelection("front")}>
                    To front
                  </button>
                  <button onClick={() => arrangeSelection("forward")}>
                    Forward
                  </button>
                  <button onClick={() => arrangeSelection("backward")}>
                    Backward
                  </button>
                  <button onClick={() => arrangeSelection("back")}>
                    To back
                  </button>
                </div>
                {selection.ids.size > 1 && (
                  <>
                    <div className="sel-section">Align</div>
                    <div className="sel-grid six">
                      {(
                        [
                          ["left", "M5 4v16M8 8h10M8 15h6"],
                          ["center", "M12 4v16M6 8h12M8 15h8"],
                          ["right", "M19 4v16M6 8h10M10 15h6"],
                          ["top", "M4 5h16M8 8v10M15 8v6"],
                          ["middle", "M4 12h16M8 6v12M15 8v8"],
                          ["bottom", "M4 19h16M8 6v10M15 10v6"],
                        ] as [AlignMode, string][]
                      ).map(([mode, d]) => (
                        <button
                          key={mode}
                          aria-label={`Align ${mode}`}
                          title={`Align ${mode}`}
                          onClick={() => alignSelection(mode)}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d={d} />
                          </svg>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {selection.ids.size > 2 && (
                  <div className="sel-grid two">
                    <button onClick={() => distributeSelection("horizontal")}>
                      Space across
                    </button>
                    <button onClick={() => distributeSelection("vertical")}>
                      Space down
                    </button>
                  </div>
                )}
                <div className="sel-section">Transform</div>
                <div className="sel-grid two">
                  <button onClick={() => flipSelection("horizontal")}>
                    Flip horizontal
                  </button>
                  <button onClick={() => flipSelection("vertical")}>
                    Flip vertical
                  </button>
                  {canGroup && <button onClick={groupSelection}>Group</button>}
                  {selectedGroups.size > 0 && (
                    <button onClick={ungroupSelection}>Ungroup</button>
                  )}
                </div>
                <button
                  className="sel-toggle"
                  role="switch"
                  aria-checked={keepAspect}
                  onClick={() => {
                    setKeepAspect(!keepAspect);
                    setKeepAspectState(!keepAspect);
                  }}
                >
                  <span>Keep proportions when resizing</span>
                  <span className={`switch ${keepAspect ? "on" : ""}`} />
                </button>
                {!hiddenIsOpen() && (
                  <button onClick={() => void saveAsSticker()}>
                    Save as sticker
                  </button>
                )}
                <button onClick={() => void copySelectionAsImage()}>
                  Copy as image
                </button>
                <button
                  disabled={copyingText}
                  onClick={() => void copySelectionAsText()}
                >
                  {copyingText ? "Reading handwriting…" : "Copy as text"}
                </button>
              </div>
            )}
            {menuPanel === "style" && selectedPens.length > 0 && (
              <div
                className="sel-panel sel-style"
                role="group"
                aria-label="Line style"
              >
                <div className="segmented compact">
                  {([null, "dashed", "dotted"] as const).map((d) => (
                    <button
                      key={d ?? "solid"}
                      className={
                        (selectedPens[0]!.dash ?? null) === d ? "on" : ""
                      }
                      onClick={() => restyleSelection({ dash: d })}
                      aria-label={d ?? "Solid"}
                    >
                      <DashSample dash={d} />
                      <span>
                        {d === "dashed"
                          ? "Dashed"
                          : d === "dotted"
                            ? "Dotted"
                            : "Solid"}
                      </span>
                    </button>
                  ))}
                </div>
                {selectedLine && (
                  <div className="segmented compact">
                    <button
                      className={selectedLine.arrowStart ? "on" : ""}
                      onClick={() =>
                        restyleSelection({
                          arrowStart: !selectedLine.arrowStart,
                        })
                      }
                    >
                      <svg viewBox="0 0 32 12" aria-hidden="true">
                        <path d="M3 6h26M9 1.5 3 6l6 4.5" />
                      </svg>
                      <span>Start arrow</span>
                    </button>
                    <button
                      className={selectedLine.arrowEnd ? "on" : ""}
                      onClick={() =>
                        restyleSelection({ arrowEnd: !selectedLine.arrowEnd })
                      }
                    >
                      <svg viewBox="0 0 32 12" aria-hidden="true">
                        <path d="M3 6h26M23 1.5 29 6l-6 4.5" />
                      </svg>
                      <span>End arrow</span>
                    </button>
                  </div>
                )}
                <label className="sel-opacity">
                  <span>Width</span>
                  <Slider
                    value={lineWidth}
                    min={SHAPE_SIZE_RANGE.min}
                    max={SHAPE_SIZE_RANGE.max}
                    step={SHAPE_SIZE_RANGE.step}
                    label="Line width"
                    onInput={setLineWidth}
                    onCommit={(v) => {
                      if (Math.abs(v - (selectedPens[0]?.size ?? v)) > 0.01)
                        restyleSelection({ size: v });
                    }}
                  />
                  <span className="sel-value">{lineWidth.toFixed(1)}</span>
                </label>
              </div>
            )}
            {menuPanel === "color" && (
              <div className="sel-panel" role="group" aria-label="Colours">
                <div className="sel-swatches">
                  {PEN_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`sel-color${c === selectedColor ? " current" : ""}`}
                      style={{ background: c }}
                      aria-label={`Colour ${c}`}
                      onClick={() => recolorSelection(c)}
                    />
                  ))}
                  <label
                    className="sel-color custom"
                    aria-label="Custom colour"
                  >
                    <input
                      type="color"
                      value={selectedColor}
                      onChange={(e) => recolorSelection(e.target.value)}
                    />
                  </label>
                  <FavoriteColors standard={PEN_COLORS} value={selectedColor} onChange={recolorSelection} className="sel-color" on="current" />
                </div>
              </div>
            )}
            {menuPanel === "fill" && (
              <div className="sel-panel" role="group" aria-label="Fill">
                <div className="sel-swatches">
                  <button
                    className={`sel-color no-fill${selectedFill ? "" : " current"}`}
                    aria-label="No fill"
                    onClick={() => fillSelection(null, fillOpacity)}
                  />
                  {PEN_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`sel-color${c === selectedFill?.fill ? " current" : ""}`}
                      style={{ background: c }}
                      aria-label={`Fill ${c}`}
                      onClick={() => fillSelection(c, fillOpacity)}
                    />
                  ))}
                  <FavoriteColors standard={PEN_COLORS} value={selectedFill?.fill} onChange={(c) => fillSelection(c, fillOpacity)} className="sel-color" on="current" label="Fill" />
                </div>
                <label className="sel-opacity">
                  <span>Opacity</span>
                  <Slider
                    value={fillOpacity}
                    min={0.05}
                    max={1}
                    step={0.05}
                    label="Fill opacity"
                    onInput={(v) => {
                      setFillOpacity(v);
                      previewFill(v);
                    }}
                    onCommit={(v) => {
                      const current =
                        selectedFill?.fillOpacity ?? DEFAULT_FILL_OPACITY;
                      if (selectedFill?.fill && Math.abs(v - current) > 0.001)
                        fillSelection(selectedFill.fill, v);
                      else endPreview();
                    }}
                  />
                  <span className="sel-value">
                    {Math.round(fillOpacity * 100)}%
                  </span>
                </label>
              </div>
            )}
          </div>
          {editShape
            ? editShape.shape.vertices.map((q, i) => (
                <div
                  key={i}
                  className="vertex-handle"
                  data-handle={`v${i}`}
                  aria-label={
                    editShape.shape.closed
                      ? `Corner ${i + 1}`
                      : i === 0
                        ? "Start of line"
                        : i === editShape.shape.vertices.length - 1
                          ? "End of line"
                          : "Bend the line"
                  }
                  style={{
                    left: (q.x - selection.bounds.x) * scale,
                    top: (q.y - selection.bounds.y) * scale,
                  }}
                />
              ))
            : (["nw", "ne", "se", "sw", "n", "e", "s", "w"] as const).map(
                (h) => (
                  <div
                    key={h}
                    className={`selection-handle ${h}`}
                    data-handle={h}
                    aria-label="Resize"
                  />
                ),
              )}
          {!(editShape && !editShape.shape.closed) && (
            <div
              className="selection-rotate"
              data-handle="rotate"
              aria-label="Rotate"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M19 12a7 7 0 1 1-2.05-4.95M19 4.5V8h-3.5" />
              </svg>
            </div>
          )}
        </div>
      )}
      {lockedPick && (
        <div
          ref={selectionBoxRef}
          className="selection-box locked"
          style={{
            left: lockedPick.bounds.x * scale,
            top: lockedPick.bounds.y * scale,
            width: lockedPick.bounds.width * scale,
            height: lockedPick.bounds.height * scale,
          }}
        >
          <div
            ref={menuRef}
            className="selection-menu"
            role="toolbar"
            aria-label="Locked item"
          >
            <button className="sel-btn" aria-label="Unlock" onClick={() => unlockItems(lockedPick.ids)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19v-7a1.5 1.5 0 0 1 1.5-1.5zM8.5 10.5V7.5a3.5 3.5 0 0 1 6.7-1.4" />
              </svg>
              <span className="sel-label">Unlock</span>
            </button>
            <button
              className="sel-btn"
              aria-label="Flatten"
              title="Make a permanent part of the page"
              onClick={() => flattenItems(lockedPick.ids)}
            >
              <FlattenGlyph />
              <span className="sel-label">Flatten</span>
            </button>
          </div>
          <span className="locked-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19v-7a1.5 1.5 0 0 1 1.5-1.5zM8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />
            </svg>
          </span>
        </div>
      )}
      <div ref={badgeRef} className="gesture-badge" aria-hidden="true" />
      {page.strokes.map((s) => {
        if (!s.link || hiddenRef.current.has(s.id)) return null;
        const b = strokeBounds(s);
        if (isPlannerLayout(s)) {
          // The printed date is the link itself. Only its first line, so the Pencil can write below.
          // The same for a row of a list: its number is the link, the rest of the row is for writing.
          const tall = b.height > 60;
          const day = tall || b.width > 300;
          return (
            <button
              key={`link-${s.id}`}
              className="planner-link"
              style={{ left: b.x * scale, top: b.y * scale, width: (day ? 40 : b.width) * scale, height: (tall ? 34 : b.height) * scale }}
              aria-label={s.link.kind === 'add' ? s.text?.content : `Open ${s.text?.content || "page"}`}
              {...linkButton(s)}
            />
          );
        }
        return (
          <button
            key={`link-${s.id}`}
            className="link-badge"
            style={{ left: (b.x + b.width) * scale, top: b.y * scale }}
            aria-label={`Open link: ${describeLink(s.link)}`}
            title={describeLink(s.link)}
            {...linkButton(s)}
          >
            <LinkGlyph />
          </button>
        );
      })}
      <AudioPins page={page} hidden={hiddenRef.current} scale={scale} onChange={onChange} />
      {audioSpot && <AudioPlacer page={page} spot={audioSpot} scale={scale} onChange={onChange} onClose={() => setAudioSpot(null)} />}
      {linking && selection && (
        <LinkDialog
          notebookId={page.notebookId}
          link={selectedStrokes().find((s) => s.link)?.link ?? null}
          onSave={(link) => {
            const targets = selectedStrokes();
            replaceSelected(
              targets,
              targets.map((s) => {
                const { link: _old, ...rest } = s;
                return link
                  ? { ...rest, id: newId(), link }
                  : { ...rest, id: newId() };
              }),
            );
          }}
          onClose={() => setLinking(false)}
        />
      )}
      <div
        ref={textEditorRef}
        className={`text-editor${textEdit ? " open" : ""}`}
        style={
          textEdit
            ? {
                left: textEdit.at.x * scale,
                top: textEdit.at.y * scale,
                width: textEdit.width * textEdit.factor * scale,
              }
            : undefined
        }
      >
        {textEdit && (
          <div
            ref={formatBarRef}
            className="text-format"
            role="toolbar"
            aria-label="Text formatting"
            onPointerDown={(e) => e.preventDefault()}
          >
            <select
              aria-label="Font"
              value={textEdit.style.font}
              onChange={(e) =>
                patchDraft({
                  font: e.target.value as TextDraft["style"]["font"],
                })
              }
            >
              {TEXT_FONT_ORDER.map((f) => (
                <option key={f} value={f}>
                  {TEXT_FONTS[f].label}
                </option>
              ))}
            </select>
            <div className="stepper" aria-label="Text size">
              <button
                aria-label="Smaller"
                onClick={() =>
                  patchDraft({ size: Math.max(8, textEdit.style.size - 2) })
                }
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 12h12" />
                </svg>
              </button>
              <span>{textEdit.style.size}</span>
              <button
                aria-label="Larger"
                onClick={() =>
                  patchDraft({ size: Math.min(120, textEdit.style.size + 2) })
                }
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 12h12M12 6v12" />
                </svg>
              </button>
            </div>
            <span className="fmt-divider" />
            <button
              className={`fmt${textEdit.style.bold ? " on" : ""}`}
              aria-label="Bold"
              onClick={() => patchDraft({ bold: !textEdit.style.bold })}
            >
              <b>B</b>
            </button>
            <button
              className={`fmt${textEdit.style.italic ? " on" : ""}`}
              aria-label="Italic"
              onClick={() => patchDraft({ italic: !textEdit.style.italic })}
            >
              <i>I</i>
            </button>
            <button
              className={`fmt${textEdit.style.underline ? " on" : ""}`}
              aria-label="Underline"
              onClick={() =>
                patchDraft({ underline: !textEdit.style.underline })
              }
            >
              <u>U</u>
            </button>
            <span className="fmt-divider" />
            {(["left", "center", "right"] as const).map((a) => (
              <button
                key={a}
                className={`fmt${textEdit.style.align === a ? " on" : ""}`}
                aria-label={`Align ${a}`}
                onClick={() => patchDraft({ align: a })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d={
                      a === "left"
                        ? "M4 6h16M4 10h10M4 14h16M4 18h10"
                        : a === "center"
                          ? "M4 6h16M7 10h10M4 14h16M7 18h10"
                          : "M4 6h16M10 10h10M4 14h16M10 18h10"
                    }
                  />
                </svg>
              </button>
            ))}
            <span className="fmt-divider" />
            {PEN_COLORS.slice(0, 6).map((c) => (
              <button
                key={c}
                className={`fmt-color${textEdit.color === c ? " on" : ""}`}
                style={{ background: c }}
                aria-label={`Text colour ${c}`}
                onClick={() => patchDraft({ color: c })}
              />
            ))}
            <label className="fmt-color custom" aria-label="Custom text colour">
              <input
                type="color"
                value={textEdit.color}
                onChange={(e) => patchDraft({ color: e.target.value })}
              />
            </label>
            <FavoriteColors standard={PEN_COLORS.slice(0, 6)} value={textEdit.color} onChange={(c) => patchDraft({ color: c })} className="fmt-color" on="on" label="Text colour" />
            <button
              className={`fmt${textEdit.style.background ? " on" : ""}`}
              aria-label="Highlight behind text"
              title="Background"
              onClick={() =>
                patchDraft({
                  background: textEdit.style.background ? null : "#fff3b0",
                })
              }
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect
                  x="3.5"
                  y="5"
                  width="17"
                  height="14"
                  rx="2.5"
                  fill="currentColor"
                  fillOpacity="0.18"
                />
                <path d="M8 15.5 12 8l4 7.5M9.5 13h5" />
              </svg>
            </button>
            <button className="fmt done" onClick={() => commitText()}>
              Done
            </button>
          </div>
        )}
        <textarea
          ref={textAreaRef}
          className="textbox-input"
          aria-label="Text"
          spellCheck
          value={textEdit?.content ?? ""}
          placeholder={textEdit ? "Type here" : undefined}
          onChange={(e) => {
            const content = e.target.value;
            setTextEdit((d) => (d ? { ...d, content } : d));
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") commitText();
          }}
          style={
            textEdit
              ? {
                  fontFamily: TEXT_FONTS[textEdit.style.font].css,
                  fontSize: textEdit.style.size * textEdit.factor * scale,
                  fontWeight: textEdit.style.bold ? 700 : 400,
                  fontStyle: textEdit.style.italic ? "italic" : "normal",
                  color: displayColor(textEdit.color, dark),
                  textAlign: textEdit.style.align,
                  textDecoration: textEdit.style.underline
                    ? "underline"
                    : undefined,
                  padding: `${Math.max(2, textEdit.style.size * 0.3) * textEdit.factor * scale}px`,
                  lineHeight: 1.3,
                  background: textEdit.style.background
                    ? displayColor(textEdit.style.background, dark)
                    : undefined,
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
