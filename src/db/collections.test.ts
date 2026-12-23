import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { matchesRule, mergeCollections, putEntry, readCollections, removeEntry, type Collections } from './collections';
import { NoteboardDB } from './db';
import { arrangeItem, createFolder, createNotebook, moveItems, placesOf, putBack, restoreItems, sortItems, trashItems } from './library';
import { deletePages, movePages, setPageOrder } from './pages';
import { mergeLibrary } from '../sync/merge';
import type { LibraryItem, Notebook } from '../model/types';

const open = () => new NoteboardDB(`c-${crypto.randomUUID()}`);
const items = async (db: NoteboardDB) => db.items.toArray();
const nb = async (db: NoteboardDB, id: string) => (await db.items.get(id)) as Notebook;

describe('collections', () => {
  const ids = (c: Collections) => c.colors.items.map((i) => i.id);

  it('keeps what both devices added, whichever is merged first', async () => {
    const [a, b] = [open(), open()];
    await putEntry('colors', { id: '#112233' }, a);
    await putEntry('colors', { id: '#445566' }, b);
    const [x, y] = [await readCollections(a), await readCollections(b)];
    const one = mergeCollections(x, y);
    const two = mergeCollections(y, x);
    expect(one.merged).toEqual(two.merged);
    expect(ids(one.merged).sort()).toEqual(['#112233', '#445566']);
    expect([one.localChanged, one.remoteChanged]).toEqual([true, true]);
    const again = mergeCollections(one.merged, two.merged);
    expect([again.localChanged, again.remoteChanged]).toEqual([false, false]);
  });

  it('a removal wins over the older entry, and the colour can be added again', async () => {
    const a = open();
    await putEntry('colors', { id: '#112233' }, a);
    const old = await readCollections(a);
    await removeEntry('colors', '#112233', a);
    expect(ids(mergeCollections(old, await readCollections(a)).merged)).toEqual([]);
    const removed = await readCollections(a);
    await putEntry('colors', { id: '#112233' }, a);
    expect(ids(mergeCollections(removed, await readCollections(a)).merged)).toEqual(['#112233']);
  });

  it('an older app version without collections changes nothing here and gets them back', async () => {
    const a = open();
    await putEntry('smart', { id: 's', name: 'Exam', rule: { tags: ['exam'] } }, a);
    const r = mergeCollections(await readCollections(a), {});
    expect([r.localChanged, r.remoteChanged]).toEqual([false, true]);
    expect(r.merged.smart.items[0]!.name).toBe('Exam');
  });

  it('smart folders: every condition must fit', async () => {
    const db = open();
    const made = await createNotebook(db, 'Physics 2', null);
    const now = made.updatedAt;
    const item: LibraryItem = { ...made, tags: ['exam'], favorite: true };
    expect(matchesRule(item, { name: 'physics', tags: ['exam', 'other'], favorite: true, days: 7 }, now)).toBe(true);
    expect(matchesRule({ ...item, favorite: false }, { name: 'physics', favorite: true }, now)).toBe(false);
    expect(matchesRule(item, { tags: ['other'] }, now)).toBe(false);
    expect(matchesRule(item, { days: 7 }, now + 9 * 86_400_000)).toBe(false);
    expect(matchesRule(await createFolder(db, 'Physics', null), { name: 'physics' })).toBe(false);
  });
});

describe('my order', () => {
  it('arranges items without marking them as edited', async () => {
    const db = open();
    const made = [];
    for (const name of ['A', 'B', 'C']) made.push(await createNotebook(db, name, null));
    const [a, b, c] = made.map((m) => m.id) as [string, string, string];
    await arrangeItem(db, [a, b, c], c, a, false);
    expect(sortItems(await items(db), 'manual').map((i) => i.name)).toEqual(['C', 'A', 'B']);
    expect((await nb(db, c)).updatedAt).toBe(made[2]!.updatedAt);
    // Something new comes first until it is arranged.
    await createNotebook(db, 'New', null);
    expect(sortItems(await items(db), 'manual').map((i) => i.name)).toEqual(['New', 'C', 'A', 'B']);
  });

  it('merges the place on its own: arranging here and renaming there both stay', async () => {
    const db = open();
    const one = await createNotebook(db, 'One', null);
    const arranged: Notebook = { ...one, order: { n: 4, at: 100 } };
    const renamed: Notebook = { ...one, name: 'Renamed', updatedAt: one.updatedAt + 5, order: { n: 1, at: 50 } };
    for (const [l, r] of [[arranged, renamed], [renamed, arranged]] as const) {
      const m = mergeLibrary([l], [r]).merged[0]!;
      expect([m.name, m.order]).toEqual(['Renamed', { n: 4, at: 100 }]);
    }
  });
});

describe('undo of deleting and moving', () => {
  it('puts items back into their folders', async () => {
    const db = open();
    const [from, to] = [await createFolder(db, 'From', null), await createFolder(db, 'To', null)];
    const note = await createNotebook(db, 'Note', from.id);
    const before = await placesOf(db, [note.id]);
    await moveItems(db, [note.id], to.id);
    await putBack(db, before, to.id);
    expect((await nb(db, note.id)).parentId).toBe(from.id);
    await trashItems(db, [note.id]);
    await restoreItems(db, [note.id]);
    expect(await nb(db, note.id)).toMatchObject({ trashedAt: null, parentId: from.id });
    // Its folder is gone by now: it stays where it is.
    await moveItems(db, [note.id], to.id);
    await trashItems(db, [from.id]);
    await putBack(db, before, to.id);
    expect((await nb(db, note.id)).parentId).toBe(to.id);
  });

  it('puts pages back in their order and keeps pages that came since', async () => {
    const db = open();
    const note = await createNotebook(db, 'Note', null);
    const ids = ['a', 'b', 'c'];
    await db.items.put({ ...note, pageIds: ids });
    await movePages(db, note.id, ['c'], 0);
    await db.items.put({ ...(await nb(db, note.id)), pageIds: ['c', 'new', 'a', 'b'] });
    await setPageOrder(db, note.id, ids);
    expect((await nb(db, note.id)).pageIds).toEqual(['a', 'b', 'c', 'new']);
    await deletePages(db, note.id, ['b']);
    await setPageOrder(db, note.id, ids);
    expect((await nb(db, note.id)).pageIds).toEqual(['a', 'c', 'new']);
  });
});
