import {
  bankIndexRow,
  courseChapter,
  coursePage,
  cutName,
  examTopic,
  FORMS,
  formulaTopic,
  label,
  MAX_CHAPTERS,
  MAX_EXAM_TOPICS,
  MAX_PROBLEMS,
  MAX_TOPICS,
  MAX_TYPES,
  problemPage,
  SECTIONS,
  typePage,
} from './forms';
import { newId } from '../model/types';
import { scaleStrokeXY, strokeBounds, translateStroke, type Point, type Rect } from './geometry';
import { INK, line, MARGIN as M, RIGHT } from './printed';
import { isPlannerLayout } from './selection';
import { paddingFor } from './text';
import type { FormHeading, ID, Stroke } from '../model/types';

/**
 * Changing template pages afterwards (forms.ts prints them): which rows and headings a page has,
 * read from what is printed on it, so it works for every notebook made from a template. Only
 * printed items are replaced. Nothing here knows about the database (see formNotebooks.ts).
 */

export const isPrinted = (s: Stroke) => !!s.locked && isPlannerLayout(s);

/** Size of the printed layout compared to when it was made (the page size can be changed). */
export function layoutScale(strokes: Stroke[]): number {
  const t = strokes.find((s) => isPrinted(s) && s.text?.content);
  return t ? (t.points[3]! - t.points[0]!) / t.text!.width || 1 : 1;
}
export const atScale = (strokes: Stroke[], k: number) =>
  Math.abs(k - 1) < 0.005 ? strokes : strokes.map((s) => ({ ...scaleStrokeXY(s, { x: 0, y: 0 }, k, k, s.id), createdAt: s.createdAt }));

/** Where an item is, in the layout's own units. */
function place(s: Stroke, k: number): Rect {
  const b = strokeBounds(s);
  const pad = isPrinted(s) ? s.size : 0;
  return { x: (b.x + pad) / k, y: (b.y + pad) / k, width: (b.width - 2 * pad) / k, height: (b.height - 2 * pad) / k };
}

// ---- Rows: types, problems, topics and chapters ---------------------------------------------

export type RowKind = 'type' | 'problem' | 'topic' | 'chapter' | 'exam';
export interface FormRow {
  kind: RowKind;
  /** Counts from 0. */
  index: number;
  name: string;
  /** "Chapter 3", "Problem 2.1". */
  title: string;
  printed: Stroke[];
  /** The user's own writing in the row. */
  ink: Stroke[];
  /** Pages the row opens. */
  pageIds: ID[];
}

const TITLES: Record<RowKind, string> = { type: 'Type', problem: 'Problem', topic: 'Topic', chapter: 'Chapter', exam: 'Topic' };
const ROWS: Record<RowKind, { max: number; rect: (i: number) => Rect }> = {
  type: { max: MAX_TYPES, rect: (i) => ({ x: M, y: 176 + i * 62, width: 698, height: 62 }) },
  problem: { max: MAX_PROBLEMS, rect: (i) => ({ x: M, y: 372 + i * 44, width: 698, height: 44 }) },
  topic: { max: MAX_TOPICS, rect: (i) => ({ x: M + (i % 2) * 358, y: 144 + Math.floor(i / 2) * 152, width: 340, height: 132 }) },
  chapter: { max: MAX_CHAPTERS, rect: (i) => ({ x: M, y: 136 + i * 94, width: 698, height: 94 }) },
  exam: { max: MAX_EXAM_TOPICS, rect: (i) => ({ x: M, y: 206 + i * 43, width: 698, height: 43 }) },
};
export const maxRows = (kind: RowKind) => ROWS[kind].max;

export const titleOf = (strokes: Stroke[]) => strokes.find((s) => isPrinted(s) && s.text?.bold && s.text.size > 20)?.text?.content ?? '';

/** The list printed on this page, if it has one. `type` is the number of the type (from 0) for problems. */
export function listOf(strokes: Stroke[]): { kind: RowKind; type: number } | null {
  const printed = strokes.filter(isPrinted);
  for (const s of printed) if (s.link?.kind === 'add' && s.link.what !== 'page') return { kind: s.link.what, type: (s.link.n ?? 1) - 1 };
  const syllabus = titleOf(printed) === 'Syllabus' && printed.some((s) => s.link?.kind === 'page' && s.text?.content === 'Past papers ›');
  return syllabus ? { kind: 'exam', type: 0 } : null;
}

const holds = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.width && y > r.y && y < r.y + r.height;

/** The rows of the list on this page. Of a syllabus all rows, also the empty ones. */
export function rowsOf(strokes: Stroke[]): FormRow[] {
  const list = listOf(strokes);
  if (!list) return [];
  const { kind, type } = list;
  const k = layoutScale(strokes);
  const placed = strokes.map((s) => ({ s, at: place(s, k) }));
  const out: FormRow[] = [];
  for (let index = 0; index < ROWS[kind].max; index++) {
    const rect = ROWS[kind].rect(index);
    const here = placed.filter(({ at }) => holds(rect, at.x + at.width / 2, at.y + at.height / 2));
    const number = kind === 'problem' ? `${type + 1}.${index + 1}` : String(index + 1);
    const printed = here
      .filter(({ s, at }) => {
        if (!isPrinted(s)) return false;
        if (kind === 'exam') return !!s.text?.content;
        // The lines of the table stay.
        return at.height <= rect.height + 8 && (kind === 'chapter' || at.width < 600 || !!s.text);
      })
      .map(({ s }) => s);
    if (kind !== 'exam' && !printed.some((s) => s.text?.bold && s.text.content === number)) continue;
    out.push({
      kind,
      index,
      name: printed.find((s) => s.text?.content && !s.text.bold && !s.link)?.text?.content ?? '',
      title: `${TITLES[kind]} ${number}`,
      printed,
      ink: here.filter(({ s, at }) => !isPrinted(s) && at.height <= rect.height * 1.4 && at.width <= rect.width * 1.2).map(({ s }) => s),
      pageIds: [...new Set(printed.flatMap((s) => (s.link?.kind === 'page' && s.link.pageId ? [s.link.pageId] : [])))],
    });
  }
  return out;
}

/** The row at this place of the page (page units), to press and hold it. */
export function rowAt(strokes: Stroke[], p: Point): FormRow | undefined {
  const list = listOf(strokes);
  if (!list) return undefined;
  const k = layoutScale(strokes);
  return rowsOf(strokes).find((r) => holds(ROWS[r.kind].rect(r.index), p.x / k, p.y / k));
}

/** Whether the row can be given a (new) name: one printed over handwriting would be unreadable. */
export const canName = (row: FormRow) => row.kind !== 'problem' && (!!row.name || !row.ink.length);

/** The printed name of a row. */
export function rowName(kind: RowKind, index: number, name: string): Stroke[] {
  const none = SECTIONS.map(() => '');
  const all =
    kind === 'type' ? bankIndexRow(index, name, '')
    : kind === 'topic' ? formulaTopic(index, name, '')
    : kind === 'chapter' ? courseChapter(index, name, none)
    : kind === 'exam' ? examTopic(index, name)
    : [];
  return all.filter((s) => s.text?.content && !s.text.bold && !s.link);
}

/** Rows with something in them (a syllabus also has empty ones). */
export const filledRows = (strokes: Stroke[]) => rowsOf(strokes).filter((r) => r.kind !== 'exam' || r.name || r.ink.length);
/** Whether there are empty places between the rows. */
export const hasGaps = (strokes: Stroke[]) => filledRows(strokes).some((r, i) => r.index !== i);

/** Moves a row to another place in the list, with the writing in it, and gives it that number. */
export function moveRow(row: FormRow, to: number, k: number): { added: Stroke[]; removedIds: ID[] } {
  const a = ROWS[row.kind].rect(row.index);
  const b = ROWS[row.kind].rect(to);
  const items = [...row.printed, ...row.ink];
  return {
    added: items.map((s) => {
      const moved = translateStroke(s, (b.x - a.x) * k, (b.y - a.y) * k, newId());
      const number = isPrinted(s) && s.text?.bold && !s.link && /^(\d+\.)?\d+$/.exec(s.text.content);
      return number ? { ...moved, text: { ...s.text!, content: `${number[1] ?? ''}${to + 1}` } } : moved;
    }),
    removedIds: items.map((s) => s.id),
  };
}

/** The printed items of a row's page that show its old number, with the new one. */
export function renumbered(strokes: Stroke[], kind: RowKind, from: number, to: number, type: number): { added: Stroke[]; removedIds: ID[] } {
  const swap = (content: string): string => {
    const [a, b] = [from + 1, to + 1];
    if (kind === 'chapter') return content.replace(new RegExp(`^Chapter ${a}(?=:|$)`), `Chapter ${b}`);
    if (kind === 'topic') return content === `Topic ${a}` ? `Topic ${b}` : content;
    if (kind === 'problem') return content === `Problem ${type + 1}.${a}` ? `Problem ${type + 1}.${b}` : content;
    if (kind === 'type') return content === `Type ${a}` ? `Type ${b}` : content.replace(new RegExp(`^(Problem )?${a}\\.(?=\\d+$)`), `$1${b}.`);
    return content;
  };
  const added: Stroke[] = [];
  const removedIds: ID[] = [];
  for (const s of strokes) {
    if (!isPrinted(s) || !s.text?.content) continue;
    const content = swap(s.text.content);
    const addsHere = kind === 'type' && s.link?.kind === 'add' && s.link.what === 'problem';
    if (content === s.text.content && !addsHere) continue;
    added.push({ ...s, id: newId(), text: { ...s.text, content }, ...(addsHere ? { link: { ...s.link!, n: to + 1 } as Stroke['link'] } : {}) });
    removedIds.push(s.id);
  }
  return { added, removedIds };
}

// ---- Headings ------------------------------------------------------------------------------

/** What kind of page this is: its layout as it was designed, and where its headings are shared. */
export interface HeadingKind {
  key: string;
  design: Stroke[];
  /** "All chapters"; null for single pages, which are only changed one at a time. */
  all: string | null;
}

function kindOf(strokes: Stroke[]): HeadingKind | null {
  const printed = strokes.filter(isPrinted);
  const list = listOf(printed);
  if (list) return list.kind === 'problem' ? { key: 'type', design: typePage(0, '', ''), all: 'All types' } : null;
  const title = titleOf(printed);
  if (!title) return null;
  if (printed.some((s) => s.link?.kind === 'page')) {
    if (/^Problem \d+\.\d+$/.test(title)) return { key: 'problem', design: problemPage(0, 0, '', ''), all: 'All problems' };
    const section = (SECTIONS as readonly string[]).indexOf(title);
    return section < 0 ? null : { key: `course:${section}`, design: coursePage(0, section, '', '', SECTIONS.map(() => '')), all: 'All chapters' };
  }
  for (const form of FORMS) {
    if (form.linked) continue;
    const design = form.draw();
    if (titleOf(design) === title) return { key: form.id, design, all: null };
  }
  return null;
}
/** The kind of this template page; null when it has no headings that can be changed. */
export function headingKind(strokes: Stroke[]): HeadingKind | null {
  const kind = kindOf(strokes);
  return kind && readHeadings(kind.design).length ? kind : null;
}

const HEADING_SIZE = 15;
const PAD = paddingFor(HEADING_SIZE);
const near = (a: number, b: number, by = 2) => Math.abs(a - b) <= by;

/** The headings printed on a page, from top to bottom. */
export function readHeadings(strokes: Stroke[]): (FormHeading & { id: ID })[] {
  const k = layoutScale(strokes);
  return strokes
    .filter((s) => isPrinted(s) && s.text?.bold && s.text.size === HEADING_SIZE && s.color === INK && !s.link && s.text.content && !/^\d+\.\d+$/.test(s.text.content))
    .map((s) => ({
      id: s.id,
      text: s.text!.content,
      x: Math.round(s.points[0]! / k + PAD),
      y: Math.round(s.points[1]! / k + HEADING_SIZE + PAD),
    }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Lines to write on that lie under each other. */
interface Lane {
  x1: number;
  x2: number;
  ys: number[];
}
const asLine = (s: Stroke, k = 1) =>
  s.tool === 'pen' && s.points.length === 6 && near(s.points[1]!, s.points[4]!, 0.5) && (s.penStyle?.opacity ?? 1) < 0.5
    ? { x1: s.points[0]! / k, x2: s.points[3]! / k, y: s.points[1]! / k }
    : null;

/** The lines to write on, as if there were no headings between them. */
function lanesOf(design: Stroke[]): Lane[] {
  const lanes: Lane[] = [];
  for (const s of design) {
    const l = asLine(s);
    if (!l) continue;
    const lane = lanes.find((x) => near(x.x1, l.x1) && near(x.x2, l.x2));
    if (lane) lane.ys.push(l.y);
    else lanes.push({ x1: l.x1, x2: l.x2, ys: [l.y] });
  }
  const headings = readHeadings(design);
  return lanes.flatMap((lane) => {
    // Writing lines are 34 apart; lines of tables and fields are not.
    const ys = lane.ys.filter((y) => lane.ys.some((o) => near(Math.abs(o - y), 34, 0.1))).sort((a, b) => a - b);
    if (!ys.length) return [];
    for (const h of headings) {
      if (h.x < lane.x1 - 2 || h.x > lane.x2) continue;
      const below = ys.find((y) => y > h.y);
      const above = [...ys].reverse().find((y) => y < h.y);
      if (below === undefined || below - h.y > 60) continue;
      if (above === undefined || below - above > 130) ys.push(below - 34);
      else {
        const n = Math.round((below - above) / 34);
        for (let i = 1; i < n; i++) ys.push(above + ((below - above) * i) / n);
      }
      ys.sort((a, b) => a - b);
    }
    return [{ ...lane, ys }];
  });
}
/** Lines this close to the baseline of a heading make room for it. */
const ROOM = 24;

/** Whether more headings can be put on this kind of page. */
export const canAddHeadings = (kind: HeadingKind) => lanesOf(kind.design).length > 0;

/** A heading the user wants; without a place it is a new one. */
export type WantedHeading = Pick<FormHeading, 'text'> & Partial<FormHeading>;

export interface HeadingChange {
  added: Stroke[];
  removedIds: ID[];
  /** The headings the page has then. */
  headings: FormHeading[];
  /** Headings without a free place: the user's writing is never covered. */
  skipped: number;
}

/**
 * Gives a page these headings. One that is there stays in its place; a new one goes where a
 * heading was taken away, or into the largest empty space. Lines fill the space of headings that
 * are gone. Never touches what the user wrote.
 */
export function changeHeadings(strokes: Stroke[], kind: HeadingKind, wanted: WantedHeading[]): HeadingChange {
  const k = layoutScale(strokes);
  const standard = readHeadings(kind.design);
  const lanes = lanesOf(kind.design);
  const ink = strokes.filter((s) => !isPrinted(s)).map((s) => place(s, k));
  const at = (a: { x: number; y: number }, b: WantedHeading) => b.x !== undefined && b.y !== undefined && near(a.x, b.x) && near(a.y, b.y);
  /** How far to the right the space of a heading reaches. */
  const end = (x: number, y: number) => lanes.find((l) => x >= l.x1 - 2 && x < l.x2 && l.ys.some((o) => near(o, y, 70)))?.x2 ?? Math.min(RIGHT, x + 200);
  const covered = (x: number, y: number) => ink.some((b) => b.x < end(x, y) && b.x + b.width > x && b.y < y + 8 && b.y + b.height > y - 24);

  const left = readHeadings(strokes);
  const added: Stroke[] = [];
  const removed = new Set(left.map((c) => c.id));
  const headings: FormHeading[] = [];
  const put = (text: string, x: number, y: number) => {
    headings.push({ text, x, y });
    added.push(label(x, y, text));
  };

  const clean = wanted.map((w) => ({ ...w, text: cutName(w.text.trim(), 36) })).filter((w) => w.text);
  // Headings that are there stay where they are, also with a new name.
  const fresh = clean.filter((w) => {
    let i = left.findIndex((c) => at(c, w));
    // The same one in another place: that page had no room here.
    if (i < 0) i = left.findIndex((c) => c.text === w.text && !clean.some((o) => at(c, o)));
    if (i < 0) return true;
    const [same] = left.splice(i, 1);
    if (same!.text === w.text) {
      removed.delete(same!.id);
      headings.push({ text: same!.text, x: same!.x, y: same!.y });
    } else put(w.text, same!.x, same!.y);
    return false;
  });

  const taken = (x: number, y: number) => headings.some((h) => near(h.y, y, 70) && h.x < end(x, y) && end(h.x, h.y) > x);
  const isFree = (x: number, y: number) => !taken(x, y) && !covered(x, y);
  const findPlace = (): { x: number; y: number } | null => {
    const free = standard.find((s) => lanes.some((l) => near(l.x1, s.x)) && isFree(s.x, s.y));
    if (free) return free;
    let best: { x: number; y: number; room: number } | null = null;
    for (const { x1, x2, ys } of lanes) {
      const edges = [ys[0]! - 34, ys[ys.length - 1]! + 10];
      for (const b of ink) if (b.x < x2 && b.x + b.width > x1) edges.push(b.y, b.y + b.height);
      for (const h of headings) if (h.x >= x1 - 2 && h.x < x2) edges.push(h.y);
      for (let i = 1; i + 2 < ys.length; i++) {
        const y = Math.round((ys[i]! + ys[i + 1]!) / 2);
        if (!isFree(x1, y)) continue;
        const room = Math.min(...edges.map((e) => Math.abs(e - y)));
        if (!best || room > best.room) best = { x: Math.round(x1), y, room };
      }
    }
    return best;
  };
  let skipped = 0;
  // Those with a place first, so that the others do not take it.
  for (const w of fresh.sort((a, b) => Number(a.x === undefined) - Number(b.x === undefined))) {
    const spot =
      w.x !== undefined && w.y !== undefined && isFree(w.x, w.y) ? { x: w.x, y: w.y }
      : standard.some((s) => at(s, w)) ? null
      : findPlace();
    if (spot) put(w.text, spot.x, spot.y);
    else skipped++;
  }

  // Lines where there is no heading, none where there is one.
  const printed = strokes.filter(isPrinted).flatMap((s) => {
    const l = asLine(s, k);
    return l ? [{ ...l, id: s.id }] : [];
  });
  for (const lane of lanes)
    for (const y of lane.ys) {
      const there = printed.filter((p) => near(p.x1, lane.x1) && near(p.x2, lane.x2) && near(p.y, y, 1));
      const show = !headings.some((h) => h.x >= lane.x1 - 2 && h.x < lane.x2 && Math.abs(h.y - y) < ROOM);
      if (show && !there.length) added.push(line(lane.x1, y, lane.x2, y));
      else if (!show) for (const p of there) removed.add(p.id);
    }
  headings.sort((a, b) => a.y - b.y || a.x - b.x);
  return { added: atScale(added, k), removedIds: [...removed], headings, skipped };
}

/** A freshly printed page with the headings chosen for the whole notebook. */
export function withHeadings(strokes: Stroke[], chosen: Record<string, FormHeading[]> | undefined): Stroke[] {
  if (!chosen) return strokes;
  const kind = headingKind(strokes);
  const list = kind && chosen[kind.key];
  if (!list) return strokes;
  const { added, removedIds } = changeHeadings(strokes, kind, list);
  return [...strokes.filter((s) => !removedIds.includes(s.id)), ...added];
}
