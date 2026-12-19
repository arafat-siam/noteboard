import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { NoteboardDB } from '../db/db';
import { DEFAULT_SLOTS, QUICK_PEN_COLORS, quickColorsOf } from './palette';
import { mergePresets, readPresets, updatePreset, writePresets } from './presets';
import { DEFAULT_TOOLBAR, placeItem, shownItems, toolbarOf } from './toolbar';

describe('toolbar', () => {
  it('reads what was saved, whatever version saved it', () => {
    expect(toolbarOf(undefined)).toEqual(DEFAULT_TOOLBAR);
    expect(toolbarOf(['eraser', 'future-tool', 'eraser', 'pens'])).toEqual(['eraser', 'pens']);
    expect(toolbarOf([])).toEqual(['pens']);
  });

  it('moves, adds and takes out tools, but never the pens', () => {
    expect(placeItem(['pens', 'hand', 'eraser'], 'eraser', 0)).toEqual(['eraser', 'pens', 'hand']);
    expect(placeItem(['pens', 'eraser'], 'tape', 1)).toEqual(['pens', 'tape', 'eraser']);
    expect(placeItem(['pens', 'eraser'], 'eraser', null)).toEqual(['pens']);
    expect(placeItem(['pens', 'eraser'], 'pens', null)).toEqual(['pens', 'eraser']);
  });

  it('folds the last tools away, keeping the pens and the tool in hand', () => {
    expect(shownItems(DEFAULT_TOOLBAR, 2, null)).toEqual(['pens', 'hand', 'eraser', 'lasso', 'text']);
    expect(shownItems(DEFAULT_TOOLBAR, 2, 'shape')).toEqual(['pens', 'hand', 'eraser', 'lasso', 'shape']);
    expect(shownItems(DEFAULT_TOOLBAR, 0, 'tape')).toEqual(['pens', 'hand', 'eraser', 'lasso', 'text', 'shape', 'tape', 'colors']);
    expect(shownItems(['eraser', 'pens'], 9, null)).toEqual(['pens']);
  });

  it('always has three quick colours, the own ones where they can be read', () => {
    expect(quickColorsOf(undefined, 'pen')).toEqual(QUICK_PEN_COLORS);
    expect(quickColorsOf({ pen: ['#9334E6', 'red'] }, 'pen')).toEqual(['#9334e6', QUICK_PEN_COLORS[1], QUICK_PEN_COLORS[2]]);
    expect(quickColorsOf({ pen: ['#9334e6'] }, 'highlighter')[0]).toBe('#ffe14d');
  });

  it('belongs to its preset: changing it leaves the pens and other presets alone, and it syncs', async () => {
    const db = new NoteboardDB('toolbar-test');
    const preset = (id: string) => ({ id, name: id, slots: DEFAULT_SLOTS, updatedAt: 1 });
    const before = { presets: [preset('maths'), preset('reading')], deletedIds: [], defaultId: 'maths', defaultAt: 1 };
    await writePresets(before, db);
    // Pens and tools changed at the same moment: both are kept.
    await Promise.all([updatePreset('reading', { toolbar: ['hand', 'pens'] }, db), updatePreset('reading', { slots: DEFAULT_SLOTS.slice(0, 1) }, db), updatePreset('reading', { quickColors: { pen: ['#9334e6'] } }, db)]);
    const now = await readPresets(db);
    expect(now.presets.find((p) => p.id === 'reading')).toMatchObject({ toolbar: ['hand', 'pens'], slots: DEFAULT_SLOTS.slice(0, 1), quickColors: { pen: ['#9334e6'] } });
    expect(now.presets.find((p) => p.id === 'maths')).toEqual(preset('maths'));
    expect(mergePresets(before, now).merged.presets.find((p) => p.id === 'reading')?.toolbar).toEqual(['hand', 'pens']);
  });
});
