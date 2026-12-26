import { circle, INK, line, MUTED, path, textBox } from './printed';
import { asPaper } from './paper';
import { LINE_HEIGHT, paddingFor } from './text';
import { BOARD_COLORS, isDarkPaper } from './templates';
import { newId, type ID, type Stroke } from '../model/types';

/**
 * "Video class": wide pages (16:9) for teaching in a screen recording. This file says what is on
 * each page; db/videoClass.ts makes notebooks of it and ui/VideoClassDialog.tsx is its window.
 * What a printed text is (title, topic, channel…) is kept as its `group`, so that it can be
 * changed later. The sample writing is only shown in the window, never put on a page.
 */

export const CLASS_WIDTH = 1280;
export const CLASS_HEIGHT = 720;

export type ClassPageType = 'title' | 'goals' | 'concept' | 'example' | 'turn' | 'summary' | 'homework' | 'empty';
export type FirstPage = 'simple' | 'centre' | 'block' | 'photo';
/** A hex colour, or the user's picture. */
export type ClassBack = string;

export interface ClassPageDef {
  id: ID;
  type: ClassPageType;
  /** Missing: the standard title. */
  title?: string;
  /** Missing: the background of the design. */
  back?: ClassBack;
}
export interface ClassPicture {
  fileId: ID;
  width: number;
  height: number;
}
/** What stays the same from class to class. */
export interface ClassDesign {
  channel: string;
  course: string;
  /** One more line on the first page. */
  extra: string;
  accent: string;
  back: ClassBack;
  picture?: ClassPicture & { dark: boolean };
  first: FirstPage;
  logo?: ClassPicture;
  photo?: ClassPicture;
  /** Keep the bottom right corner free for the camera. */
  camera: boolean;
  pages: ClassPageDef[];
}
export interface ClassLesson {
  number: string;
  topic: string;
}

export const CLASS_BACKS = [...BOARD_COLORS, { name: 'White', value: '#ffffff' }, { name: 'Cream', value: '#f5eedb' }];
export const CLASS_ACCENTS = [
  { name: 'Coral', value: '#ef7d63' },
  { name: 'Amber', value: '#e0a030' },
  { name: 'Green', value: '#45a877' },
  { name: 'Blue', value: '#5b93e6' },
];
export const FIRST_PAGES: { id: FirstPage; name: string }[] = [
  { id: 'simple', name: 'Simple' },
  { id: 'centre', name: 'Centred' },
  { id: 'block', name: 'Full colour' },
  { id: 'photo', name: 'With photo' },
];
export const CLASS_PAGES: { type: ClassPageType; name: string; about: string }[] = [
  { type: 'title', name: 'First page', about: 'Channel, class and topic' },
  { type: 'goals', name: 'Today', about: 'Goals to tick off' },
  { type: 'concept', name: 'Concept', about: 'Diagram and explanation' },
  { type: 'example', name: 'Example', about: 'Question and solution' },
  { type: 'turn', name: 'Your turn', about: 'A question for viewers' },
  { type: 'summary', name: 'Summary', about: 'What to remember' },
  { type: 'homework', name: 'Homework', about: 'Questions to do at home' },
  { type: 'empty', name: 'Empty page', about: 'Free space' },
];
export const MAX_TITLE = 32;

export const newClassPage = (type: ClassPageType): ClassPageDef => ({ id: newId(), type });
export const standardDesign = (): ClassDesign => ({
  channel: 'My channel',
  course: '',
  extra: '',
  accent: CLASS_ACCENTS[0]!.value,
  back: CLASS_BACKS[0]!.value,
  first: 'simple',
  camera: true,
  pages: (['title', 'goals', 'concept', 'example', 'example', 'example', 'turn', 'summary'] as const).map(newClassPage),
});
/** The files a design needs. */
export const designFiles = (d: ClassDesign): ID[] => [d.picture, d.logo, d.photo].flatMap((p) => (p ? [p.fileId] : []));

/** Its place among the pages of its kind, from 0. */
const placeOf = (p: ClassPageDef, pages: ClassPageDef[]) => {
  const same = pages.filter((q) => q.type === p.type);
  const i = same.findIndex((q) => q.id === p.id);
  return i < 0 ? same.length : i;
};
export function classPageName(p: ClassPageDef, pages: ClassPageDef[]): string {
  if (p.type === 'title') return 'First page';
  if (p.title) return p.title;
  const name = CLASS_PAGES.find((c) => c.type === p.type)!.name;
  return p.type === 'example' ? `${name} ${placeOf(p, pages) + 1}` : name;
}

// ---- Text ----------------------------------------------------------------------------------

/** Widths on the safe side: tests and the background have no fonts to measure with. */
function textWidth(text: string, size: number, bold = false): number {
  let em = 0;
  for (const c of text) em += /[ijl.,:;'|!()[\]·]/.test(c) ? 0.33 : /[ftrI\s-]/.test(c) ? 0.42 : /[mwMW@%—]/.test(c) ? 0.96 : /[a-z0-9]/.test(c) ? 0.6 : /[A-Z]/.test(c) ? 0.72 : 0.85;
  return em * size * (bold ? 1.06 : 1);
}
const fit = (text: string, size: number, width: number, bold = false) => Math.min(size, Math.floor((size * width) / Math.max(1, textWidth(text, size, bold))));

interface Put {
  size: number;
  bold?: boolean;
  muted?: boolean;
  color?: string;
  align?: 'left' | 'right' | 'center';
  /** Smaller letters when it is wider than this. */
  max?: number;
}
/** Printed text by its (first) baseline; `x` is its left edge, right edge or centre. */
function put(role: string, x: number, baseline: number, content: string, o: Put): Stroke[] {
  if (!content.trim()) return [];
  const rows = content.split('\n');
  const size = o.max ? Math.min(...rows.map((r) => fit(r, o.size, o.max!, o.bold))) : o.size;
  const pad = paddingFor(size);
  const width = Math.max(...rows.map((r) => textWidth(r, size, o.bold))) + pad;
  const left = o.align === 'right' ? x - width : o.align === 'center' ? x - width / 2 + pad / 2 : x;
  const box = textBox(left, baseline - size - pad, width, rows.length * size * LINE_HEIGHT + 2 * pad, content, { size, bold: o.bold, align: o.align, color: o.color ?? (o.muted ? MUTED : INK) });
  return [{ ...box, group: `class:${role}` }];
}

/** The topic on up to three lines, as large as there is room for. */
function topicLines(topic: string, largest: number, width: number, height: number): { size: number; text: string; rows: number } {
  for (let size = largest; ; size -= 4) {
    const rows = [''];
    for (const word of topic.trim().split(/\s+/)) {
      const last = rows[rows.length - 1]!;
      const next = last ? `${last} ${word}` : word;
      if (!last || textWidth(next, size, true) <= width) rows[rows.length - 1] = next;
      else rows.push(word);
    }
    const fits = rows.length <= 3 && rows.length * size * LINE_HEIGHT <= height && rows.every((r) => textWidth(r, size, true) <= width);
    if (fits || size <= 24) return { size, text: rows.join('\n'), rows: rows.length };
  }
}

// ---- Pages ---------------------------------------------------------------------------------

const L = 64;
const R = CLASS_WIDTH - 64;
/** Where the right column of an example starts. */
const SIDE = 900;
const CAMERA = { x: 936, y: 492, w: 280, h: 180 };

const picture = (role: string, p: ClassPicture, x: number, y: number, width: number, height: number): Stroke => ({
  ...textBox(0, 0, 1, 1, ''),
  tool: 'image',
  text: undefined,
  image: { fileId: p.fileId },
  points: [x, y, 0, x + width, y, 0, x + width, y + height, 0, x, y + height, 0],
  group: `class:${role}`,
});
/** A picture inside this space, at its own proportions. */
function inside(role: string, p: ClassPicture, x: number, y: number, width: number, height: number, centre: boolean): Stroke {
  const k = Math.min(width / p.width, height / p.height);
  return picture(role, p, centre ? x + (width - p.width * k) / 2 : x, y + (height - p.height * k) / 2, p.width * k, p.height * k);
}
const box = (x: number, y: number, w: number, h: number) => path([x, y, 0.5, x + w, y, 0.5, x + w, y + h, 0.5, x, y + h, 0.5, x, y, 0.5], true);

export interface ClassTexts extends ClassLesson {
  channel: string;
  course: string;
  extra: string;
}
/** The words of the first page. */
export function firstPageTexts(kind: FirstPage, t: ClassTexts, accent: string, logo = false): Stroke[] {
  const topic = t.topic.trim() || 'Your topic';
  const number = `Class ${t.number || '1'}`;
  if (kind === 'centre') {
    const { size, text, rows } = topicLines(topic, 96, 1080, 330);
    const top = 390 - (rows * size * LINE_HEIGHT) / 2;
    const below = top + rows * size * LINE_HEIGHT + 34;
    return [
      ...(logo ? [] : put('channel', CLASS_WIDTH / 2, 100, t.channel, { size: 34, muted: true, align: 'center', max: 1000 })),
      ...put('number', CLASS_WIDTH / 2, top - 6, number, { size: 44, bold: true, color: accent, align: 'center' }),
      ...put('topic', CLASS_WIDTH / 2, top + size, text, { size, bold: true, align: 'center' }),
      ...put('course', CLASS_WIDTH / 2, below, t.course, { size: 32, muted: true, align: 'center', max: 1000 }),
      ...put('extra', CLASS_WIDTH / 2, below + (t.course ? 48 : 0), t.extra, { size: 32, muted: true, align: 'center', max: 1000 }),
    ];
  }
  const x = kind === 'photo' ? 560 : L;
  const { size, text, rows } = topicLines(topic, kind === 'photo' ? 80 : 96, R - x, 270);
  const first = 430 - (rows - 1) * size * LINE_HEIGHT;
  const half = (R - x) / 2 - 24;
  return [
    ...(logo ? [] : put('course', x, 90, t.course, { size: 34, muted: true, max: half })),
    ...put('channel', R, 90, t.channel, { size: 34, muted: true, align: 'right', max: half }),
    ...put('number', x, first - size - 14, number, { size: 44, bold: true, color: kind === 'block' ? INK : accent }),
    ...put('topic', x, first, text, { size, bold: true }),
    ...put('extra', x, 512, t.extra, { size: 32, muted: true, max: CAMERA.x - 24 - x }),
  ];
}
/** The small line at the top of the other pages. */
export const headLine = (t: ClassLesson) => `Class ${t.number || '1'}  ·  ${t.topic.trim() || 'Your topic'}`;
export function headTexts(t: Pick<ClassTexts, 'number' | 'topic' | 'channel'>): Stroke[] {
  return [...put('head', L, 60, headLine(t), { size: 24, muted: true, max: 760 }), ...put('channel', R, 60, t.channel, { size: 24, muted: true, align: 'right', max: 340 })];
}
export const titleText = (title: string): Stroke[] => put('title', L, 128, title, { size: 46, bold: true, max: 1100 });

/** What is printed on a page. */
export function classPrint(p: ClassPageDef, design: ClassDesign, lesson: ClassLesson, title = classPageName(p, design.pages)): Stroke[] {
  const texts: ClassTexts = { ...lesson, channel: design.channel, course: design.course, extra: design.extra };
  if (p.type === 'title') {
    const { first, logo, photo } = design;
    return [
      ...(first === 'photo' && photo ? [picture('photo', photo, 0, 0, 500, CLASS_HEIGHT)] : []),
      ...(logo ? [first === 'centre' ? inside('logo', logo, 440, 40, 400, 110, true) : inside('logo', logo, first === 'photo' ? 560 : L, 36, 300, 100, false)] : []),
      ...firstPageTexts(first, texts, design.accent, !!logo),
    ];
  }
  let words = 0;
  const label = (x: number, y: number, s: string, size = 28) => put(`text${++words}`, x, y, s, { size, muted: true });
  const rule = line(L, 164, R, 164, true);
  const head = [...headTexts(texts), ...titleText(title)];
  switch (p.type) {
    case 'goals':
      return [...head, ...[210, 310, 410].map((y) => box(L, y, 40, 40))];
    case 'concept':
      return [...head, rule];
    case 'example':
      return [...head, rule, line(SIDE, 196, SIDE, design.camera ? 460 : 672, true), ...label(SIDE + 36, 222, 'Keep in mind', 24)];
    case 'turn':
      return [...head, ...label(L, 176, 'Pause the video and try it first.'), ...label(L, 420, 'Answer'), box(L, 446, 720, 100)];
    case 'summary':
      return [...head, rule, ...label(L, 222, 'Remember'), ...label(L, 560, 'Next class')];
    case 'homework':
      return [...head, rule, ...[1, 2, 3].flatMap((n) => put(`n${n}`, L, 150 + n * 110, `${n}.`, { size: 40, bold: true, color: design.accent }))];
    default:
      return head;
  }
}

/** The colour of the page, and the picture under everything. */
export function classPaper(p: ClassPageDef, design: ClassDesign): { paper: string; strokes: Stroke[] } {
  if (p.type === 'title' && design.first === 'block') return { paper: design.accent, strokes: [] };
  const back = p.back ?? design.back;
  if (back !== 'picture') return { paper: back, strokes: [] };
  if (!design.picture) return { paper: CLASS_BACKS[0]!.value, strokes: [] };
  // Part of the page for good, so new pages after it have it too; below everything printed.
  const strokes = asPaper([{ ...picture('back', design.picture, 0, 0, CLASS_WIDTH, CLASS_HEIGHT), group: undefined }]).map((s) => ({ ...s, createdAt: 0.5 }));
  return { paper: design.picture.dark ? CLASS_BACKS[0]!.value : '#ffffff', strokes };
}

// ---- Samples (only in the window) ------------------------------------------------------------

/** 0 = empty, 1 = what is prepared before the class, 2 = after teaching. */
export type ClassStep = 0 | 1 | 2;
const LIVE = '#1f5fbf';

const written = (x: number, baseline: number, content: string, size: number, color: string): Stroke => {
  const pad = paddingFor(size);
  const s = textBox(x, baseline - size - pad, 1100, size * LINE_HEIGHT + 2 * pad, content, { size, color });
  return { ...s, text: { ...s.text!, font: 'hand' } };
};
const sketch = (points: number[], color: string, size: number, extra: Partial<Stroke> = {}): Stroke => ({ ...path(points.flatMap((v, i) => (i % 2 ? [v, 0.5] : [v]))), color, size, penStyle: { opacity: 1 }, ...extra });
/** Points of a cubic curve. */
const curve = (a: number[], n = 24) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const w = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    return [0, 1].map((k) => w.reduce((sum, v, j) => sum + v * a[j * 2 + k]!, 0));
  }).flat();

const EXAMPLES: { question: string; work: string[]; side: string[] }[] = [
  { question: '∫ x eˣ dx', work: ['= x eˣ − ∫ eˣ dx', '= x eˣ − eˣ + C'], side: ['u = x,  du = dx', 'dv = eˣ dx', 'v = eˣ'] },
  { question: '∫ x cos x dx', work: ['= x sin x − ∫ sin x dx', '= x sin x + cos x + C'], side: ['u = x,  du = dx', 'dv = cos x dx', 'v = sin x'] },
  { question: '∫ ln x dx', work: ['= x ln x − ∫ x · (1/x) dx', '= x ln x − ∫ 1 dx', '= x ln x − x + C'], side: ['u = ln x', 'du = (1/x) dx', 'dv = dx,  v = x'] },
  { question: '∫ x² eˣ dx', work: ['= x² eˣ − 2 ∫ x eˣ dx', '= eˣ (x² − 2x + 2) + C'], side: ['u = x²', 'du = 2x dx', 'dv = eˣ dx'] },
];
/** Whether there is sample writing for this page: only for the first of a kind. */
export function hasSample(p: ClassPageDef, pages: ClassPageDef[]): boolean {
  const n = placeOf(p, pages);
  return p.type === 'example' ? n < EXAMPLES.length : p.type !== 'title' && p.type !== 'empty' && (n === 0 || !pages.some((q) => q.id === p.id));
}

export function classSample(p: ClassPageDef, design: ClassDesign, step: ClassStep, tape = true): Stroke[] {
  const { pages } = design;
  if (!step || !hasSample(p, pages)) return [];
  const out: Stroke[] = [];
  const before = (x: number, y: number, s: string, size = 40) => void out.push(written(x, y, s, size, INK));
  const now = (x: number, y: number, s: string, size = 40) => void (step === 2 && out.push(written(x, y, s, size, LIVE)));
  const drawn = (points: number[], extra?: Partial<Stroke>) => void (step === 2 && out.push(sketch(points, LIVE, 4, extra)));
  switch (p.type) {
    case 'goals': {
      const n = pages.filter((q) => q.type === 'example').length;
      ['Where the formula comes from', 'How to choose u and dv', ...(n ? [`${n} solved example${n > 1 ? 's' : ''}`] : [])].forEach((goal, i) => {
        before(L + 70, 246 + i * 100, goal);
        drawn([L + 7, 230 + i * 100, L + 18, 243 + i * 100, L + 44, 203 + i * 100]);
      });
      break;
    }
    case 'concept': {
      const arc = curve([120, 600, 270, 560, 400, 430, 460, 260]);
      if (step === 2) {
        const area = (points: number[], color: string) => out.push(sketch(points, color, 0.5, { fill: color, fillOpacity: 0.2, penStyle: { opacity: 0.01 } }));
        area([...arc, 120, 260, 120, 600], design.accent);
        area([...arc, 460, 600, 120, 600], LIVE);
      }
      out.push(sketch([120, 210, 120, 600], INK, 4), sketch([120, 600, 520, 600], INK, 4), sketch(arc, INK, 4), line(120, 260, 460, 260, true), line(460, 260, 460, 600, true));
      before(76, 274, 'u', 36);
      before(450, 646, 'v', 36);
      now(166, 370, '∫ v du', 34);
      now(318, 556, '∫ u dv', 34);
      now(590, 260, 'Whole rectangle = u v');
      now(590, 350, '∫ u dv + ∫ v du = u v');
      now(590, 440, '∫ u dv = u v − ∫ v du');
      drawn(curve([590, 464, 690, 456, 790, 456, 890, 464]));
      break;
    }
    case 'example': {
      const { question, work, side } = EXAMPLES[Math.min(placeOf(p, pages), EXAMPLES.length - 1)]!;
      before(Math.max(340, L + textWidth(classPageName(p, pages), 46, true) + 40), 128, question, 44);
      work.forEach((s, i) => now(L + 8, 260 + i * 96, s, 42));
      side.forEach((s, i) => now(SIDE + 36, 282 + i * 56, s, 32));
      const y = 284 + (work.length - 1) * 96;
      drawn(curve([L + 8, y, L + 130, y - 8, L + 260, y - 8, L + 388, y]));
      break;
    }
    case 'turn':
      before(L + 8, 300, '∫ x sin x dx', 60);
      before(L + 24, 512, '= −x cos x + sin x + C', 44);
      if (tape) out.push({ ...sketch([L + 4, 496, L + 716, 496], design.accent, 100), tool: 'tape', brush: undefined, penStyle: undefined });
      break;
    case 'summary':
      now(L + 8, 300, '∫ u dv = u v − ∫ v du', 46);
      now(L + 8, 386, 'u = the part that gets simpler', 36);
      now(L + 8, 454, 'Do not forget + C', 36);
      before(L + 8, 626, 'Partial fractions');
      break;
    case 'homework':
      ['∫ x e²ˣ dx', '∫ x sin 3x dx', '∫ x ln x dx'].forEach((q, i) => before(L + 60, 260 + i * 110, q, 42));
      break;
  }
  return out;
}
/** Where the user's face will be, and where a photo is still missing. */
export function classGuides(p: ClassPageDef, design: ClassDesign): Stroke[] {
  const out: Stroke[] = [];
  const note = (x: number, y: number, s: string) => ({ ...textBox(x - 150, y, 300, 40, s, { size: 24, align: 'center' as const, color: MUTED }) });
  if (p.type === 'title' && design.first === 'photo' && !design.photo) out.push({ ...box(2, 2, 498, 716), group: 'class:photo', fill: MUTED, fillOpacity: 0.3 }, note(250, 345, 'Tap to add a photo'));
  if (design.camera && !(p.type === 'title' && design.first === 'centre')) {
    const { x, y, w, h } = CAMERA;
    out.push({ ...box(x, y, w, h), dash: 'dashed' }, circle(x + w / 2, y + 62, 22), note(x + w / 2, y + 100, 'Your face'));
  }
  return out;
}

// ---- Reading pages that are there --------------------------------------------------------------

export const roleOf = (s: Stroke): string | null => (s.group?.startsWith('class:') ? s.group.slice(6) : null);
export const isClassPage = (strokes: Stroke[]): boolean => strokes.some((s) => s.locked && (roleOf(s) === 'head' || roleOf(s) === 'number'));
const wordsOf = (strokes: Stroke[], role: string) => strokes.find((s) => roleOf(s) === role)?.text?.content;

/** What the pages say about the class. */
export function readClass(pages: Stroke[][]): ClassTexts {
  const find = (role: string) => pages.map((p) => wordsOf(p, role)).find((v) => v !== undefined);
  const [number, ...topic] = (find('head') ?? '').split('  ·  ');
  const title = find('topic')?.replace(/\n/g, ' ');
  return {
    number: ((title !== undefined && find('number')) || number || '').replace(/^Class /, ''),
    topic: title ?? topic.join('  ·  '),
    channel: find('channel') ?? '',
    course: find('course') ?? '',
    extra: find('extra') ?? '',
  };
}
/** The design of a first page that is there. */
export function firstPageOf(strokes: Stroke[], scale: number): { kind: FirstPage; accent: string; logo: boolean } | null {
  const number = strokes.find((s) => roleOf(s) === 'number');
  if (!number) return null;
  return {
    kind: number.text?.align === 'center' ? 'centre' : number.points[0]! / scale > 400 ? 'photo' : 'simple',
    accent: number.color,
    logo: strokes.some((s) => roleOf(s) === 'logo'),
  };
}
export const isDarkBack = (back: ClassBack, design: ClassDesign) => (back === 'picture' ? !!design.picture?.dark : isDarkPaper(back));
