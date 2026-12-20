import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { createNotebook } from '../db/library';
import { applyStrokeChange, loadPage } from '../db/pages';
import { mergePage } from '../sync/merge';
import type { Stroke } from '../model/types';
import { audioMarks, markSpot, renewAudioLinks, writingAround } from './audioLinks';
import { inkForPaste } from './clipboard';
import { eraseFromStroke } from './erase';
import { translateStroke } from './geometry';

let n = 0;
const letter = (x: number, y: number, w = 14, h = 20, more: Partial<Stroke> = {}): Stroke => ({
  id: `s${++n}`, tool: 'pen', color: '#000000', size: 2, hasPressure: false, points: [x, y, 0.5, x + w / 2, y + h, 0.5, x + w, y, 0.5], createdAt: n, ...more,
});
const ids = (s: Stroke[]) => s.map((x) => x.id).sort();

describe('writing linked to a recording', () => {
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

  it('makes one mark of all strokes of a link, also after moving and erasing', () => {
    const link = { id: 'l1', rec: 'r', t: 4000 };
    const a = letter(100, 100, 40, 2, { audioLink: link });
    const b = letter(160, 100, 14, 20, { audioLink: link });
    expect(audioMarks([a, b, letter(0, 0)])).toHaveLength(1);
    expect(writingAround([a, b, letter(176, 100)], a)).toEqual([a, b]);
    const moved = translateStroke(b, 50, 0, 'moved');
    expect(moved.audioLink).toEqual(link);
    const pieces = eraseFromStroke(a, { x: 120, y: 102 }, 4, () => `p${++n}`)!;
    expect(pieces.length).toBe(2);
    expect(audioMarks([...pieces, moved])[0]!.strokes).toHaveLength(3);
  });

  it('puts the mark right of the writing, and elsewhere when other writing is there', () => {
    const [mark] = audioMarks([letter(300, 100, 60, 20, { audioLink: { id: 'l', rec: 'r', t: 1 } })]);
    const size = { width: 70, height: 30 };
    const next = { x: 380, y: 100, width: 50, height: 20 };
    const before = { x: 200, y: 100, width: 80, height: 20 };
    expect(markSpot(mark!, [], size, 794, 8).x).toBeGreaterThan(360);
    expect(markSpot(mark!, [next], size, 794, 8).x).toBeLessThan(230);
    expect(markSpot(mark!, [next, before], size, 794, 8).y).toBeLessThan(70);
    expect(markSpot(mark!, [], size, 400, 8).x + 70).toBeLessThanOrEqual(400);
  });

  it('is stored with the page, found by its recording, and kept when two devices merge', async () => {
    const db = new NoteboardDB('audio-links');
    const pageId = (await createNotebook(db, 'Lecture', null)).pageIds[0]!;
    const link = { id: 'l1', rec: 'r', t: 4000 };
    const old = letter(100, 100);
    await applyStrokeChange(db, pageId, [old, letter(0, 300)], []);
    const before = (await loadPage(db, pageId))!;
    await applyStrokeChange(db, pageId, [{ ...old, id: 'linked', audioLink: link }], [old.id]);
    expect((await db.strokes.where('audioLink.rec').equals('r').toArray()).map((s) => s.id)).toEqual(['linked']);
    const linked = (await loadPage(db, pageId))!;
    const other = { ...before, strokes: [...before.strokes, letter(0, 500)], updatedAt: before.updatedAt + 1 };
    const merged = mergePage(linked, other);
    expect(merged.strokes).toHaveLength(3);
    expect(audioMarks(merged.strokes)[0]!.link).toEqual(link);
  });

  it('gives copies a link of their own to the same moment', () => {
    const link = { id: 'l1', rec: 'r', t: 4000 };
    const both = [letter(0, 0, 14, 20, { audioLink: link }), letter(20, 0, 14, 20, { audioLink: link })];
    for (const copies of [renewAudioLinks(both), inkForPaste(both, null)]) {
      const marks = audioMarks([...both, ...copies]);
      expect(marks).toHaveLength(2);
      expect(marks[1]!.link).toMatchObject({ rec: 'r', t: 4000 });
      expect(marks[1]!.strokes).toHaveLength(2);
    }
  });
});
