export type ID = string;

/** Older versions draw templates they don't know as blank paper. */
export type PaperTemplate = 'blank' | 'ruled' | 'grid' | 'dotted' | 'cornell' | 'music' | 'isometric';
/**
 * 'image' items are pictures placed on the page. They are stored as strokes so they share
 * everything strokes have: immutable ids, tombstones, sync merge, undo, select / move / resize /
 * rotate, and layering. Their `points` are the 4 corners (top-left, top-right, bottom-right,
 * bottom-left, pressure 0) and `image.fileId` points at the picture in the files table.
 */
export type InkTool = 'pen' | 'highlighter' | 'image' | 'text' | 'tape' | 'audio';

/** Pen types. Each is a different response to Pencil pressure and a different look. */
export type BrushKind =
  | 'fountain'
  | 'ballpoint'
  | 'pencil'
  | 'brush'
  | 'fineliner'
  | 'marker'
  | 'calligraphy'
  | 'crayon';

/** Printed "+ Add …" of a template page: makes the next page of the set and its links (ink/formNotebooks.ts). */
export interface AddLink {
  kind: 'add';
  what: 'type' | 'problem' | 'topic' | 'chapter' | 'page';
  /** For problems: the number and name of their type. */
  n?: number;
  name?: string;
}

/** Where an item's link goes: a web address, a page of this notebook, or another notebook. */
export type StrokeLink = { kind: 'url'; url: string } | { kind: 'page'; pageId: string } | { kind: 'notebook'; notebookId: string } | AddLink;

/** Line style of a stroke (shapes, lines). Missing = solid. */
export type DashStyle = 'dashed' | 'dotted';

/** Fonts for text boxes (each maps to fonts the iPad has; see ink/text.ts). */
export type TextFont = 'sans' | 'serif' | 'mono' | 'rounded' | 'hand';

/**
 * A text box. Laid out at its own size (`width` × `height` page units, `size` = font size) and
 * then mapped onto the stroke's 4 corner points, exactly like a picture: so moving, resizing,
 * rotating, layering, undo and sync all work unchanged.
 */
export interface TextContent {
  content: string;
  font: TextFont;
  size: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right';
  /** Box size the text was laid out in (page units). */
  width: number;
  height: number;
  /** Optional background colour behind the text. */
  background?: string;
}

/**
 * Per-pen look, saved with each stroke so it draws the same on every device.
 * Missing values use the pen type's defaults (ink/brushes.ts).
 */
export interface PenStyle {
  /** 0–1 ink opacity. */
  opacity?: number;
  /** How much Pencil pressure changes the width (0 = none, 1 = a lot). */
  thinning?: number;
  /** Tapered ends, page units. */
  taper?: number;
  /** Extra smoothing of wobbly lines, 0–1. */
  stabilize?: number;
}

/** A4 at 96 dpi. All ink is stored in these page units, independent of screen size or zoom. */
export const PAGE_WIDTH = 794;
export const PAGE_HEIGHT = 1123;

export interface Stroke {
  id: ID;
  tool: InkTool;
  color: string;
  /** Base width in page units. */
  size: number;
  /** Flat list of [x, y, pressure, x, y, pressure, ...] in page units. */
  points: number[];
  /** False for mouse/finger input, where pressure is simulated from speed. */
  hasPressure: boolean;
  /** Pen type (pens only). Missing on older strokes = fountain pen. */
  brush?: BrushKind;
  /** Pen look overrides (opacity, pressure response, taper, smoothing). */
  penStyle?: PenStyle;
  /** Dashed or dotted line. Missing = solid. */
  dash?: DashStyle;
  /** Arrowheads at the start / end of an open line. */
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /** Locked (Drawboard-style): not selectable, movable or erasable until unlocked. */
  locked?: boolean;
  /**
   * Flattened: part of the page for good. Cannot be selected, erased, unlocked or undone. Always set together with `locked`, so versions of the
   * app that do not know it leave the item alone as well.
   */
  flat?: boolean;
  /** Printed by an own paper (always with `flat`): a new page after this one has it too (db/savedInk.ts). */
  paper?: true;
  /** Items with the same group id select, move and resize together. */
  group?: string;
  /** Tapping the item's link badge opens this. */
  link?: StrokeLink;
  /** Written while recording: which recording, and when (ms into it). Replays with the audio. */
  audio?: { rec: ID; t: number };
  /** Audio pins only (tool 'audio', ink/audioPins.ts): the recording it plays, and from where (ms). */
  pin?: { rec: ID; t: number };
  /** How audio was linked before there were pins; turned into a pin when the notebook is opened. */
  audioLink?: { id: ID; rec: ID; t: number };
  /** Text boxes only (tool 'text'): its 4 corners are in `points`, like a picture. */
  text?: TextContent;
  /** Fill inside the shape (closed along its points). Missing = no fill. Strokes are
   *  immutable, so changing the fill makes a new stroke (new id) like recolouring. */
  fill?: string;
  /** Fill opacity 0–1 (default 0.3). */
  fillOpacity?: number;
  /**
   * Pictures only (tool 'image'). Tape (tool 'tape') is a band `size` wide along `points` that
   * hides what is under it until tapped.
   */
  image?: { fileId: ID; /** Shown part as fractions of the picture (ink/crop.ts); `points` are the corners of that part. Missing = all of it. */ crop?: { x: number; y: number; w: number; h: number } };
  /**
   * Stacking order: items are drawn oldest first, so a larger createdAt is in front.
   * "Bring to front / send to back" give the item a new createdAt (fractions allowed).
   */
  createdAt: number;
}

/** A page drawn on top of a page of an imported PDF (the PDF itself is in the files store). */
export interface PdfBackground {
  kind: 'pdf';
  fileId: ID;
  /** 0-based page number in the PDF. */
  pageIndex: number;
  /** Part of an own paper: the next page has it too (db/savedInk.ts). */
  paper?: true;
}

/** An imported file (currently PDFs). Immutable; synced to Google Drive as-is. */
export interface StoredFile {
  id: ID;
  name: string;
  mime: string;
  size: number;
  data: Blob;
  createdAt: number;
  /** 1 once a copy is in Google Drive. */
  uploaded: 0 | 1;
}

export interface Page {
  id: ID;
  notebookId: ID;
  template: PaperTemplate;
  width: number;
  height: number;
  /** Imported PDF page shown under the ink. */
  background?: PdfBackground;
  /** Whiteboard page: grows to the right and down as ink nears its edges (never shrinks). */
  grows?: boolean;
  /** Paper colour (hex). Missing = white. Night mode pages ignore it. */
  paper?: string;
  strokes: Stroke[];
  /** Tombstones: ids of erased strokes, kept so deletions survive merges with other devices. */
  deletedStrokeIds: ID[];
  updatedAt: number;
  /** 1 = has local changes not yet uploaded to Google Drive. */
  dirty: 0 | 1;
}

interface LibraryBase {
  id: ID;
  /** Containing folder, or null for the library root. */
  parentId: ID | null;
  createdAt: number;
  updatedAt: number;
  /** Set when moved to Trash. Purged automatically after 30 days. */
  trashedAt: number | null;
  favorite: boolean;
  /** Place in "My order" (small first), and when it was put there: merged on its own, so that arranging is not an edit. */
  order?: { n: number; at: number };
  /** Permanently deleted. Kept as a tombstone so the deletion syncs to other devices. */
  deleted: boolean;
  /** Only in the hidden library: the folders it was in when it was hidden, nearest first. */
  hiddenFrom?: ID[];
}

export interface Folder extends LibraryBase {
  kind: 'folder';
  name: string;
  color: string;
}

export interface Notebook extends LibraryBase {
  kind: 'notebook';
  name: string;
  coverColor: string;
  template: PaperTemplate;
  pageIds: ID[];
  /** Removed pages, so a page deleted on one device isn't brought back by another. */
  deletedPageIds: ID[];
  /** Deleted pages that can still be put back (db/pageTrash.ts). */
  trashedPages?: TrashedPage[];
  tags: string[];
  lastOpenedAt: number | null;
  /** Page look: night mode ('dark'), always light, or missing = follow the app's appearance. */
  pageTheme?: 'light' | 'dark';
  /** In night mode, also invert imported PDF pages (white PDFs become dark). */
  invertPdf?: boolean;
  /** Size of new pages (page units). Missing = A4 portrait. Each page keeps its own size. */
  pageSize?: { width: number; height: number };
  /** Paper colour of new pages (hex). Missing = white. */
  paper?: string;
  /** Library card shows a coloured cover with the name (false/missing = the first page). */
  cover?: boolean;
  /**
   * Notebook passcode (only a salted PBKDF2 hash). A lock screen on your devices; shared links
   * of a locked notebook are encrypted with the passcode itself (see share/).
   */
  lock?: NotebookLock;
  /** Audio recordings made in this notebook (the audio itself is in the files table). */
  recordings?: Recording[];
  /** Deleted recordings, so another device doesn't bring them back. */
  deletedRecordingIds?: ID[];
  /** Bookmarked pages (the notebook's contents). Merged like recordings. */
  bookmarks?: Bookmark[];
  /** Headings chosen for all pages of a kind in a template notebook, also later ones (ink/formEdit.ts). Last change wins. */
  formHeadings?: Record<string, FormHeading[]>;
  /** Removed bookmarks, so another device doesn't bring them back. */
  deletedBookmarkIds?: ID[];
}

/** A deleted page in the Trash. */
export interface TrashedPage {
  id: ID;
  at: number;
  /** Where it was in the notebook. */
  index: number;
  /** Put back or deleted for good (kept, so that another device does not bring it back). */
  gone?: true;
}

/** A printed heading of a template page: its left edge and baseline, at the layout's own size. */
export interface FormHeading {
  text: string;
  x: number;
  y: number;
}

export interface Recording {
  id: ID;
  /** The audio file (files table; synced as file_<id>.m4a / .webm). */
  fileId: ID;
  name: string;
  createdAt: number;
  durationMs: number;
  /** A voice note, made for one spot of a page. */
  note?: boolean;
}

export interface NotebookLock {
  salt: string;
  hash: string;
  iterations: number;
  /** Lock again: 0 = when the notebook is closed, otherwise after this many minutes. */
  relockMinutes: number;
}

/** Notebook settings changed through setNotebookSettings (last change wins when syncing). */
export type NotebookSettings = Partial<Pick<Notebook, 'pageTheme' | 'invertPdf' | 'pageSize' | 'lock' | 'bookmarks' | 'deletedBookmarkIds' | 'cover' | 'paper' | 'formHeadings'>>;

/** A bookmarked page with its title (shown in the notebook's contents). */
export interface Bookmark {
  id: ID;
  pageId: ID;
  title: string;
  createdAt: number;
}

export type LibraryItem = Folder | Notebook;

export function newId(): ID {
  return crypto.randomUUID();
}

export const FOLDER_COLORS = ['#5b8def', '#34a853', '#f4b400', '#ea4335', '#a142f4', '#00a5b5', '#8d6e63', '#607d8b'];
export const COVER_COLORS = ['#2f6fde', '#1e8e3e', '#d93025', '#f29900', '#9334e6', '#12a4af', '#5f6368', '#202124'];
