/**
 * Linked monthly planner: a month overview page whose day numbers link to one page per day,
 * and each day page links back to the month. The planner layout is made of locked text boxes
 * and lines, so it can't be moved or erased by accident (long-press to unlock). Their links have
 * no badge (InkPage): tap the date itself, or with a finger anywhere in its square.
 */
import { createNotebookFromPages } from '../db/library';
import { applyStrokeChange } from '../db/pages';
import type { NoteboardDB } from '../db/db';
import { isPlannerLayout } from './selection';
import { paddingFor } from './text';
import { newId, PAGE_HEIGHT, PAGE_WIDTH, type ID, type Notebook, type Stroke, type StrokeLink } from '../model/types';

const INK = '#1b1c1f';
const MUTED = '#74767d';
/** Mid grey, mostly see-through: a quiet line on white paper and in night mode alike. */
const LINE = '#8a8c93';
const MARGIN = 48;
const RIGHT = PAGE_WIDTH - MARGIN;

let order = 1;
/** Text whose left edge (or right edge, for right-aligned text) is exactly at the side of the box. */
function textBox(x: number, y: number, w: number, h: number, content: string, opts: { size?: number; bold?: boolean; align?: 'left' | 'right'; color?: string; link?: StrokeLink } = {}): Stroke {
  const size = opts.size ?? 16;
  const left = opts.align === 'right' ? x : x - paddingFor(size);
  const width = w + paddingFor(size);
  return {
    id: newId(),
    tool: 'text',
    color: opts.color ?? INK,
    size: 0,
    hasPressure: false,
    createdAt: order++,
    locked: true,
    points: [left, y, 0, left + width, y, 0, left + width, y + h, 0, left, y + h, 0],
    text: { content, font: 'sans', size, width, height: h, bold: opts.bold, align: opts.align ?? 'left' },
    ...(opts.link ? { link: opts.link } : {}),
  };
}
function path(points: number[], strong = false): Stroke {
  return {
    id: newId(),
    tool: 'pen',
    brush: 'fineliner',
    penStyle: { opacity: strong ? 0.7 : 0.34 },
    color: LINE,
    size: 1.2,
    hasPressure: false,
    createdAt: order++,
    locked: true,
    points,
  };
}
const line = (x1: number, y1: number, x2: number, y2: number, strong = false) => path([x1, y1, 0.5, x2, y2, 0.5], strong);
const circle = (x: number, y: number, r: number) =>
  path(Array.from({ length: 33 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 16), y + r * Math.sin((i * Math.PI) / 16), 0.5]).flat(), true);

/** Lines to write on, from `top` to `bottom`. */
function writingLines(x1: number, x2: number, top: number, bottom: number, gap: number): Stroke[] {
  const out: Stroke[] = [];
  for (let y = top + gap; y <= bottom; y += gap) out.push(line(x1, y, x2, y));
  return out;
}

/** Monday-first weekday of a date: 0 = Monday … 6 = Sunday. */
const weekday = (d: Date) => (d.getDay() + 6) % 7;

/** The strokes of the month overview page (exported for tests). */
export function monthPage(year: number, month: number, dayPageIds: ID[]): Stroke[] {
  const out: Stroke[] = [];
  const first = new Date(year, month, 1);
  out.push(textBox(MARGIN, 52, 520, 64, first.toLocaleDateString(undefined, { month: 'long' }), { size: 42, bold: true }));
  out.push(textBox(RIGHT - 160, 69, 160, 40, String(year), { size: 24, align: 'right', color: MUTED }));

  const top = 176;
  const cw = (RIGHT - MARGIN) / 7;
  const before = weekday(first);
  const days = new Date(year, month + 1, 0).getDate();
  const rows = Math.ceil((before + days) / 7);
  const ch = rows > 5 ? 116 : 138;
  const bottom = top + rows * ch;
  for (let i = 0; i < 7; i++) {
    const name = new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' }); // 1 January 2024 was a Monday
    out.push(textBox(MARGIN + i * cw + 8, top - 30, cw - 10, 24, name, { size: 13, bold: true, color: MUTED }));
  }
  for (let r = 0; r <= rows; r++) out.push(line(MARGIN, top + r * ch, RIGHT, top + r * ch, r === 0));
  for (let c = 1; c < 7; c++) out.push(line(MARGIN + c * cw, top, MARGIN + c * cw, bottom));
  for (let d = 1; d <= days; d++) {
    const cell = before + d - 1;
    const x = MARGIN + (cell % 7) * cw;
    const y = top + Math.floor(cell / 7) * ch;
    // The box fills the square, so that a tap anywhere in it opens the day.
    out.push(textBox(x + 8, y + 4, cw - 10, ch - 6, String(d), { size: 17, bold: true, color: cell % 7 > 4 ? MUTED : INK, link: { kind: 'page', pageId: dayPageIds[d - 1]! } }));
  }

  out.push(textBox(MARGIN, bottom + 28, 300, 26, 'Notes', { size: 15, bold: true }));
  out.push(...writingLines(MARGIN, RIGHT, bottom + 44, PAGE_HEIGHT - 40, 34));
  return out;
}

const FIRST_HOUR = 7;
const LAST_HOUR = 21;

/** The strokes of one day page. */
export function dayPage(date: Date, monthPageId: ID): Stroke[] {
  const out: Stroke[] = [];
  const month = date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  out.push(textBox(MARGIN, 44, 90, 78, String(date.getDate()), { size: 52, bold: true }));
  out.push(textBox(MARGIN + 80, 57, 300, 34, date.toLocaleDateString(undefined, { weekday: 'long' }), { size: 21, bold: true }));
  out.push(textBox(MARGIN + 80, 86, 300, 26, month, { size: 15, color: MUTED }));
  out.push(textBox(RIGHT - 170, 66, 170, 34, '‹ Month overview', { size: 15, bold: true, align: 'right', color: MUTED, link: { kind: 'page', pageId: monthPageId } }));
  out.push(line(MARGIN, 136, RIGHT, 136, true));

  const top = 200;
  const end = PAGE_HEIGHT - 48;
  const label = (x: number, y: number, text: string) => out.push(textBox(x, y, 300, 26, text, { size: 15, bold: true }));

  // Left: the hours of the day.
  const leftEnd = 372;
  label(MARGIN, 158, 'Schedule');
  const step = (end - top) / (LAST_HOUR - FIRST_HOUR + 1);
  for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) {
    const y = top + (h - FIRST_HOUR) * step;
    out.push(line(MARGIN, y, leftEnd, y));
    out.push(textBox(MARGIN, y + 3, 60, 22, new Date(2024, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' }), { size: 12, color: MUTED }));
  }
  out.push(line(MARGIN, end, leftEnd, end));

  // Right: what matters today, and room to write.
  const x = 420;
  label(x, 158, 'Priorities');
  const row = 42;
  for (let i = 0; i < 5; i++) {
    const y = top + i * row;
    out.push(circle(x + 9, y + row / 2, 8));
    out.push(line(x + 32, y + row - 4, RIGHT, y + row - 4));
  }
  const notes = top + 5 * row + 30;
  label(x, notes, 'Notes');
  out.push(...writingLines(x, RIGHT, notes + 24, end, 34));
  return out;
}

/** The month on a planner's first page ("May"), or null when the page is not a planner's. */
export async function plannerMonth(db: NoteboardDB, pageId: ID): Promise<string | null> {
  const printed = await db.strokes.where('pageId').equals(pageId).filter((s) => s.tool === 'text' && !!s.locked && isPlannerLayout(s)).toArray();
  // The month is the first thing drawn; only the overview has a link for every day.
  if (printed.filter((s) => s.link?.kind === 'page').length < 28) return null;
  return printed.reduce((a, b) => (b.createdAt < a.createdAt ? b : a)).text?.content ?? null;
}

/** Creates the planner notebook for a month. */
export async function createMonthPlanner(db: NoteboardDB, year: number, month: number, parentId: ID | null): Promise<Notebook> {
  const days = new Date(year, month + 1, 0).getDate();
  const name = `Planner – ${new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`;
  const specs = [{ width: PAGE_WIDTH, height: PAGE_HEIGHT, template: 'blank' as const }, ...Array.from({ length: days }, () => ({ width: PAGE_WIDTH, height: PAGE_HEIGHT, template: 'blank' as const }))];
  const notebook = await createNotebookFromPages(db, name, parentId, specs);
  const [monthId, ...dayIds] = notebook.pageIds as [ID, ...ID[]];
  await applyStrokeChange(db, monthId, monthPage(year, month, dayIds), []);
  for (let d = 1; d <= days; d++) await applyStrokeChange(db, dayIds[d - 1]!, dayPage(new Date(year, month, d), monthId), []);
  return notebook;
}
