import { INK, line, MARGIN as M, MUTED, path, RIGHT as R, textBox, writingLines, circle } from './printed';
import { LINE_HEIGHT, paddingFor } from './text';
import { PAGE_HEIGHT, type ID, type PaperTemplate, type Stroke, type StrokeLink } from '../model/types';

/**
 * Page templates: printed layouts like the monthly planner's. Single pages go into any notebook;
 * linked notebooks (problem bank, formula book, course, exam) are put together in
 * formNotebooks.ts. Nothing here knows about the database.
 */

// ---- Drawing -------------------------------------------------------------------------------

interface TextOptions {
  size?: number;
  bold?: boolean;
  muted?: boolean;
  align?: 'left' | 'right' | 'center';
  width?: number;
  link?: StrokeLink;
}

/** Text placed by its baseline; `x` is its left edge, right edge or centre, by `align`. */
function text(x: number, baseline: number, content: string, o: TextOptions = {}): Stroke {
  const size = o.size ?? 15;
  const width = o.width ?? Math.min(320, R - x + 8);
  const left = o.align === 'right' ? x - width : o.align === 'center' ? x - width / 2 : x;
  const pad = paddingFor(size);
  return textBox(left, baseline - size - pad, width, size * LINE_HEIGHT + 2 * pad, content, {
    size,
    bold: o.bold,
    align: o.align,
    color: o.muted ? MUTED : INK,
    link: o.link,
  });
}
export const label = (x: number, baseline: number, content: string) => text(x, baseline, content, { bold: true });
const small = (x: number, baseline: number, content: string) => text(x, baseline, content, { size: 13, muted: true });
const box = (x: number, y: number, w: number, h: number, strong = false) =>
  path([x, y, 0.5, x + w, y, 0.5, x + w, y + h, 0.5, x, y + h, 0.5, x, y, 0.5], strong);
const ellipse = (x: number, y: number, rx: number, ry: number) =>
  path(Array.from({ length: 65 }, (_, i) => [x + rx * Math.cos((i * Math.PI) / 32), y + ry * Math.sin((i * Math.PI) / 32), 0.5]).flat(), true);
/** A label with a line to write on up to `end`. */
const field = (x: number, baseline: number, content: string, lineFrom: number, end: number) => [small(x, baseline, content), line(lineFrom, baseline + 4, end, baseline + 4)];

/** An area that opens a page: a finger tap anywhere in it, or the Pencil on its number (InkPage). */
const area = (x: number, y: number, w: number, h: number, pageId: ID) => textBox(x, y, w, h, '', { link: { kind: 'page', pageId } });
const toPage = (x: number, baseline: number, content: string, pageId: ID, align: 'left' | 'right', width = 170) =>
  text(x, baseline, content, { bold: true, muted: true, align, width, link: { kind: 'page', pageId } });

/** Names come from the user: they must stay on one line. */
export const cutName = (name: string, max: number) => (name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name);

function head(title: string, above = ''): Stroke[] {
  const long = title.length > 24;
  return [
    text(M, 90, cutName(title, 36), { size: long ? 23 : 32, bold: true, width: 520 }),
    ...(above ? [text(M, 54, cutName(above, 60), { size: 14, muted: true, width: 500 })] : []),
    line(M, 112, R, 112, true),
  ];
}
/** "+ Add page": another empty page with the same layout, behind this one. */
const addPageLink = () => text(R, 54, '+ Add page', { size: 14, bold: true, muted: true, align: 'right', width: 100, link: { kind: 'add', what: 'page' } });

/** Column names, the line under them, a line per row and the lines between the columns. */
function table(top: number, widths: number[], rows: number, rowHeight: number, names: string[]): Stroke[] {
  const out: Stroke[] = [];
  let x = M;
  names.forEach((name, i) => {
    out.push(text(x + 8, top - 9, name, { size: 13, bold: true, muted: true, width: widths[i]! - 8 }));
    if (i) out.push(line(x, top, x, top + rows * rowHeight));
    x += widths[i]!;
  });
  out.push(line(M, top, x, top, true), ...writingLines(M, x, top, top + rows * rowHeight, rowHeight));
  return out;
}
const tickBox = (x: number, y: number) => box(x, y, 18, 18, true);

// ---- Single pages --------------------------------------------------------------------------

/** Question, solution with a reason beside each step, answer (from y = 172 down). */
const solution = (answerTop: number): Stroke[] => [
  box(M, 172, 698, 130),
  label(M + 16, 200, 'Question'),
  label(M, 340, 'Solution'),
  label(558, 340, 'Reason'),
  line(542, 322, 542, answerTop - 20),
  ...writingLines(M, 526, 352, answerTop - 20, 34),
  ...writingLines(558, R, 352, answerTop - 20, 34),
  box(M, answerTop, 698, 62, true),
  label(M + 16, answerTop + 37, 'Answer'),
];

const workedPage = () => [...head('Worked problem'), ...field(M, 146, 'Reference', M + 74, 420), ...field(440, 146, 'Type', 478, R), ...solution(1000)];

const theoremPage = () => [
  ...head('Theorem and proof'),
  box(M, 140, 698, 140, true),
  label(M + 16, 168, 'Statement'),
  label(M, 322, 'Given'),
  label(412, 322, 'To prove'),
  line(397, 304, 397, 432),
  ...writingLines(M, 382, 330, 432, 34),
  ...writingLines(412, R, 330, 432, 34),
  label(M, 478, 'Proof'),
  ...writingLines(M, R, 488, 896, 34),
  box(R - 16, 872, 14, 14, true),
  label(M, 946, 'Where it is used'),
  ...writingLines(M, R, 956, 1070, 34),
];

const mistakesPage = () => [
  ...head('Mistakes to learn from'),
  ...[0, 1, 2].flatMap((i) => {
    const y = 140 + i * 314;
    return [
      box(M, y, 698, 296),
      small(M + 14, y + 28, 'Problem'),
      line(M, y + 44, R, y + 44),
      label(M + 14, y + 72, 'My mistake'),
      label(411, y + 72, 'Correct way'),
      line(397, y + 44, 397, y + 226),
      line(M, y + 226, R, y + 226),
      label(M + 14, y + 256, 'Remember'),
    ];
  }),
];

const lecturePage = () => [
  ...head('Lecture notes'),
  small(M, 140, 'Subject'),
  small(540, 140, 'Date'),
  line(M, 154, R, 154),
  label(M, 184, 'Key questions'),
  label(266, 184, 'Notes'),
  line(250, 154, 250, 900, true),
  ...writingLines(266, R, 190, 880, 34),
  line(M, 900, R, 900, true),
  label(M, 930, 'Summary'),
  ...writingLines(M, R, 936, 1076, 34),
];

const paperPage = () => [
  ...head('Research paper notes'),
  ...field(M, 146, 'Title', M + 40, R),
  ...field(M, 182, 'Authors', M + 60, 480),
  ...field(500, 182, 'Year', 536, R),
  ...field(M, 218, 'Link or DOI', M + 84, R),
  ...(
    [
      ['Question of the paper', 'What problem does it solve?', M, 248],
      ['Method', 'Who, what, how many?', M + 358, 248],
      ['Main results', 'What did they find?', M, 500],
      ['Limits', 'What is not proven?', M + 358, 500],
    ] as const
  ).flatMap(([name, question, x, y]) => [box(x, y, 340, 236), label(x + 14, y + 28, name), small(x + 14, y + 50, question)]),
  label(M, 776, 'In my own words'),
  ...writingLines(M, R, 782, 900, 34),
  label(M, 936, 'How I can use it'),
  ...writingLines(M, R, 942, 1070, 34),
];

function conceptPage(): Stroke[] {
  const [cx, cy] = [397, 540];
  const around = [[200, 240], [594, 240], [146, 540], [648, 540], [200, 840], [594, 840]] as const;
  // Distance from the middle of an ellipse to its edge, in direction `a`.
  const edge = (rx: number, ry: number, a: number) => 1 / Math.hypot(Math.cos(a) / rx, Math.sin(a) / ry);
  return [
    ...head('Concept map'),
    ellipse(cx, cy, 124, 64),
    ...around.flatMap(([x, y]) => {
      const a = Math.atan2(y - cy, x - cx);
      const from = edge(124, 64, a);
      const to = Math.hypot(x - cx, y - cy) - edge(98, 50, a);
      return [ellipse(x, y, 98, 50), line(cx + from * Math.cos(a), cy + from * Math.sin(a), cx + to * Math.cos(a), cy + to * Math.sin(a))];
    }),
    label(M, 970, 'Summary'),
    ...writingLines(M, R, 976, 1080, 34),
  ];
}

const dottedPage = () => [...field(M, 84, 'Title', M + 40, 540), ...field(560, 84, 'Date', 598, R)];

const weekPage = () => [
  ...head('Study week'),
  ...field(540, 84, 'Week of', 598, R),
  ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Goals this week'].flatMap((day, i) => {
    const x = M + (i % 2) * 358;
    const y = 140 + Math.floor(i / 2) * 234;
    return [
      box(x, y, 340, 216, i === 7),
      label(x + 14, y + 28, day),
      ...[0, 1, 2, 3, 4].flatMap((k) => [circle(x + 22, y + 56 + k * 32, 7), line(x + 40, y + 68 + k * 32, x + 326, y + 68 + k * 32)]),
    ];
  }),
];

// ---- Linked notebooks: the pages and the parts that are added later --------------------------

export const MAX_TYPES = 14;
export const MAX_PROBLEMS = 16;
export const MAX_TOPICS = 12;
export const MAX_CHAPTERS = 10;
export const MAX_EXAM_TOPICS = 20;
/** The sections of a chapter in a course notebook, one page each. */
export const SECTIONS = ['Concepts', 'Formulas', 'Examples', 'Exercises', 'Mistakes'] as const;

const indexHint = (what: string) => small(M, 1082, `Tap ${what} with a finger, or its number with the Pencil, to open it.`);
const addLink = (baseline: number, content: string, link: StrokeLink) => text(R, baseline, content, { bold: true, muted: true, align: 'right', width: 130, link });

/** Maths problem bank: the topic index. */
export const bankIndex = () => [
  ...head('Maths problem bank', 'Topic index'),
  addLink(84, '+ Add type', { kind: 'add', what: 'type' }),
  ...table(176, [56, 432, 110, 100], MAX_TYPES, 62, ['No.', 'Type of problem', 'Problems', 'Solved']),
  indexHint('a row'),
];
export function bankIndexRow(i: number, name: string, pageId: ID): Stroke[] {
  const y = 176 + i * 62;
  return [area(M, y + 3, 698, 56, pageId), text(M + 10, y + 38, String(i + 1), { size: 17, bold: true, width: 40 }), ...(name ? [text(M + 64, y + 38, cutName(name, 44), { size: 18, width: 420 })] : [])];
}

/** The heads of linked pages, which change with the name. */
export const typeHead = (t: number, name: string) => head(name || `Type ${t + 1}`, name ? `Type ${t + 1}` : 'Maths problem bank');
export const problemHead = (t: number, q: number, name: string) => head(`Problem ${t + 1}.${q + 1}`, name || `Type ${t + 1}`);
export const formulaHead = (i: number, name: string) => head(name || `Topic ${i + 1}`, 'Formulas');
export const courseHead = (c: number, section: string, name: string) => head(section, `Chapter ${c + 1}${name ? `: ${name}` : ''}`);

export const addProblemLink = (t: number, name: string) => addLink(324, '+ Add problem', { kind: 'add', what: 'problem', n: t + 1, ...(name ? { name } : {}) });
/** The page of one type: its method and the list of similar problems. `t` counts from 0. */
export const typePage = (t: number, name: string, indexId: ID) => [
  ...typeHead(t, name),
  toPage(R, 84, '‹ Topic index', indexId, 'right'),
  box(M, 136, 698, 150, true),
  label(M + 16, 164, 'Method'),
  label(M, 324, 'Problems of the same type'),
  addProblemLink(t, name),
  ...table(372, [56, 312, 170, 90, 70], MAX_PROBLEMS, 44, ['No.', 'Problem', 'Reference', 'Difficulty', 'Solved']),
];
const difficulty = (x: number, y: number) => [0, 1, 2].map((i) => circle(x + i * 20, y, 7));
export function problemRow(t: number, q: number, pageId: ID): Stroke[] {
  const y = 372 + q * 44;
  return [area(M, y + 2, 698, 40, pageId), text(M + 8, y + 28, `${t + 1}.${q + 1}`, { bold: true, width: 46 }), ...difficulty(M + 560, y + 22), tickBox(M + 654, y + 13)];
}

export const problemPage = (t: number, q: number, name: string, typeId: ID, previous?: ID) => [
  ...problemHead(t, q, name),
  addPageLink(),
  toPage(R, 84, '‹ Same type', typeId, 'right'),
  ...field(M, 146, 'Reference', M + 74, 340),
  ...field(360, 146, 'Date', 398, 520),
  small(540, 146, 'Difficulty'),
  ...difficulty(622, 141),
  ...solution(966),
  ...(previous ? previousProblem(previous) : []),
];
export const previousProblem = (pageId: ID) => [toPage(M, 1073, '‹ Previous problem', pageId, 'left')];
export const nextProblem = (pageId: ID) => [toPage(R, 1073, 'Next problem ›', pageId, 'right')];

/** Formula book. */
export const formulaIndex = () => [...head('Formula book', 'Index'), addLink(84, '+ Add topic', { kind: 'add', what: 'topic' }), indexHint('a topic')];
export function formulaTopic(i: number, name: string, pageId: ID): Stroke[] {
  const x = M + (i % 2) * 358;
  const y = 144 + Math.floor(i / 2) * 152;
  return [area(x, y, 340, 132, pageId), box(x, y, 340, 132), text(x + 16, y + 34, String(i + 1), { size: 17, bold: true, width: 40 }), ...(name ? [text(x + 16, y + 78, cutName(name, 28), { size: 20, width: 312 })] : [])];
}
export const formulaSheet = (i: number, name: string, indexId: ID) => [
  ...formulaHead(i, name),
  addPageLink(),
  toPage(R, 84, '‹ Index', indexId, 'right', 90),
  ...Array.from({ length: 8 }, (_, k) => {
    const x = M + (k % 2) * 358;
    const y = 140 + Math.floor(k / 2) * 236;
    return [box(x, y, 340, 216), small(x + 14, y + 26, 'Name'), line(x, y + 40, x + 340, y + 40), line(x + 14, y + 140, x + 326, y + 140), small(x + 14, y + 162, 'Use it when')];
  }).flat(),
];

/** Course notebook. */
export const courseIndex = () => [...head('Course notebook', 'Contents'), addLink(84, '+ Add chapter', { kind: 'add', what: 'chapter' })];
export function courseChapter(i: number, name: string, sectionIds: ID[]): Stroke[] {
  const y = 136 + i * 94;
  return [
    text(M, y + 36, String(i + 1), { size: 18, bold: true, width: 40 }),
    ...(name ? [text(M + 42, y + 36, cutName(name, 56), { size: 18, width: 640 })] : []),
    ...SECTIONS.map((section, k) => text(M + 42 + k * 108, y + 72, section, { size: 14, bold: true, muted: true, width: 92, link: { kind: 'page', pageId: sectionIds[k]! } })),
    line(M, y + 88, R, y + 88),
  ];
}
export function coursePage(c: number, k: number, name: string, indexId: ID, sectionIds: ID[]): Stroke[] {
  const body: Stroke[][] = [
    [label(M, 190, 'Main ideas'), ...writingLines(M, R, 200, 576, 34), label(M, 622, 'Definitions'), ...writingLines(M, R, 632, 838, 34), label(M, 884, 'Questions to ask'), ...writingLines(M, R, 894, 1070, 34)],
    Array.from({ length: 5 }, (_, n) => [box(M, 172 + n * 182, 698, 164), small(M + 14, 198 + n * 182, 'Formula'), line(M + 420, 172 + n * 182, M + 420, 336 + n * 182), small(M + 434, 198 + n * 182, 'Meaning of the symbols')]).flat(),
    [0, 1].flatMap((n) => [label(M, 190 + n * 460, `Example ${n + 1}`), box(M, 204 + n * 460, 698, 90), ...writingLines(M, R, 294 + n * 460, 602 + n * 460, 34)]),
    table(206, [60, 360, 130, 148], 20, 43, ['No.', 'Exercise', 'Page', 'Result']),
    Array.from({ length: 4 }, (_, n) => [box(M, 172 + n * 228, 698, 208), label(M + 14, 200 + n * 228, 'My mistake'), line(397, 172 + n * 228, 397, 380 + n * 228), label(411, 200 + n * 228, 'Correct way')]).flat(),
  ];
  return [
    ...courseHead(c, SECTIONS[k]!, name),
    addPageLink(),
    toPage(R, 84, '‹ Contents', indexId, 'right', 110),
    ...SECTIONS.map((section, j) => text(M + j * 108, 144, section, { size: 14, bold: j === k, muted: j !== k, width: 96, link: { kind: 'page', pageId: sectionIds[j]! } })),
    ...body[k]!,
  ];
}

export const examTopic = (i: number, name: string) => (name ? [text(M + 8, 206 + i * 43 + 28, cutName(name, 38), { size: 17, width: 336 })] : []);
/** Exam preparation: the syllabus and the past papers. */
export function examSyllabus(topics: string[], papersId: ID): Stroke[] {
  const widths = [348, 70, 80, 66, 66, 68];
  const middles = widths.slice(1).map((w, i) => M + widths.slice(0, i + 1).reduce((a, b) => a + b, 0) + w / 2);
  return [
    ...head('Syllabus', 'Exam preparation'),
    toPage(R, 84, 'Past papers ›', papersId, 'right', 120),
    ...field(M, 146, 'Exam date', M + 74, M + 260),
    ...field(M + 300, 146, 'Target', M + 350, M + 500),
    ...table(206, widths, MAX_EXAM_TOPICS, 43, ['Topic', 'Learned', 'Practised', 'Rev. 1', 'Rev. 2', 'Rev. 3']),
    ...Array.from({ length: MAX_EXAM_TOPICS }, (_, i) => [
      ...examTopic(i, topics[i] ?? ''),
      ...middles.map((x) => tickBox(x - 9, 206 + i * 43 + 12)),
    ]).flat(),
  ];
}
export const examPapers = (syllabusId: ID) => [
  ...head('Past papers', 'Exam preparation'),
  addPageLink(),
  toPage(R, 84, '‹ Syllabus', syllabusId, 'right', 110),
  ...table(176, [170, 110, 90, 328], 15, 60, ['Paper', 'Date', 'Score', 'What to revise']),
];

// ---- The list ------------------------------------------------------------------------------

export type FormId = 'bank' | 'formulas' | 'course' | 'exam' | 'worked' | 'theorem' | 'mistakes' | 'lecture' | 'paper' | 'concept' | 'dotted' | 'week';
export type LinkedFormId = 'bank' | 'formulas' | 'course' | 'exam';

export interface Form {
  id: FormId;
  name: string;
  about: string;
  /** A notebook of linked pages; the others are single pages. */
  linked: boolean;
  paper: PaperTemplate;
  /** The page (linked: the first page with example names, for the picture in the window). */
  draw: () => Stroke[];
}

const single = (id: FormId, name: string, about: string, draw: () => Stroke[], paper: PaperTemplate = 'blank'): Form => ({ id, name, about, linked: false, paper, draw });
const linked = (id: LinkedFormId, name: string, about: string, draw: () => Stroke[]): Form => ({ id, name, about, linked: true, paper: 'blank', draw });
const CHAPTERS = ['Functions', 'Limits', 'Derivatives', 'Integrals', 'Sequences and series', 'Vectors'];

export const FORM_GROUPS: { name: string; forms: Form[] }[] = [
  {
    name: 'Linked notebooks',
    forms: [
      linked('bank', 'Maths problem bank', 'Lists of similar problems, one page for each problem', () => [
        ...bankIndex(),
        ...['Substitution', 'Integration by parts', 'Partial fractions', 'Trigonometric integrals', 'Separable equations', 'Limits'].flatMap((n, i) => bankIndexRow(i, n, '')),
      ]),
      linked('formulas', 'Formula book', 'An index and formula sheets', () => [
        ...formulaIndex(),
        ...['Derivatives', 'Integrals', 'Trigonometry', 'Algebra', 'Geometry', 'Probability'].flatMap((n, i) => formulaTopic(i, n, '')),
      ]),
      linked('course', 'Course notebook', 'Concepts, formulas, examples, exercises and mistakes by chapter', () => [...courseIndex(), ...CHAPTERS.flatMap((n, i) => courseChapter(i, n, SECTIONS.map(() => '')))]),
      linked('exam', 'Exam preparation', 'Syllabus and past papers', () => examSyllabus(CHAPTERS, '')),
    ],
  },
  {
    name: 'Maths pages',
    forms: [
      single('worked', 'Worked problem', 'Solution with reasons', workedPage),
      single('theorem', 'Theorem and proof', 'Statement, given, proof', theoremPage),
      single('mistakes', 'Mistakes to learn from', 'Wrong and correct way', mistakesPage),
    ],
  },
  {
    name: 'Study and research pages',
    forms: [
      single('lecture', 'Lecture notes', 'Key questions, notes, summary', lecturePage),
      single('paper', 'Research paper notes', 'Question, method, results, limits', paperPage),
      single('concept', 'Concept map', 'Ideas and how they connect', conceptPage),
      single('dotted', 'Dotted notes', 'Title and date on dotted paper', dottedPage, 'dotted'),
      single('week', 'Study week', 'Seven days and goals', weekPage),
    ],
  },
];
export const FORMS = FORM_GROUPS.flatMap((g) => g.forms);
export const formById = (id: FormId) => FORMS.find((f) => f.id === id)!;

/** Lines that fit on a page, for tests: everything printed must stay inside the page. */
export const PAGE_BOTTOM = PAGE_HEIGHT - 20;
