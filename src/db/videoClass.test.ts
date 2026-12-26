import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { strokeBounds } from '../ink/geometry';
import { asPaper, backPictures } from '../ink/paper';
import { isPlannerLayout } from '../ink/selection';
import { isDarkPaper, pageIsNight, paperFill } from '../ink/templates';
import { CLASS_HEIGHT, CLASS_PAGES, CLASS_WIDTH, classGuides, classPageName, classPrint, classSample, FIRST_PAGES, newClassPage, roleOf, standardDesign, type ClassDesign } from '../ink/videoClass';
import type { Notebook, Page, Stroke } from '../model/types';
import { collectionFiles, mergeCollections, readCollections } from './collections';
import { NoteboardDB } from './db';
import { applyStrokeChange, loadPage, loadPages, setPagePaper } from './pages';
import { addClassPage, changeClassWords, createClass, nextClass, readClassDesign, readWords, saveClassDesign } from './videoClass';

const open = () => new NoteboardDB(`v-${crypto.randomUUID()}`);
const lesson = { number: '5', topic: 'Integration by parts' };
const pagesOf = async (db: NoteboardDB, id: string) => (await loadPages(db, ((await db.items.get(id)) as Notebook).pageIds)) as Page[];
const words = (list: Stroke[]) => list.flatMap((s) => (s.text ? [s.text.content] : []));
const pic = { fileId: 'pic', width: 1280, height: 720, dark: true };
const ink = (id: string): Stroke => ({ id, tool: 'pen', color: '#000000', size: 3, points: [100, 300, 0.5, 200, 310, 0.5], hasPressure: true, createdAt: Date.now() });

describe('pages of a video class', () => {
  it('keep everything on the page, with long and other names too', () => {
    const topics = ['Limits', 'An extraordinarily long topic about differential equations', 'Pneumonoultramicroscopicsilicovolcanoconiosis', 'আংশিক সমাকলন পদ্ধতির ব্যবহার'];
    for (const topic of topics)
      for (const first of FIRST_PAGES)
        for (const { type } of CLASS_PAGES) {
          const design: ClassDesign = { ...standardDesign(), first: first.id, channel: 'W'.repeat(40), course: 'M'.repeat(40), extra: 'W'.repeat(50) };
          const page = newClassPage(type);
          for (const s of [...classPrint(page, design, { number: '1234', topic }, 'W'.repeat(32)), ...classGuides(page, design), ...classSample(page, design, 2)]) {
            const b = strokeBounds(s);
            const what = `${type} ${first.id} ${s.text?.content}`;
            expect(b.x, what).toBeGreaterThanOrEqual(-3);
            expect(b.y, what).toBeGreaterThanOrEqual(-3);
            expect(b.y + b.height, what).toBeLessThanOrEqual(CLASS_HEIGHT + 3);
            // Sample writing has a wide box around it; what is printed must fit with its box.
            if (roleOf(s)) expect(b.x + b.width, what).toBeLessThanOrEqual(CLASS_WIDTH + 3);
          }
        }
  });

  it('number the examples, and keep a name of their own', () => {
    const { pages } = standardDesign();
    pages[4] = { ...pages[4]!, title: 'Harder one' };
    expect(pages.map((p) => classPageName(p, pages))).toEqual(['First page', 'Today', 'Concept', 'Example 1', 'Harder one', 'Example 3', 'Your turn', 'Summary']);
  });
});

describe('dark paper', () => {
  it('makes one page a night page, whatever the notebook looks like', () => {
    expect(['#1c1d21', '#1f3d33'].every(isDarkPaper)).toBe(true);
    expect(['#ffffff', '#f5eedb', '#ef7d63', undefined, 'red'].some(isDarkPaper)).toBe(false);
    expect(pageIsNight({ paper: '#1f3d33' }, false)).toBe(true);
    expect(pageIsNight({ paper: undefined }, true)).toBe(true);
    // A PDF covers the paper.
    expect(pageIsNight({ paper: '#1f3d33', background: { kind: 'pdf', fileId: 'f', pageIndex: 0 } }, false)).toBe(false);
    expect(paperFill('#1f3d33', true)).toBe('#1f3d33');
    expect(paperFill('#f5eedb', true)).toBe('#1c1d21');
    expect(paperFill(undefined, false)).toBe('#ffffff');
  });
  it('is chosen per page and waits for sync', async () => {
    const db = open();
    const nb = await createClass(db, standardDesign(), lesson, null);
    const id = nb.pageIds[1]!;
    await db.pages.update(id, { dirty: 0 });
    await setPagePaper(db, id, '#f5eedb');
    expect(await db.pages.get(id)).toMatchObject({ paper: '#f5eedb', dirty: 1 });
    await setPagePaper(db, id, '#ffffff');
    expect((await db.pages.get(id))!.paper).toBeUndefined();
  });
});

describe('a video class', () => {
  it('is a notebook of printed pages without sample writing', async () => {
    const db = open();
    const design = standardDesign();
    const nb = await createClass(db, design, lesson, null);
    expect((await db.items.get(nb.id)) as Notebook).toMatchObject({ name: 'Class 5: Integration by parts', pageTheme: 'light', paper: '#1c1d21', pageSize: { width: 1280, height: 720 } });
    const pages = await pagesOf(db, nb.id);
    expect(pages).toHaveLength(8);
    for (const p of pages) {
      expect(p).toMatchObject({ width: 1280, height: 720, paper: '#1c1d21' });
      expect(p.strokes.every((s) => s.locked && isPlannerLayout(s))).toBe(true);
      expect(p.strokes.some((s) => s.text?.font === 'hand' || s.tool === 'tape')).toBe(false);
    }
    expect(words(pages[3]!.strokes)).toEqual(expect.arrayContaining(['Class 5  ·  Integration by parts', 'My channel', 'Example 1', 'Keep in mind']));
  });

  it('puts the picture under everything, and one page can be different', async () => {
    const db = open();
    const design = { ...standardDesign(), back: 'picture', picture: pic };
    design.pages[2] = { ...design.pages[2]!, back: '#ffffff' };
    const pages = await pagesOf(db, (await createClass(db, design, lesson, null)).id);
    expect(pages[1]!.strokes[0]).toMatchObject({ tool: 'image', image: { fileId: 'pic' }, paper: true, flat: true, locked: true });
    expect(pages[1]!.paper).toBe('#1c1d21');
    expect(backPictures(pages[1]!)).toHaveLength(1);
    expect(backPictures(pages[2]!)).toEqual([]);
    expect(pages[2]!.paper).toBeUndefined();
    expect(pages[2]!.strokes.some((s) => s.image)).toBe(false);
  });

  it('takes more pages, that look like the page before them', async () => {
    const db = open();
    const design = { ...standardDesign(), back: 'picture', picture: pic };
    const nb = await createClass(db, design, lesson, null);
    // The user's design is another one by now: the notebook counts.
    const id = (await addClassPage(db, nb.id, 'example', nb.pageIds[5], { ...standardDesign(), back: '#ffffff', channel: 'Other' }))!;
    expect(((await db.items.get(nb.id)) as Notebook).pageIds[6]).toBe(id);
    const page = (await loadPage(db, id))!;
    expect(page).toMatchObject({ width: 1280, height: 720, paper: '#1c1d21' });
    expect(words(page.strokes)).toEqual(expect.arrayContaining(['Example 4', 'My channel', 'Class 5  ·  Integration by parts']));
    expect(page.strokes[0]!.image?.fileId).toBe('pic');
    expect(new Set(page.strokes.map((s) => s.id)).size).toBe(page.strokes.length);
  });

  it('changes its words on all pages, and never the writing', async () => {
    const db = open();
    const nb = await createClass(db, standardDesign(), lesson, null);
    const [first, , , example] = nb.pageIds as [string, string, string, string];
    await applyStrokeChange(db, example, [ink('mine')], []);
    await applyStrokeChange(db, example, asPaper([ink('under')]), []);
    const own = readWords((await loadPage(db, example))!.strokes);
    expect(own).toEqual({ title: 'Example 1', labels: [{ role: 'text1', text: 'Keep in mind' }] });
    const texts = { number: '6', topic: 'Partial fractions', channel: 'Maths daily', course: 'Calculus', extra: '' };
    await changeClassWords(db, example, texts, { title: 'Warm-up', labels: [{ role: 'text1', text: '' }] });
    const pages = await pagesOf(db, nb.id);
    expect(words(pages[0]!.strokes).sort()).toEqual(['Calculus', 'Class 6', 'Maths daily', 'Partial fractions']);
    expect(words(pages[3]!.strokes).sort()).toEqual(['Class 6  ·  Partial fractions', 'Maths daily', 'Warm-up']);
    expect(words(pages[4]!.strokes)).toContain('Example 2');
    expect(pages[3]!.strokes.filter((s) => s.id === 'mine' || s.paper)).toHaveLength(2);
    // The same words again change nothing.
    const before = (await loadPage(db, first))!.strokes.map((s) => s.id);
    await changeClassWords(db, example, texts, readWords(pages[3]!.strokes));
    expect((await loadPage(db, first))!.strokes.map((s) => s.id)).toEqual(before);
  });
});

describe('the design', () => {
  it('is kept with the number of the next class, and its files stay', async () => {
    const db = open();
    expect((await readClassDesign(db)).number).toBe('1');
    const design = { ...standardDesign(), channel: 'Maths daily', logo: { fileId: 'logo', width: 10, height: 10 }, picture: pic };
    await saveClassDesign(design, nextClass('5'), db);
    expect(await readClassDesign(db)).toEqual({ design, number: '6' });
    expect((await collectionFiles(db)).sort()).toEqual(['logo', 'pic']);
    expect(nextClass('')).toBe('');
  });
  it('is merged: the last change wins, also with a device that does not know it yet', async () => {
    const [a, b] = [open(), open()];
    await saveClassDesign({ ...standardDesign(), channel: 'First' }, '2', a);
    await new Promise((r) => setTimeout(r, 5));
    await saveClassDesign({ ...standardDesign(), channel: 'Second' }, '3', b);
    const [x, y] = [await readCollections(a), await readCollections(b)];
    for (const merged of [mergeCollections(x, y).merged, mergeCollections(y, x).merged]) expect(merged.classes.items.map((c) => c.design.channel)).toEqual(['Second']);
    const { classes: _, ...older } = x;
    expect(mergeCollections(y, older as typeof x).merged.classes.items).toHaveLength(1);
  });
});
