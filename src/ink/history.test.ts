import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { createNotebook } from '../db/library';
import { applyStrokeChange, existingStrokes, loadPage } from '../db/pages';
import { newId, type Stroke } from '../model/types';
import { History } from './history';
import { flatten } from './selection';

let clock = 1;
const ink = (name: string, at = clock++): Stroke => ({ id: newId(), tool: 'pen', color: name, size: 2, hasPressure: true, points: [1, 2, 0.5, 3, 4, 0.5], createdAt: at });

async function setup() {
  const db = new NoteboardDB(`history-${newId()}`);
  const nb = await createNotebook(db, 'x', null);
  const page = nb.pageIds[0]!;
  let fail = false;
  const history = new History({
    apply: (id, added, removed) => (fail ? Promise.reject(new Error('disk')) : applyStrokeChange(db, id, added, removed)),
    existing: (id, ids) => existingStrokes(db, id, ids),
  });
  /** What the page shows, back to front (the colour is the item's name). */
  const look = async () => (await loadPage(db, page))!.strokes.map((s) => `${s.color}@${s.points[0]}`);
  const find = async (name: string) => (await loadPage(db, page))!.strokes.filter((s) => s.color === name);
  return { db, page, history, look, find, setFail: (v: boolean) => (fail = v) };
}

describe('undo and redo', () => {
  it('walks back and forth past a scribble erase, in order and without copies', async () => {
    const { page, history, look, find } = await setup();
    for (const n of ['a', 'b', 'c']) await history.change(page, [ink(n)], []);
    await history.change(page, [], (await find('b')).map((s) => s.id)); // the scribble
    const looks = [['a@1', 'c@1'], ['a@1', 'b@1', 'c@1'], ['a@1', 'b@1'], ['a@1'], []];
    for (let round = 0; round < 3; round++) {
      for (const expected of looks.slice(1)) {
        await history.undo();
        expect(await look()).toEqual(expected);
      }
      expect(history.canUndo).toBe(false);
      for (const expected of [...looks].reverse().slice(1)) {
        await history.redo();
        expect(await look()).toEqual(expected);
      }
      expect(history.canRedo).toBe(false);
    }
  });

  it('gives back every earlier page after any mix of edits (random runs)', async () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    for (let run = 0; run < 25; run++) {
      const { db, page, history, look } = await setup();
      const looks = [await look()];
      let at = 0;
      for (let i = 0; i < 25; i++) {
        const kind = rnd(6);
        if (kind === 4 && at > 0) {
          await history.undo();
          at--;
        } else if (kind === 5 && at < looks.length - 1) {
          await history.redo();
          at++;
        } else {
          const strokes = (await loadPage(db, page))!.strokes;
          const some = strokes.filter(() => rnd(2) === 0);
          if (kind < 2 || !some.length) await history.change(page, [ink(`n${run}-${i}`)], []);
          else if (kind === 2) await history.change(page, [], some.map((s) => s.id));
          else await history.change(page, some.map((s) => ({ ...s, id: newId(), points: s.points.map((v) => v + 1) })), some.map((s) => s.id));
          looks.length = ++at;
          looks.push(await look());
        }
        expect(await look()).toEqual(looks[at]);
      }
      while (at > 0) {
        await history.undo();
        expect(await look()).toEqual(looks[--at]);
      }
      while (at < looks.length - 1) {
        await history.redo();
        expect(await look()).toEqual(looks[++at]);
      }
    }
  }, 30_000);

  it('handles taps faster than saving', async () => {
    const { page, history, look } = await setup();
    const a = ink('a');
    void history.change(page, [a], []);
    void history.change(page, [], [a.id]);
    void history.undo();
    void history.undo();
    void history.redo();
    await history.redo();
    expect(await look()).toEqual([]);
    await history.undo();
    expect(await look()).toEqual(['a@1']);
  });

  it('a failed save loses no step and does not block later edits', async () => {
    const { page, history, look, setFail } = await setup();
    await history.change(page, [ink('a')], []);
    setFail(true);
    await expect(history.undo()).rejects.toThrow('disk');
    setFail(false);
    await history.change(page, [ink('b')], []);
    await history.undo();
    await history.undo();
    expect(await look()).toEqual([]);
  });

  it('skips steps whose ink another device erased', async () => {
    const { db, page, history, look } = await setup();
    const b = ink('b');
    await history.change(page, [ink('a')], []);
    await history.change(page, [b], []);
    await history.change(page, [{ ...b, id: 'b2', points: [9, 9, 0.5] }], [b.id]);
    await applyStrokeChange(db, page, [], ['b2']);
    await history.undo();
    expect(await look()).toEqual([]); // straight to undoing "a", without bringing back "b"
  });

  it('never undoes flattened items, nor doubles them', async () => {
    const { page, history, look, find } = await setup();
    for (const n of ['a', 'b', 'c']) await history.change(page, [ink(n)], []);
    const two = [...(await find('a')), ...(await find('b'))];
    await history.change(page, two.map((s) => ({ ...s, id: newId(), points: s.points.map((v) => v + 1) })), two.map((s) => s.id));
    await history.change(page, [ink('d')], []);
    const a = await find('a');
    await history.changeForGood(page, flatten(a), a.map((s) => s.id));
    expect(history.canRedo).toBe(false);
    for (let i = 0; i < 6; i++) await history.undo();
    expect(await look()).toEqual(['a@2', 'b@2']); // c and d undone; the flattened move stays
    for (let i = 0; i < 6; i++) await history.redo();
    expect(await look()).toEqual(['a@2', 'b@2', 'c@1', 'd@1']);
    expect((await find('a'))[0]).toMatchObject({ flat: true, locked: true });
  });
});
