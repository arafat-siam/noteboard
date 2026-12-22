import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId, type Notebook, type Stroke } from '../model/types';
import { mergeLibrary } from '../sync/merge';
import { NoteboardDB } from './db';
import { createNotebook, setNotebookSettings } from './library';
import { addPage, applyStrokeChange, deletePage, existingStrokes, keepStrokeChange, loadPage } from './pages';
import { inPageTrash, pageNow, purgePages, restorePages, trashedPages } from './pageTrash';
import { recoverRecordings, savePart } from './recordingParts';
import { recoverUnsaved, retryUnsaved, saveErrorText, unsavedCount } from './unsaved';
import { keepVersion, listVersions, noteBefore, pruneVersions, readVersion, restoreChange, thin } from './versions';
import { backupDue } from '../ui/BackupNotice';

vi.mock('../sync/auth', () => ({ signIn: () => undefined, isConfigured: () => false, getToken: () => null, hasSession: () => false, wasConnected: () => false }));

const ink = (id: string, at = 1): Stroke => ({ id, tool: 'pen', color: '#000', size: 2, hasPressure: true, points: [1, 2, 0.5], createdAt: at });
const make = async () => {
  const db = new NoteboardDB(`safety-${newId()}`);
  const nb = await createNotebook(db, 'Physics', null);
  return { db, nb, page: nb.pageIds[0]! };
};
const notebook = async (db: NoteboardDB, id: string) => (await db.items.get(id)) as Notebook;

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

describe('ink that cannot be saved', () => {
  afterEach(() => vi.restoreAllMocks());
  const full = (db: NoteboardDB) => vi.spyOn(db.strokes, 'bulkPut').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));

  it('stays on the page, in order, and is saved as soon as that works', async () => {
    const { db, page } = await make();
    await keepStrokeChange(db, page, [ink('a')], []);
    const broken = full(db);
    await keepStrokeChange(db, page, [ink('b', 2)], []);
    await keepStrokeChange(db, page, [ink('c', 3)], ['b']);
    expect(unsavedCount()).toBe(2);
    expect((await loadPage(db, page))!.strokes.map((s) => s.id)).toEqual(['a', 'c']);
    expect((await existingStrokes(db, page, ['b', 'c'])).map((s) => s.id)).toEqual(['c']);
    await retryUnsaved();
    expect(unsavedCount()).toBe(2);
    broken.mockRestore();
    await retryUnsaved();
    expect(unsavedCount()).toBe(0);
    expect((await db.strokes.toCollection().primaryKeys()).sort()).toEqual(['a', 'c']);
    expect((await db.pages.get(page))!.dirty).toBe(1);
    expect(store.size).toBe(0);
  });

  it('is brought back when the app was closed meanwhile, but not what was erased since', async () => {
    const { db, page } = await make();
    store.set(`noteboard.unsaved.${db.name}`, JSON.stringify([{ pageId: page, added: [ink('kept'), ink('erased')], removedIds: [], updatedAt: 5 }]));
    await applyStrokeChange(db, page, [], ['erased']);
    expect(await recoverUnsaved(db)).toBe(1);
    expect((await loadPage(db, page))!.strokes.map((s) => s.id)).toEqual(['kept']);
    expect(store.size).toBe(0);
  });

  it('says so in plain words when storage is full', () => {
    expect(saveErrorText(new DOMException('x', 'QuotaExceededError'))).toMatch(/no storage space/);
  });
});

describe('deleted pages', () => {
  it('come back where they were, with their ink, bookmark and links', async () => {
    const { db, nb } = await make();
    const second = (await addPage(db, nb.id))!.id;
    const third = (await addPage(db, nb.id))!.id;
    await applyStrokeChange(db, second, [ink('s')], []);
    await setNotebookSettings(db, nb.id, { bookmarks: [{ id: 'm', pageId: second, title: 'x', createdAt: 1 }] });
    await deletePage(db, nb.id, second);
    const items = new Map((await db.items.toArray()).map((i) => [i.id, i]));
    expect(trashedPages(items).map((t) => [t.id, t.index])).toEqual([[second, 1]]);
    const [back] = await restorePages(db, nb.id, [second]);
    const now = await notebook(db, nb.id);
    expect(now.pageIds).toEqual([nb.pageIds[0], back, third]);
    expect(now.bookmarks![0]!.pageId).toBe(back);
    expect(pageNow(now.pageIds, second)).toBe(back);
    expect((await loadPage(db, back!))!.strokes).toHaveLength(1);
    expect(now.trashedPages!.filter((t) => inPageTrash(t))).toEqual([]);
    // And once more.
    await deletePage(db, nb.id, back!);
    const [again] = await restorePages(db, nb.id, [back!]);
    expect(pageNow((await notebook(db, nb.id)).pageIds, second)).toBe(again);
  });

  it('put back on two devices, or on one and deleted for good on the other: no copies', async () => {
    const { db, nb } = await make();
    const second = (await addPage(db, nb.id))!.id;
    await deletePage(db, nb.id, second);
    const before = await notebook(db, nb.id);
    await restorePages(db, nb.id, [second]);
    const a = await notebook(db, nb.id);
    const other = { ...a, updatedAt: a.updatedAt + 5 };
    const both = mergeLibrary([a], [other]).merged[0] as Notebook;
    expect(both.pageIds).toHaveLength(2);
    const purged: Notebook = { ...before, updatedAt: a.updatedAt + 9, trashedPages: before.trashedPages!.map((t) => ({ ...t, gone: true })) };
    const [x, y] = [mergeLibrary([a], [purged]).merged[0] as Notebook, mergeLibrary([purged], [a]).merged[0] as Notebook];
    expect(x.trashedPages).toEqual(y.trashedPages);
    expect(x.trashedPages![0]!.gone).toBe(true);
    expect(x.pageIds).toHaveLength(2);
  });

  it('stay for the clean-up until they are deleted for good', async () => {
    const { cleanUp } = await import('../sync/cleanup');
    const { db, nb } = await make();
    const second = (await addPage(db, nb.id))!.id;
    await deletePage(db, nb.id, second);
    await cleanUp(db, { now: true });
    expect(await db.pages.get(second)).toBeTruthy();
    await purgePages(db, [{ notebookId: nb.id, id: second }]);
    await cleanUp(db, { now: true });
    expect(await db.pages.get(second)).toBeUndefined();
  });
});

describe('earlier versions', () => {
  it('bring back erased ink with new ids and take away what came later', async () => {
    const { db, page } = await make();
    await applyStrokeChange(db, page, [ink('a'), ink('b', 2)], []);
    const before = (await loadPage(db, page))!;
    await noteBefore(db, before, 1);
    await noteBefore(db, before, 1); // too soon: not another one
    await applyStrokeChange(db, page, [ink('c', 3)], ['b']);
    const [row, ...more] = await listVersions(db, page);
    expect(more).toEqual([]);
    const change = restoreChange((await loadPage(db, page))!, await readVersion(row!));
    expect(change.removedIds).toEqual(['c']);
    expect(change.added).toHaveLength(1);
    expect(change.added[0]!.id).not.toBe('b');
    await applyStrokeChange(db, page, change.added, change.removedIds);
    expect((await loadPage(db, page))!.strokes.map((s) => s.createdAt)).toEqual([1, 2]);
  });

  it('are thinned out, and go when their page is gone', async () => {
    const H = 3_600_000;
    const now = 100 * 24 * H;
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: String(i), at: now - i * H }));
    const left = rows.length - thin(rows, now).length;
    expect(left).toBeGreaterThan(25);
    expect(left).toBeLessThan(45);
    const { db, page } = await make();
    await applyStrokeChange(db, page, [ink('a')], []);
    await keepVersion(db, (await loadPage(db, page))!);
    await pruneVersions(db);
    expect(await db.versions.count()).toBe(1);
    await db.pages.delete(page);
    await pruneVersions(db);
    expect(await db.versions.count()).toBe(0);
  });
});

it('puts an interrupted recording together at the next launch, once', async () => {
  const { db, nb } = await make();
  const part = (n: number, text: string) => savePart(db, { rec: 'r', n, notebookId: nb.id, mime: 'audio/mp4', startedAt: 1000, at: 1000 + (n + 1) * 5000, data: new Blob([text]) });
  await part(1, 'world');
  await part(0, 'hello ');
  expect(await recoverRecordings(db, 12_000)).toEqual([]); // may still be running
  expect(await recoverRecordings(db, 60_000)).toHaveLength(1);
  const saved = (await notebook(db, nb.id)).recordings![0]!;
  expect([saved.id, saved.durationMs]).toEqual(['r', 10_000]);
  expect(await (await db.files.get(saved.fileId))!.data.text()).toBe('hello world');
  expect(await recoverRecordings(db, 60_000)).toEqual([]);
});

it('reminds of a backup only for notes that are nowhere else', () => {
  const day = 86_400_000;
  const now = 100 * day;
  expect(backupDue(0, undefined, undefined, now)).toBe(false);
  expect(backupDue(3, undefined, undefined, now)).toBe(true);
  expect(backupDue(3, now - 2 * day, undefined, now)).toBe(false);
  expect(backupDue(3, now - 20 * day, now + day, now)).toBe(false);
});
