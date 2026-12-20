import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { addRecording, createNotebook, deleteRecording } from '../db/library';
import { adoptRecordings, convertLinks, pagesWithLinks, pinsOn, removePins } from '../db/audioPins';
import { applyStrokeChange, copyPagesTo, existingStrokes, loadPage } from '../db/pages';
import { mergePage } from '../sync/merge';
import type { Stroke } from '../model/types';
import { isPin, makePin, onPage, pinsFromLinks, PIN_SIZE, spotBeside, writingAround } from './audioPins';
import { strokeBounds, translateStroke } from './geometry';
import { History } from './history';
import { forReading } from './links';

let n = 0;
const letter = (x: number, y: number, w = 14, h = 20, more: Partial<Stroke> = {}): Stroke => ({
  id: `s${++n}`, tool: 'pen', color: '#000000', size: 2, hasPressure: false, points: [x, y, 0.5, x + w / 2, y + h, 0.5, x + w, y, 0.5], createdAt: n, ...more,
});
const ids = (s: Stroke[]) => s.map((x) => x.id).sort();

describe('audio pins', () => {
  it('takes the words on the same line, not the next line, far writing or drawings', () => {
    const word = [0, 18, 36, 72, 90].map((x) => letter(100 + x, 100));
    const dot = letter(140, 92, 1, 1);
    const below = letter(100, 140);
    const far = letter(300, 100);
    const drawing = letter(60, 20, 400, 300);
    const all = [...word, dot, below, far, drawing];
    expect(ids(writingAround(all, word[2]!))).toEqual(ids([...word, dot]));
    expect(writingAround(all, drawing)).toEqual([drawing]);
    expect(writingAround(all, below)).toEqual([below]);
  });

  it('has a box as large as it looks, and stays itself when moved', () => {
    const pin = makePin({ x: 100, y: 200 }, { rec: 'r', t: 4000.4 }, 'a', 5);
    expect(strokeBounds(pin)).toEqual({ x: 100 - PIN_SIZE / 2, y: 200 - PIN_SIZE / 2, width: PIN_SIZE, height: PIN_SIZE });
    expect(translateStroke(pin, 10, 0, 'b')).toMatchObject({ id: 'b', pin: { rec: 'r', t: 4000 }, points: [110, 200, 0.5] });
    expect(onPage({ x: -5, y: 2000 }, { width: 800, height: 1000 })).toEqual({ x: PIN_SIZE / 2 + 2, y: 1000 - PIN_SIZE / 2 - 2 });
    expect(forReading([pin, letter(0, 0)])).toHaveLength(1);
  });

  it('goes right of the writing, and elsewhere when other writing is there', () => {
    const page = { width: 794, height: 1123 };
    const writing = { x: 300, y: 100, width: 60, height: 20 };
    const next = { x: 365, y: 100, width: 50, height: 20 };
    const before = { x: 200, y: 100, width: 95, height: 20 };
    expect(spotBeside(writing, [], page)).toEqual({ x: 360 + PIN_SIZE / 2 + 8, y: 110 });
    expect(spotBeside(writing, [next], page).x).toBeLessThan(300);
    expect(spotBeside(writing, [next, before], page).y).toBeLessThan(100);
    expect(spotBeside({ x: 0, y: 100, width: 794, height: 900 }, [], page).x).toBeLessThanOrEqual(794 - PIN_SIZE / 2);
  });

  it('old links become the same pins on two devices, and the writing stays', async () => {
    const link = { id: 'l1', rec: 'r', t: 4000 };
    const a = letter(100, 100, 14, 20, { audioLink: link });
    const b = letter(120, 100, 14, 20, { audioLink: link });
    const plain = letter(0, 300);
    const device = async (name: string) => {
      const db = new NoteboardDB(name);
      const pageId = (await createNotebook(db, 'Lecture', null)).pageIds[0]!;
      await applyStrokeChange(db, pageId, [a, b, plain], []);
      expect(await pagesWithLinks(db, [pageId])).toEqual([pageId]);
      await convertLinks(db, [pageId]);
      expect(await pagesWithLinks(db, [pageId])).toEqual([]);
      await convertLinks(db, [pageId]); // nothing left to do
      return (await loadPage(db, pageId))!;
    };
    const one = await device('pins-one');
    const two = await device('pins-two');
    expect(one.strokes.filter((s) => !isPin(s)).map((s) => s.points)).toEqual([a, b, plain].map((s) => s.points));
    expect(one.strokes.filter(isPin)).toMatchObject([{ id: 'pin-l1', pin: { rec: 'r', t: 4000 } }]);
    // The page comes together without doubles, also with a device that has not changed it yet.
    expect(mergePage(one, { ...two, id: one.id }).strokes).toHaveLength(4);
    const late = { ...one, strokes: [a, b, plain], deletedStrokeIds: [], updatedAt: one.updatedAt + 1 };
    expect(ids(mergePage(late, one).strokes)).toEqual(ids(one.strokes));
    expect(pinsFromLinks(one.strokes, one).removedIds).toEqual([]);
  });

  it('takes its recording along to another notebook, and goes with a deleted one', async () => {
    const db = new NoteboardDB('pins-adopt');
    const from = await createNotebook(db, 'From', null);
    const to = await createNotebook(db, 'To', null);
    const rec = await addRecording(db, from.id, new Blob(['sound']), 1000, 'Voice note', 'r1', true);
    expect(rec.note).toBe(true);
    await applyStrokeChange(db, from.pageIds[0]!, [makePin({ x: 50, y: 50 }, { rec: 'r1', t: 0 }), letter(0, 0)], []);
    const copies = await copyPagesTo(db, from.pageIds, to.id);
    expect(await pinsOn(db, copies)).toHaveLength(1);
    expect(await adoptRecordings(db, to.id, ['r1', 'gone'])).toBe(true);
    expect(await adoptRecordings(db, to.id, ['r1'])).toBe(false);
    expect(await db.items.get(to.id)).toMatchObject({ recordings: [{ id: 'r1', note: true }] });
    // Deleted in one notebook, the other still plays it.
    await deleteRecording(db, from.id, 'r1');
    await removePins(db, from.pageIds, 'r1');
    expect((await loadPage(db, from.pageIds[0]!))!.strokes.map((s) => s.tool)).toEqual(['pen']);
    expect(await db.files.get(rec.fileId)).toBeTruthy();
    expect(await adoptRecordings(db, from.id, ['r1'])).toBe(false); // deleted here stays deleted
    await deleteRecording(db, to.id, 'r1');
    expect(await db.files.get(rec.fileId)).toBeUndefined();
  });

  it('moving a pin to another page is one step of undo', async () => {
    const db = new NoteboardDB('pins-undo');
    const p1 = (await createNotebook(db, 'a', null)).pageIds[0]!;
    const p2 = (await createNotebook(db, 'b', null)).pageIds[0]!;
    const history = new History({ apply: (id, added, removed) => applyStrokeChange(db, id, added, removed), existing: (id, list) => existingStrokes(db, id, list) });
    const pin = makePin({ x: 50, y: 50 }, { rec: 'r', t: 0 });
    const count = async () => [(await loadPage(db, p1))!.strokes.length, (await loadPage(db, p2))!.strokes.length];
    await history.change(p1, [pin], []);
    await history.change(p2, [{ ...pin, id: 'moved' }], [], 'move');
    await history.change(p1, [], [pin.id], 'move');
    for (let round = 0; round < 2; round++) {
      expect(await count()).toEqual([0, 1]);
      await history.undo();
      expect(await count()).toEqual([1, 0]);
      await history.redo();
    }
    await history.undo();
    await history.undo();
    expect(await count()).toEqual([0, 0]);
    expect(history.canUndo).toBe(false);
  });
});
