import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteboardDB } from '../db/db';
import { createFolder, createNotebook, trashItems } from '../db/library';
import { applyStrokeChange, loadPage } from '../db/pages';
import { SyncEngine, whereNotesAre } from './engine';
import { activeLibrary, allLibraries, claimLibrary, hasOwnLibrary, libraryFor, setActiveLibrary } from '../db/libraries';
import { exportBackup, importBackup } from '../export/exporters';
import { DriveClient } from './drive';
import { setLocalOnly } from './localOnly';
import { HiddenSession } from '../hidden/session';
import { hideInto, unhideInto } from '../hidden/transfer';
import { createSpace, rewrapKeys, unlockKeys } from '../hidden/vault';

// Pretend Google sign-in is set up for this app (the real ID only exists in the deployed build).
vi.mock('../config', () => ({ GOOGLE_CLIENT_ID: 'test-client-id' }));
import type { Notebook, Stroke } from '../model/types';

/** A tiny in-memory Google Drive that speaks just enough of the v3 REST API. */
interface FakeFile {
  id: string;
  name: string;
  parents: string[];
  mimeType: string;
  appProperties: Record<string, string>;
  data: Uint8Array;
  modifiedTime: string;
  trashed: boolean;
}

let files: Map<string, FakeFile>;
/** Drive's changes feed: ids of files in the order they changed. */
let changeLog: string[] = [];
let folderLists = 0;
let account = 'a@example.com';
let clock = 0;
const stamp = () => new Date(1_700_000_000_000 + ++clock * 1000).toISOString();
const meta = (f: FakeFile) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime, appProperties: f.appProperties, size: String(f.data.length) });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

async function parseMultipart(body: Blob, contentType: string) {
  const boundary = contentType.split('boundary=')[1]!;
  const bytes = new Uint8Array(await body.arrayBuffer());
  const text = new TextDecoder('latin1').decode(bytes);
  const parts = text.split(`--${boundary}`).slice(1, -1);
  const metaPart = parts[0]!;
  const metadata = JSON.parse(metaPart.slice(metaPart.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''));
  // Binary-safe slice of the second part's content.
  const secondStart = text.indexOf(`--${boundary}`, text.indexOf(`--${boundary}`) + 1);
  const dataStart = text.indexOf('\r\n\r\n', secondStart) + 4;
  const dataEnd = text.lastIndexOf(`\r\n--${boundary}--`);
  return { metadata, data: bytes.slice(dataStart, dataEnd) };
}

/** An upload in pieces: what arrived so far. `cut` = how many more pieces arrive before the connection is lost. */
let uploads: Map<string, { metadata: Record<string, unknown>; data: Uint8Array }>;
let cut = Infinity;
let pieces = 0;

async function takePiece(key: string, init: RequestInit): Promise<Response> {
  const upload = uploads.get(key);
  if (!upload) return new Response('gone', { status: 404 });
  const range = (init.headers as Record<string, string>)['Content-Range']!;
  const total = Number(range.split('/')[1]);
  if (!range.startsWith('bytes *')) {
    if (cut-- <= 0) throw new TypeError('Load failed');
    pieces++;
    const from = Number(/bytes (\d+)-/.exec(range)![1]);
    if (from !== upload.data.length) return new Response('wrong place', { status: 400 });
    const next = new Uint8Array(await (init.body as Blob).arrayBuffer());
    const joined = new Uint8Array(from + next.length);
    joined.set(upload.data);
    joined.set(next, from);
    upload.data = joined;
  }
  if (upload.data.length < total) return new Response(null, { status: 308, headers: upload.data.length ? { Range: `bytes=0-${upload.data.length - 1}` } : {} });
  const m = upload.metadata as { name: string; parents: string[]; mimeType: string; appProperties: Record<string, string> };
  const f: FakeFile = { ...m, id: crypto.randomUUID(), data: upload.data, modifiedTime: stamp(), trashed: false };
  files.set(f.id, f);
  changeLog.push(f.id);
  uploads.delete(key);
  return json(meta(f));
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  const method = init.method ?? 'GET';
  const path = url.pathname;
  if (path === '/resume') return takePiece(url.search, init);
  if (url.searchParams.get('uploadType') === 'resumable') {
    const key = `?${crypto.randomUUID()}`;
    uploads.set(key, { metadata: JSON.parse(String(init.body)), data: new Uint8Array() });
    return new Response(null, { status: 200, headers: { Location: `https://upload.example/resume${key}` } });
  }
  if (path === '/drive/v3/about') return json({ user: { emailAddress: account } });
  if (path === '/drive/v3/changes/startPageToken') return json({ startPageToken: String(changeLog.length) });
  if (path === '/drive/v3/changes') {
    const from = Number(url.searchParams.get('pageToken'));
    const changes = changeLog.slice(from).map((fileId) => {
      const f = files.get(fileId);
      if (!f) return { fileId, removed: true };
      return { fileId, file: { ...meta(f), parents: f.parents, trashed: f.trashed } };
    });
    return json({ changes, newStartPageToken: String(changeLog.length) });
  }
  if (path.endsWith('/permissions') && method === 'POST') {
    const fileId = path.split('/').slice(-2)[0]!;
    const f = files.get(fileId);
    if (!f) return new Response('not found', { status: 404 });
    f.appProperties = { ...f.appProperties, public: '1' };
    return json({ id: 'anyone' });
  }
  if (method === 'DELETE') {
    const fileId = path.split('/').pop()!;
    changeLog.push(fileId);
    return files.delete(fileId) ? new Response(null, { status: 204 }) : new Response('not found', { status: 404 });
  }
  if (path.endsWith('/files') && method === 'GET') {
    const q = url.searchParams.get('q') ?? '';
    if (q.includes('in parents')) folderLists++;
    const folder = q.match(/'([^']+)' in parents/)?.[1];
    if (folder && !files.has(folder)) return new Response('File not found', { status: 404 });
    let list = [...files.values()].filter((f) => f.trashed === q.includes('trashed=true'));
    if (q.includes("value='share'")) list = list.filter((f) => f.appProperties.kind === 'share');
    if (q.includes('noteboardRoot')) list = list.filter((f) => f.appProperties.noteboardRoot === '1');
    const parent = q.match(/'([^']+)' in parents/)?.[1];
    if (parent) list = list.filter((f) => f.parents.includes(parent));
    return json({ files: list.map(meta) });
  }
  if (path === '/drive/v3/files' && method === 'POST') {
    const body = JSON.parse(String(init.body));
    const f: FakeFile = { id: crypto.randomUUID(), name: body.name, parents: [], mimeType: body.mimeType, appProperties: body.appProperties ?? {}, data: new Uint8Array(), modifiedTime: stamp(), trashed: false };
    files.set(f.id, f);
    changeLog.push(f.id);
    return json({ id: f.id });
  }
  if (path.endsWith('/upload/drive/v3/files') && method === 'POST') {
    const { metadata, data } = await parseMultipart(init.body as Blob, (init.headers as Record<string, string>)['Content-Type']!);
    const f: FakeFile = { id: crypto.randomUUID(), name: metadata.name, parents: metadata.parents, mimeType: metadata.mimeType, appProperties: metadata.appProperties ?? {}, data, modifiedTime: stamp(), trashed: false };
    files.set(f.id, f);
    changeLog.push(f.id);
    return json(meta(f));
  }
  const id = path.split('/').pop()!;
  const f = files.get(id);
  if (!f) return new Response('not found', { status: 404 });
  if (path.includes('/upload/') && method === 'PATCH') {
    f.data = new Uint8Array(await (init.body as Blob).arrayBuffer());
    f.modifiedTime = stamp();
    changeLog.push(f.id);
    return json(meta(f));
  }
  if (method === 'PATCH') {
    Object.assign(f, JSON.parse(String(init.body)));
    f.modifiedTime = stamp();
    changeLog.push(f.id);
    return json({ id });
  }
  if (url.searchParams.get('alt') === 'media') return new Response(f.data, { status: 200 });
  return json({ ...meta(f), trashed: f.trashed });
}

const syncDevice = (db: NoteboardDB) =>
  (new SyncEngine(db) as unknown as { run(d: DriveClient): Promise<void> }).run(new DriveClient('test-token'));

const stroke = (id: string): Stroke => ({
  id, tool: 'pen', color: '#000', size: 2.5, hasPressure: true, createdAt: 1,
  points: [10.123456789, 20.987654321, 0.512345, 30.5555555, 40.4444444, 0.6],
});

beforeEach(async () => {
  files = new Map();
  changeLog = [];
  folderLists = 0;
  account = 'a@example.com';
  vi.stubGlobal('fetch', fakeFetch);
  (await import('./auth.testing')).setToken();
  vi.stubGlobal('navigator', { onLine: true });
});

describe('sync engine with Google Drive', () => {
  it('syncs shared notebooks compressed, never uploads local-only ones', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    const shared = await createNotebook(a, 'Physics', null);
    const secret = await createNotebook(a, 'Diary', null);
    await applyStrokeChange(a, shared.pageIds[0]!, [stroke('s1')], []);
    await applyStrokeChange(a, secret.pageIds[0]!, [stroke('s2')], []);
    await setLocalOnly(a, secret.id, true);

    await syncDevice(a);
    await syncDevice(b);

    const names = (await b.items.toArray()).map((i) => i.name);
    expect(names).toEqual(['Physics']);
    const page = await loadPage(b, shared.pageIds[0]!);
    expect(page?.strokes.map((s) => s.id)).toEqual(['s1']);
    expect(page?.strokes[0]!.points[0]).toBe(10.12); // stored compactly

    // Nothing about the diary is in Drive, and data files are gzip-compressed.
    const driveFiles = [...files.values()].filter((f) => !f.trashed);
    expect(driveFiles.some((f) => f.appProperties.notebookId === secret.id)).toBe(false);
    for (const f of driveFiles.filter((f) => f.name.endsWith('.json'))) expect([f.data[0], f.data[1]]).toEqual([0x1f, 0x8b]);
  });

  it('recordings of a notebook kept on this iPad never go to Drive, until it is shared again', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Diary', null);
    await db.files.put({ id: 'voice', name: 'v', mime: 'audio/mp4', size: 5, data: new Blob(['VOICE']), createdAt: 1, uploaded: 0 });
    await db.items.put({ ...nb, recordings: [{ id: 'r', fileId: 'voice', name: 'x', createdAt: 1, durationMs: 5 }] });
    await setLocalOnly(db, nb.id, true);
    await syncDevice(db);
    const there = () => [...files.values()].some((f) => !f.trashed && f.name.startsWith('file_voice'));
    expect(there()).toBe(false);
    expect(await whereNotesAre(db)).toEqual({ safe: 0, waiting: 0, localOnly: 1, changes: false });
    await setLocalOnly(db, nb.id, false);
    await syncDevice(db);
    expect(there()).toBe(true);
    // Uploaded by an older version although the notebook was kept on this iPad: taken out again.
    await db.setMeta('localOnlyIds', [nb.id]);
    await syncDevice(db);
    expect(there()).toBe(false);
  });

  it('removes a notebook from Drive when it is made local-only after syncing', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Journal', null);
    await syncDevice(a);
    expect([...files.values()].some((f) => !f.trashed && f.appProperties.notebookId === nb.id)).toBe(true);

    await setLocalOnly(a, nb.id, true);
    await syncDevice(a);
    expect([...files.values()].some((f) => !f.trashed && f.appProperties.notebookId === nb.id)).toBe(false);
    // Still on this iPad.
    expect((await a.items.get(nb.id))?.deleted).toBe(false);
  });

  it('reads library files written by older versions (plain JSON)', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    await syncDevice(a); // creates the root folder + library
    const lib = [...files.values()].find((f) => f.name === 'library.json')!;
    const old = await createNotebook(new NoteboardDB(`x-${crypto.randomUUID()}`), 'From old version', null);
    lib.data = new TextEncoder().encode(JSON.stringify({ format: 1, items: [old] }));
    lib.modifiedTime = stamp();
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await syncDevice(b);
    expect((await b.items.toArray()).map((i) => i.name)).toContain('From old version');
  });
});

describe('pictures on pages', () => {
  it('syncs a picture to the other device, but never one in a local-only notebook', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    const shared = await createNotebook(a, 'Trip', null);
    const secret = await createNotebook(a, 'Private', null);
    const picture = (id: string, fileId: string): Stroke => ({
      id, tool: 'image', color: '#000000', size: 0, hasPressure: false, createdAt: 2,
      points: [10, 10, 0, 110, 10, 0, 110, 60, 0, 10, 60, 0], image: { fileId },
    });
    const file = (id: string) => ({
      id, name: `${id}.jpg`, mime: 'image/jpeg', size: 3, data: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
      createdAt: 1, uploaded: 0 as const,
    });
    await a.files.bulkPut([file('photo'), file('hidden')]);
    await applyStrokeChange(a, shared.pageIds[0]!, [picture('img1', 'photo')], []);
    await applyStrokeChange(a, secret.pageIds[0]!, [picture('img2', 'hidden')], []);
    await setLocalOnly(a, secret.id, true);

    await syncDevice(a);
    await syncDevice(b);

    const names = [...files.values()].filter((f) => !f.trashed).map((f) => f.name);
    expect(names).toContain('file_photo.jpg');
    expect(names.some((n) => n.includes('hidden'))).toBe(false);
    expect(await b.files.get('photo')).toBeTruthy();
    expect((await loadPage(b, shared.pageIds[0]!))?.strokes[0]).toMatchObject({ tool: 'image', image: { fileId: 'photo' } });
  });
});

describe('two devices writing on the same page', () => {
  it('keeps every stroke from both and honours erasing', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Shared', null);
    const pageId = nb.pageIds[0]!;
    await applyStrokeChange(a, pageId, [stroke('a1'), stroke('a2')], []);
    await syncDevice(a);
    await syncDevice(b);
    await applyStrokeChange(b, pageId, [stroke('b1')], ['a1']);
    await applyStrokeChange(a, pageId, [stroke('a3')], []);
    await syncDevice(b);
    await syncDevice(a);
    await syncDevice(b);
    for (const db of [a, b]) {
      const page = await loadPage(db, pageId);
      expect(page?.strokes.map((s) => s.id).sort()).toEqual(['a2', 'a3', 'b1']);
      expect(await db.strokes.where('pageId').equals(pageId).count()).toBe(3);
    }
  });
});

describe('deleted pages and earlier versions on two devices', () => {
  it('a page deleted on one device is put back on the other, once', async () => {
    const { addPage, deletePage } = await import('../db/pages');
    const { restorePages } = await import('../db/pageTrash');
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Physics', null);
    const second = (await addPage(a, nb.id))!.id;
    await applyStrokeChange(a, second, [stroke('ink')], []);
    await syncDevice(a);
    await syncDevice(b);
    await deletePage(a, nb.id, second);
    await syncDevice(a);
    await syncDevice(b);
    // Both put it back before they hear of each other.
    const [onB] = await restorePages(b, nb.id, [second]);
    const [onA] = await restorePages(a, nb.id, [second]);
    expect(onA).toBe(onB);
    for (const db of [a, b, a, b]) await syncDevice(db);
    for (const db of [a, b]) {
      const now = (await db.items.get(nb.id)) as Notebook;
      expect(now.pageIds).toEqual([nb.pageIds[0], onA]);
      expect(now.trashedPages!.every((t) => t.gone)).toBe(true);
      expect((await loadPage(db, onA!))!.strokes).toHaveLength(1);
    }
  });

  it('ink erased on another device can be brought back from an earlier version', async () => {
    const { listVersions, readVersion } = await import('../db/versions');
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    const page = (await createNotebook(a, 'Physics', null)).pageIds[0]!;
    await applyStrokeChange(a, page, [stroke('one'), stroke('two')], []);
    await syncDevice(a);
    await syncDevice(b);
    await applyStrokeChange(b, page, [], ['one', 'two']);
    await syncDevice(b);
    await syncDevice(a);
    expect((await loadPage(a, page))!.strokes).toEqual([]);
    const versions = await listVersions(a, page);
    expect((await readVersion(versions[0]!)).strokes).toHaveLength(2);
    // Hiding the notebook leaves nothing of them.
    await hideInto(a, await createSpace(a, 'open sesame'), [(await a.pages.get(page))!.notebookId]);
    expect(await a.versions.count()).toBe(0);
  });
});

describe('large files', () => {
  const MB = 1024 * 1024;
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
  const kept = new Map<string, string>();
  beforeEach(() => {
    uploads = new Map();
    pieces = 0;
    cut = Infinity;
    kept.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', fakeFetch);
  });
  const big = () => {
    const bytes = new Uint8Array(14 * MB);
    for (let i = 0; i < bytes.length; i += 997) bytes[i] = i % 251;
    return bytes;
  };
  const send = (bytes: Uint8Array) => new DriveClient('t', 20).createBinary('root', 'file_big.pdf', new Blob([bytes]), 'application/pdf', { kind: 'file', fileId: 'big' });

  it('go on after a lost connection, with nothing sent twice', async () => {
    const bytes = big();
    cut = 2;
    const sending = send(bytes);
    await vi.waitUntil(() => cut < 0, { timeout: 20_000 });
    cut = Infinity;
    const saved = await sending;
    expect(pieces).toBe(4);
    expect(same(files.get(saved.id)!.data, bytes)).toBe(true);
    expect(kept.size).toBe(0);
  });

  it('go on at the next sync when the app was closed or stayed offline', async () => {
    const bytes = big();
    cut = 2;
    await expect(send(bytes)).rejects.toThrow('Load failed');
    expect([...files.values()].some((f) => f.name === 'file_big.pdf')).toBe(false);
    cut = Infinity;
    const saved = await send(bytes);
    expect(pieces).toBe(4);
    expect(same(files.get(saved.id)!.data, bytes)).toBe(true);
  });

  it('start again when Google no longer knows the upload', async () => {
    const bytes = big();
    cut = 1;
    await expect(send(bytes)).rejects.toThrow();
    uploads.clear();
    cut = Infinity;
    const saved = await send(bytes);
    expect(files.get(saved.id)!.data.length).toBe(bytes.length);
  });
});

describe('pausing sync', () => {
  it('a paused engine never contacts Drive on its own, but "Sync now" still works', async () => {
    const { setToken } = await import('./auth.testing');
    setToken();
    vi.stubGlobal('navigator', { onLine: true });
    const db = new NoteboardDB(`p-${crypto.randomUUID()}`);
    await createNotebook(db, 'Paused notes', null);
    const engine = new SyncEngine(db);
    const calls = vi.fn(fakeFetch);
    vi.stubGlobal('fetch', calls);

    engine.setPaused(true);
    await engine.syncNow();
    expect(calls).not.toHaveBeenCalled();
    expect(engine.current.state).toBe('paused');

    await engine.syncNow(true);
    expect(calls).toHaveBeenCalled();
    expect(engine.current.state).toBe('paused'); // still paused afterwards
    engine.setPaused(false);
  });
});

describe('Drive changes feed', () => {
  it('an idle device checks with one small request instead of listing the folder', async () => {
    const a = new NoteboardDB(`ca-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`cb-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Maths', null);
    await applyStrokeChange(a, nb.pageIds[0]!, [stroke('m1')], []);
    const engineA = new SyncEngine(a) as unknown as { run(d: DriveClient): Promise<void> };
    const engineB = new SyncEngine(b) as unknown as { run(d: DriveClient): Promise<void> };
    const drive = new DriveClient('test-token');

    await engineA.run(drive);
    await engineB.run(drive);
    expect((await loadPage(b, nb.pageIds[0]!))?.strokes.map((s) => s.id)).toEqual(['m1']);

    // Let both settle (B's first sync uploads its copy of the library list, which A then reads).
    await engineA.run(drive);
    await engineB.run(drive);
    // Nothing changed anywhere: no folder listing, on either device.
    const before = folderLists;
    await engineA.run(drive);
    await engineB.run(drive);
    expect(folderLists).toBe(before);

    // A writes: A uploads (its own change is not mistaken for someone else's) …
    await applyStrokeChange(a, nb.pageIds[0]!, [stroke('m2')], []);
    await engineA.run(drive);
    const afterUpload = folderLists;
    await engineA.run(drive);
    expect(folderLists).toBe(afterUpload);
    // … and B notices through the changes feed and pulls it.
    await engineB.run(drive);
    expect((await loadPage(b, nb.pageIds[0]!))?.strokes.map((s) => s.id).sort()).toEqual(['m1', 'm2']);
  });
});

describe('sharing by link', () => {
  it('shares a locked notebook encrypted, opens it with the passcode, and can stop sharing', async () => {
    const { createShare, stopShare, readManifest, openLocked, listShares } = await import('../share/share');
    const { makeNotebookLock } = await import('../security/notebookLock');
    const { setNotebookSettings } = await import('../db/library');
    const { WrongPasscodeError } = await import('../share/seal');
    const a = new NoteboardDB(`sh-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Secret diary', null);
    await applyStrokeChange(a, nb.pageIds[0]!, [stroke('ink-1')], []);
    await setNotebookSettings(a, nb.id, { lock: await makeNotebookLock('river stone 9') });
    const drive = new DriveClient('test-token');

    await expect(createShare(a, drive, nb.id)).rejects.toThrow(/passcode/);
    const record = await createShare(a, drive, nb.id, { passcodes: new Map([[nb.id, 'river stone 9']]) });
    expect(record.link).toContain(`#/s/${record.manifestId}`);
    const manifestFile = files.get(record.manifestId)!;
    expect(manifestFile.appProperties.public).toBe('1');

    const manifest = await readManifest(manifestFile.data);
    const entry = manifest.notebooks[0]!;
    expect(entry.locked).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain('ink-1');
    if (!entry.locked) throw new Error('expected locked');
    await expect(openLocked(entry, 'wrong')).rejects.toBeInstanceOf(WrongPasscodeError);
    const content = await openLocked(entry, 'river stone 9');
    expect(content.pages[0]!.strokes.map((s) => s.id)).toEqual(['ink-1']);

    // Downloads are off unless allowed, and can be allowed later for the same link.
    // The passcode is not needed, as nothing was written in the notebook.
    const { updateShare } = await import('../share/share');
    expect(manifest.allowDownload).toBe(false);
    await updateShare(a, drive, record.manifestId, { allowDownload: true });
    const changed = await readManifest(files.get(record.manifestId)!.data);
    expect(changed).toEqual({ ...manifest, allowDownload: true, updatedAt: expect.any(Number) });
    expect((await listShares(a))[0]!.allowDownload).toBe(true);

    await stopShare(a, drive, record.manifestId);
    expect(files.has(record.manifestId)).toBe(false);
    expect(await listShares(a)).toEqual([]);
  });

  it('shares a folder with the folders inside it, and nothing from outside it or from the trash', async () => {
    const { createShare, readManifest } = await import('../share/share');
    const a = new NoteboardDB(`shf-${crypto.randomUUID()}`);
    const root = await createFolder(a, 'Biology', null);
    const week = await createFolder(a, 'Week 1', root.id);
    const empty = await createFolder(a, 'Week 2', root.id);
    const deep = await createFolder(a, 'Lab', week.id);
    const gone = await createFolder(a, 'Old drafts', root.id);
    const outside = await createFolder(a, 'Private', null);
    const top = await createNotebook(a, 'Overview', root.id);
    const lab = await createNotebook(a, 'Microscope', deep.id);
    await createNotebook(a, 'Thrown away', gone.id);
    await createNotebook(a, 'Diary', outside.id);
    await trashItems(a, [gone.id]);

    const record = await createShare(a, new DriveClient('test-token'), root.id);
    const manifest = await readManifest(files.get(record.manifestId)!.data);
    expect(manifest.rootId).toBe(root.id);
    expect(manifest.folders!.map((f) => [f.id, f.name, f.parentId])).toEqual([
      [week.id, 'Week 1', root.id],
      [deep.id, 'Lab', week.id],
      [empty.id, 'Week 2', root.id],
    ]);
    expect(manifest.notebooks.map((n) => [n.id, n.folderId, n.path]).sort()).toEqual(
      [
        [top.id, root.id, ''],
        [lab.id, deep.id, 'Week 1 / Lab'],
      ].sort(),
    );
    expect(JSON.stringify(manifest)).not.toMatch(/Old drafts|Thrown away|Private|Diary/);
  });
});

describe('page loading', () => {
  it('watching one page is not woken up by writes to other pages', async () => {
    const { liveQuery } = await import('dexie');
    const { addPage } = await import('../db/pages');
    const db = new NoteboardDB(`l-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Big', null);
    await addPage(db, nb.id);
    const [first, second] = (await db.items.get(nb.id))!.kind === 'notebook' ? ((await db.items.get(nb.id)) as { pageIds: string[] }).pageIds : [];
    let reads = 0;
    const sub = liveQuery(() => loadPage(db, first!)).subscribe(() => reads++);
    await vi.waitFor(() => expect(reads).toBeGreaterThan(0), 5_000);
    const before = reads;
    await applyStrokeChange(db, second!, [stroke('other-page')], []);
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(before);
    await applyStrokeChange(db, first!, [stroke('this-page')], []);
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(before + 1);
    sub.unsubscribe();
  });
});

describe('toolbar presets', () => {
  const preset = (id: string, name: string, color: string, updatedAt: number) => ({
    id,
    name,
    updatedAt,
    slots: [{ id: `${id}-pen`, kind: 'pen' as const, brush: 'fountain' as const, color, size: 2 }],
  });

  it('syncs presets and the default between devices; edits and deletions win by time', async () => {
    const { readPresets, writePresets } = await import('../ink/presets');
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await writePresets({ presets: [preset('study', 'Study', '#000', 1), preset('draw', 'Drawing', '#f00', 1)], deletedIds: [], defaultId: 'study', defaultAt: 1 }, a);
    await syncDevice(a);
    await syncDevice(b);
    expect((await readPresets(b)).presets.map((p) => p.name)).toEqual(['Drawing', 'Study']);
    expect((await readPresets(b)).defaultId).toBe('study');

    // B recolours Study and makes Drawing the default; A deletes Drawing later.
    const onB = await readPresets(b);
    await writePresets({ ...onB, presets: onB.presets.map((p) => (p.id === 'study' ? preset('study', 'Study', '#00f', 5) : p)), defaultId: 'draw', defaultAt: 5 }, b);
    await syncDevice(b);
    const onA = await readPresets(a);
    await writePresets({ ...onA, presets: onA.presets.filter((p) => p.id !== 'draw'), deletedIds: ['draw'] }, a);
    await syncDevice(a);
    await syncDevice(b);

    for (const db of [a, b]) {
      const state = await readPresets(db);
      expect(state.presets.map((p) => p.id)).toEqual(['study']);
      expect(state.presets[0]!.slots[0]!.color).toBe('#00f');
      // The chosen default was deleted: the remaining preset takes over.
      expect(state.defaultId).toBe('study');
    }
  });
});

describe('hidden notes', () => {
  const device = (name: string) => new NoteboardDB(`${name}-${crypto.randomUUID()}`);
  const allText = async (bytes: Uint8Array) => {
    // What anyone could read: the bytes themselves, and their content if they are just gzipped.
    let text = new TextDecoder('latin1').decode(bytes);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) text += await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    return text;
  };
  const readableInDrive = async () => (await Promise.all([...files.values()].map(async (f) => f.name + JSON.stringify(f.appProperties) + (await allText(f.data))))).join('\n');
  const readableOn = async (db: NoteboardDB) => {
    const out: string[] = [];
    for (const table of db.tables)
      for (const row of await table.toArray()) {
        out.push(JSON.stringify(row, (_k, v) => (v instanceof Uint8Array ? `bytes:${new TextDecoder('latin1').decode(v)}` : v)));
      }
    return out.join('\n');
  };

  /** A folder "Secret" with a notebook "Diary": ink, a picture and a recording. */
  async function secret(db: NoteboardDB) {
    const folder = await createFolder(db, 'Secret', null);
    const diary = await createNotebook(db, 'Diary', folder.id);
    await db.files.bulkPut([
      { id: 'pic', name: 'face.png', mime: 'image/png', size: 9, data: new Blob(['PICBYTES!'], { type: 'image/png' }), createdAt: 1, uploaded: 0 },
      { id: 'voice', name: 'voice.audio', mime: 'audio/mp4', size: 10, data: new Blob(['VOICEBYTES'], { type: 'audio/mp4' }), createdAt: 1, uploaded: 0 },
    ]);
    await applyStrokeChange(db, diary.pageIds[0]!, [stroke('ink-1'), { ...stroke('ink-2'), tool: 'image', image: { fileId: 'pic' } }], []);
    await db.items.put({ ...diary, recordings: [{ id: 'r', fileId: 'voice', name: 'Whisper', createdAt: 1, durationMs: 5 }] });
    return { folder, diary, page: diary.pageIds[0]! };
  }
  const SECRETS = /Secret|Diary|PICBYTES|VOICEBYTES|face\.png|Whisper|ink-1/;

  it('move out of the library with everything in them, and come back complete', async () => {
    const db = device('a');
    const { folder } = await secret(db);
    const keys = await createSpace(db, 'open sesame');
    await hideInto(db, keys, [folder.id]);

    expect(await readableOn(db)).not.toMatch(SECRETS);
    expect((await db.items.toArray()).filter((i) => !i.deleted)).toHaveLength(0);
    await expect(unlockKeys(db, 'open sesam')).rejects.toThrow('Wrong passcode');

    const session = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    const items = (await session.db.items.toArray()).filter((i) => !i.deleted);
    expect(items.map((i) => i.name).sort()).toEqual(['Diary', 'Secret']);
    expect((await session.db.files.toArray()).length).toBe(2);

    await unhideInto(session.db, db, [folder.id]);
    await session.end();
    const back = (await db.items.toArray()).filter((i) => !i.deleted);
    const diary = back.find((i) => i.name === 'Diary') as Notebook;
    expect(back.find((i) => i.id === diary.parentId)?.name).toBe('Secret');
    const page = (await loadPage(db, diary.pageIds[0]!))!;
    expect(page.strokes).toHaveLength(2);
    const picture = await db.files.get(page.strokes.find((s) => s.image)!.image!.fileId);
    expect(await picture!.data.text()).toBe('PICBYTES!');
    expect(await (await db.files.get(diary.recordings![0]!.fileId))!.data.text()).toBe('VOICEBYTES');
    // And nothing is left in the hidden space.
    const again = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    expect((await again.db.items.toArray()).filter((i) => !i.deleted)).toHaveLength(0);
    await again.end();
  });

  it('save every change at once, encrypted: an app killed while they are open loses nothing', async () => {
    const db = device('a');
    const { folder, page } = await secret(db);
    await hideInto(db, await createSpace(db, 'open sesame'), [folder.id]);
    const session = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    const before = (await db.vault.get(page))!.v;
    await applyStrokeChange(session.db, page, [stroke('ink-3')], ['ink-1']);
    await createNotebook(session.db, 'Diary two', null);
    // Not ended: as if the iPad closed the app.
    await vi.waitFor(async () => expect((await db.vault.get(page))!.v).toBeGreaterThan(before));
    await session.flush();
    expect(await readableOn(db)).not.toMatch(SECRETS);

    const next = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    expect((await loadPage(next.db, page))!.strokes.map((s) => s.id).sort()).toEqual(['ink-2', 'ink-3']);
    expect((await next.db.items.toArray()).map((i) => i.name)).toContain('Diary two');
    await next.end();
    await session.end();
  });

  it('leave nothing readable in Drive or on the other device, and open there too', async () => {
    const a = device('a');
    const b = device('b');
    const { folder, page } = await secret(a);
    const open = await createNotebook(a, 'Shopping', null);
    await syncDevice(a);
    await syncDevice(b);
    expect(await readableInDrive()).toMatch(SECRETS);
    expect(await b.files.count()).toBe(2);

    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    await syncDevice(a);
    expect(await readableInDrive()).not.toMatch(SECRETS);
    expect([...files.values()].filter((f) => f.trashed)).toHaveLength(0);
    await syncDevice(b);
    expect(await readableOn(b)).not.toMatch(SECRETS);
    expect(await b.files.count()).toBe(0);
    expect((await b.items.toArray()).filter((i) => !i.deleted).map((i) => i.id)).toEqual([open.id]);

    const session = await HiddenSession.start(b, await unlockKeys(b, 'open sesame'));
    expect((await loadPage(session.db, page))!.strokes).toHaveLength(2);
    await session.end();
    // Nothing comes back with later syncs.
    await syncDevice(a);
    await syncDevice(b);
    expect(await readableInDrive()).not.toMatch(SECRETS);
  });

  it('written on two devices offline: both inks are kept', async () => {
    const a = device('a');
    const b = device('b');
    const { folder, page } = await secret(a);
    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    await syncDevice(a);
    await syncDevice(b);
    const write = async (db: NoteboardDB, id: string, name: string) => {
      const s = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
      await applyStrokeChange(s.db, page, [stroke(id)], []);
      await createNotebook(s.db, name, null);
      await s.end();
    };
    await write(a, 'from-a', 'A notes');
    await write(b, 'from-b', 'B notes');
    await syncDevice(a);
    await syncDevice(b); // conflict: B may not overwrite what A wrote
    expect((await b.vault.get(page))!.incoming).toHaveLength(1);
    const merged = await HiddenSession.start(b, await unlockKeys(b, 'open sesame'));
    await merged.end();
    await syncDevice(b);
    await syncDevice(a);
    for (const db of [a, b]) {
      const s = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
      expect((await loadPage(s.db, page))!.strokes.map((x) => x.id)).toEqual(expect.arrayContaining(['from-a', 'from-b', 'ink-1']));
      expect((await s.db.items.toArray()).map((i) => i.name)).toEqual(expect.arrayContaining(['A notes', 'B notes', 'Diary']));
      await s.end();
    }
  });

  it('merge changes that arrive while they are open', async () => {
    const a = device('a');
    const b = device('b');
    const { folder, page } = await secret(a);
    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    await syncDevice(a);
    await syncDevice(b);
    const onB = await HiddenSession.start(b, await unlockKeys(b, 'open sesame'));
    const onA = await HiddenSession.start(a, await unlockKeys(a, 'open sesame'));
    await applyStrokeChange(onA.db, page, [stroke('from-a')], []);
    await onA.end();
    await syncDevice(a);
    const pulled = syncDevice(b);
    await applyStrokeChange(onB.db, page, [stroke('from-b')], []);
    await pulled;
    await vi.waitFor(async () => expect((await loadPage(onB.db, page))!.strokes.map((s) => s.id)).toEqual(expect.arrayContaining(['from-a', 'from-b'])));
    await onB.end();
    const again = await HiddenSession.start(b, await unlockKeys(b, 'open sesame'));
    expect((await loadPage(again.db, page))!.strokes.map((s) => s.id)).toEqual(expect.arrayContaining(['from-a', 'from-b', 'ink-1']));
    await again.end();
  });

  it('keep ink another device had not synced when the notebook was hidden', async () => {
    const a = device('a');
    const b = device('b');
    const c = device('c');
    const { folder, page } = await secret(a);
    await syncDevice(a);
    await syncDevice(b);
    await syncDevice(c);
    await applyStrokeChange(b, page, [stroke('b-offline')], []); // never synced before the hiding
    await applyStrokeChange(c, page, [stroke('c-synced')], []); // synced, but not seen by A
    await syncDevice(c);
    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    await syncDevice(a);
    await syncDevice(b);
    await syncDevice(a);
    const rescued = (await a.items.toArray()).filter((i) => !i.deleted && i.name === 'Unsynced notes') as Notebook[];
    expect(rescued).toHaveLength(2);
    for (const n of rescued) expect((await loadPage(a, n.pageIds[0]!))!.strokes.length).toBe(3);
  });

  it('change passcode everywhere; the old one stops working', async () => {
    const a = device('a');
    const b = device('b');
    const { folder, page } = await secret(a);
    const keys = await createSpace(a, 'open sesame');
    await hideInto(a, keys, [folder.id]);
    await syncDevice(a);
    await syncDevice(b);
    await rewrapKeys(a, keys, 'a new passcode');
    await syncDevice(a);
    await syncDevice(b);
    await expect(unlockKeys(b, 'open sesame')).rejects.toThrow();
    const s = await HiddenSession.start(b, await unlockKeys(b, 'a new passcode'));
    expect((await loadPage(s.db, page))!.strokes).toHaveLength(2);
    await s.end();
  });

  it('two devices that each set up a hidden space keep both', async () => {
    const a = device('a');
    const b = device('b');
    const onA = await createNotebook(a, 'Of A', null);
    const onB = await createNotebook(b, 'Of B', null);
    await hideInto(a, await createSpace(a, 'same passcode'), [onA.id]);
    await hideInto(b, await createSpace(b, 'same passcode'), [onB.id]);
    for (const db of [a, b, a, b]) await syncDevice(db);
    for (const db of [a, b]) {
      const s = await HiddenSession.start(db, await unlockKeys(db, 'same passcode'));
      expect((await s.db.items.toArray()).filter((i) => !i.deleted).map((i) => i.name).sort()).toEqual(['Of A', 'Of B']);
      await s.end();
    }
  });

  it('go back into the folder they were in', async () => {
    const db = device('a');
    const school = await createFolder(db, 'School', null);
    const physics = await createFolder(db, 'Physics', school.id);
    const exams = await createFolder(db, 'Exams', physics.id);
    await createNotebook(db, 'Paper', exams.id);
    const keys = await createSpace(db, 'open sesame');
    const open = async () => HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    const visible = async (from: NoteboardDB, name: string) => (await from.items.toArray()).find((i) => !i.deleted && i.name === name);
    const unhide = async (name: string) => {
      const session = await open(); // opened anew each time: the place must have been saved
      await unhideInto(session.db, db, [(await visible(session.db, name))!.id]);
      await session.end();
    };
    const folderOf = async (name: string) => {
      const item = (await visible(db, name))!;
      expect(item).not.toHaveProperty('hiddenFrom');
      return item.parentId && (await db.items.get(item.parentId))!.name;
    };

    await hideInto(db, keys, [exams.id]);
    expect(JSON.stringify(await db.items.get(exams.id))).not.toContain(physics.id); // the tombstone does not tell
    await unhide('Exams');
    expect([await folderOf('Exams'), await folderOf('Paper')]).toEqual(['Physics', 'Exams']);

    // One notebook of a hidden folder: next to where that folder was.
    await hideInto(db, keys, [(await visible(db, 'Exams'))!.id]);
    await unhide('Paper');
    expect(await folderOf('Paper')).toBe('Physics');

    // The folder around it was hidden as well, and came back first (with a new id).
    await hideInto(db, keys, [physics.id]);
    await unhide('Physics');
    await unhide('Exams');
    expect([await folderOf('Physics'), await folderOf('Exams')]).toEqual(['School', 'Physics']);

    // Its folder is in the trash meanwhile: the nearest one above it, never out of sight.
    await hideInto(db, keys, [(await visible(db, 'Exams'))!.id]);
    await db.items.update((await visible(db, 'Physics'))!.id, { trashedAt: Date.now() });
    await unhide('Exams');
    expect(await folderOf('Exams')).toBe('School');
  });

  it('a file also used by a normal notebook stays there', async () => {
    const a = device('a');
    const { folder } = await secret(a);
    const other = await createNotebook(a, 'Album', null);
    await applyStrokeChange(a, other.pageIds[0]!, [{ ...stroke('album-pic'), tool: 'image', image: { fileId: 'pic' } }], []);
    await syncDevice(a);
    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    await syncDevice(a);
    expect((await a.files.toCollection().primaryKeys())).toEqual(['pic']);
    expect([...files.values()].some((f) => f.appProperties.fileId === 'pic')).toBe(true);
    expect([...files.values()].some((f) => f.appProperties.fileId === 'voice')).toBe(false);
  });

  it('nothing readable leaves Drive before the encrypted copy is there', async () => {
    const a = device('a');
    const { folder, page } = await secret(a);
    await syncDevice(a);
    await hideInto(a, await createSpace(a, 'open sesame'), [folder.id]);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (init.body instanceof Blob && new URL(String(input)).pathname.includes('/upload/')) return new Response('full', { status: 400 });
      return fakeFetch(input, init);
    });
    await expect(syncDevice(a)).rejects.toThrow();
    expect([...files.values()].some((f) => f.name === `page_${page}.json` && !f.trashed)).toBe(true);
    vi.stubGlobal('fetch', fakeFetch);
    await syncDevice(a);
    expect(await readableInDrive()).not.toMatch(SECRETS);
  });
});

/** Signs this device in with another Google account, which has a Drive of its own. */
async function switchAccount(email: string): Promise<{ files: Map<string, FakeFile>; changeLog: string[] }> {
  const old = { files, changeLog };
  files = new Map();
  changeLog = [];
  account = email;
  localStorage.setItem('noteboard.google.token', JSON.stringify({ accessToken: `token-${email}`, expiresAt: Date.now() + 3_600_000 }));
  return old;
}

describe('another Google account', () => {
  it('asks first, then uploads every note there without error 404', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Physics', null);
    await applyStrokeChange(db, nb.pageIds[0]!, [stroke('s1')], []);
    await db.files.put({ id: 'pdf1', name: 'x.pdf', mime: 'application/pdf', size: 1, data: new Blob(['x']), createdAt: 1, uploaded: 0 });
    const engine = new SyncEngine(db);
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');

    const old = await switchAccount('b@example.com');
    await engine.syncNow();
    expect(engine.current).toEqual({ state: 'account-changed', email: 'b@example.com', previous: 'a@example.com' });
    expect(files.size).toBe(0); // nothing sent unasked

    await engine.useThisAccount();
    expect(engine.current.state).toBe('idle');
    expect(old.files.size).toBe(4); // folder, library, page, PDF: untouched
    expect(files.size).toBe(4);

    const other = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await syncDevice(other);
    expect((await loadPage(other, nb.pageIds[0]!))?.strokes.map((s) => s.id)).toEqual(['s1']);
    expect(await other.files.get('pdf1')).toBeTruthy();
  });

  it('repairs a device that switched accounts before accounts were remembered', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    await db.meta.delete('driveAccount');
    await switchAccount('b@example.com');
    await engine.syncNow();
    expect(engine.current).toMatchObject({ state: 'account-changed', previous: null });
    await engine.useThisAccount();
    expect(engine.current.state).toBe('idle');
    expect([...files.values()].some((f) => f.name.startsWith('page_'))).toBe(true);
  });

  it('kept separate: each account has its own notes, and they come back unasked', async () => {
    const first = new NoteboardDB(activeLibrary());
    const nb = await createNotebook(first, 'Physics', null);
    const open = () => new SyncEngine(new NoteboardDB(activeLibrary()), hasOwnLibrary);
    let engine = open();
    await engine.syncNow();
    // One line that is nowhere else yet.
    await applyStrokeChange(first, nb.pageIds[0]!, [stroke('late')], []);
    expect(await whereNotesAre(first)).toMatchObject({ safe: 0, waiting: 1 });

    const driveA = await switchAccount('b@example.com');
    await engine.syncNow();
    expect(engine.current.state).toBe('account-changed');
    // "Keep separate" (what AccountDialogs does before it restarts the app).
    const move = async (to: string, from: string) => {
      const name = libraryFor(to);
      await new NoteboardDB(name).setMeta('driveAccount', to);
      setActiveLibrary(name, to, from);
    };
    await move('b@example.com', 'a@example.com');
    engine = open();
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
    const second = new NoteboardDB(activeLibrary());
    expect(second.name).not.toBe(first.name);
    expect(await second.items.count()).toBe(0);
    await createNotebook(second, 'Biology', null);
    await engine.syncNow();
    expect([...files.values()].filter((f) => f.name.startsWith('page_'))).toHaveLength(1);

    // Back to the first account: no question, its own notes, and the late line goes up.
    const driveB = await switchAccount('a@example.com');
    files = driveA.files;
    changeLog = driveA.changeLog;
    await engine.syncNow();
    expect(engine.current).toEqual({ state: 'account-changed', email: 'a@example.com', previous: 'b@example.com', kept: true });
    await move('a@example.com', 'b@example.com');
    expect(activeLibrary()).toBe(first.name);
    engine = open();
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
    expect((await first.items.toArray()).map((i) => i.name)).toEqual(['Physics']);
    expect(await whereNotesAre(first)).toEqual({ safe: 1, waiting: 0, localOnly: 0, changes: false });
    expect(driveB.files.size).toBe(3); // folder, library, page: untouched
    expect(allLibraries()).toHaveLength(2);

    // Adding the notes to a third account gives the open library to it.
    claimLibrary('c@example.com');
    expect(hasOwnLibrary('c@example.com')).toBe(false);
    expect(libraryFor('a@example.com')).not.toBe(first.name);
  });

  it('a backup holds everything, also files and hidden notes, and can be restored', async () => {
    const a = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Physics', null);
    const secret = await createNotebook(a, 'Diary', null);
    await applyStrokeChange(a, nb.pageIds[0]!, [stroke('s1')], []);
    await applyStrokeChange(a, secret.pageIds[0]!, [stroke('s2')], []);
    const bytes = new Uint8Array([10, 0, 255, 10, 13]); // line breaks inside a file do no harm
    await a.files.put({ id: 'pdf1', name: 'x.pdf', mime: 'application/pdf', size: 5, data: new Blob([bytes]), createdAt: 1, uploaded: 1 });
    await hideInto(a, await createSpace(a, 'open sesame'), [secret.id]);
    const backup = await exportBackup(a);
    expect(new TextDecoder('latin1').decode(await backup.arrayBuffer())).not.toContain('Diary');

    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    for (let i = 0; i < 2; i++) await importBackup(b, backup); // twice changes nothing more
    expect((await loadPage(b, nb.pageIds[0]!))?.strokes.map((s) => s.id)).toEqual(['s1']);
    const file = (await b.files.get('pdf1'))!;
    expect([new Uint8Array(await file.data.arrayBuffer()), file.mime, file.uploaded]).toEqual([bytes, 'application/pdf', 0]);
    const session = await HiddenSession.start(b, await unlockKeys(b, 'open sesame'));
    expect((await session.db.items.toArray()).map((i) => i.name)).toEqual(['Diary']);
    await session.end();

    await expect(importBackup(b, backup.slice(0, backup.size - 3))).rejects.toThrow('not complete');
    // A backup from before files were included.
    const old = new Blob([JSON.stringify({ app: 'noteboard', format: 1, exportedAt: '', items: [nb], pages: [await loadPage(a, nb.pageIds[0]!)] })]);
    const c = new NoteboardDB(`c-${crypto.randomUUID()}`);
    expect(await importBackup(c, old)).toBe(1);
    expect((await loadPage(c, nb.pageIds[0]!))?.strokes).toHaveLength(1);
  });

  it('a device without notes just switches', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    await switchAccount('b@example.com');
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
  });

  it('signing in again with the same account uploads nothing again', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    const before = changeLog.length;
    localStorage.setItem('noteboard.google.token', JSON.stringify({ accessToken: 'newer', expiresAt: Date.now() + 3_600_000 }));
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
    expect(changeLog.length).toBe(before);
  });

  it('makes the Noteboard folder again, with every note, when it was deleted in Drive', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    for (const id of [...files.keys()]) {
      files.delete(id);
      changeLog.push(id);
    }
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
    expect([...files.values()].some((f) => f.appProperties.notebookId === nb.id)).toBe(true);
  });
});

describe('syncing comes to an end', () => {
  const states = (engine: SyncEngine) => {
    const seen: string[] = [];
    engine.subscribe((s) => seen.push(s.state));
    seen.length = 0;
    return seen;
  };

  it('the temporary documents of handwriting search do not start a full sync', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    changeLog.push('temporary-document'); // made and deleted: the feed reports it as removed
    const seen = states(engine);
    folderLists = 0;
    await engine.syncNow();
    expect(folderLists).toBe(0);
    expect(seen).not.toContain('syncing');
  });

  it('pages kept on this iPad only do not count as waiting', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Diary', null);
    await setLocalOnly(db, nb.id, true);
    await applyStrokeChange(db, nb.pageIds[0]!, [stroke('s1')], []);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    await engine.syncNow();
    const seen = states(engine);
    await engine.syncNow();
    expect(seen).not.toContain('syncing');
  });

  it('an edit is uploaded without listing the whole folder again', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    await engine.syncNow();
    folderLists = 0;
    await applyStrokeChange(db, nb.pageIds[0]!, [stroke('s1')], []);
    await engine.syncNow();
    expect(folderLists).toBe(0);
    const other = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await syncDevice(other);
    expect((await loadPage(other, nb.pageIds[0]!))?.strokes.length).toBe(1);
    // And what the other device writes arrives here through the changes feed alone.
    await applyStrokeChange(other, nb.pageIds[0]!, [stroke('s2')], []);
    await syncDevice(other);
    folderLists = 0;
    await engine.syncNow();
    expect(folderLists).toBe(0);
    expect((await loadPage(db, nb.pageIds[0]!))?.strokes.length).toBe(2);
  });

  it('gives up on a request that is never answered, and recovers', async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    await createNotebook(db, 'Physics', null);
    const engine = new SyncEngine(db);
    vi.stubGlobal('fetch', (_: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const running = engine.syncNow();
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    await running;
    expect(engine.current.state).toBe('error');
    vi.stubGlobal('fetch', fakeFetch);
    await engine.syncNow();
    expect(engine.current.state).toBe('idle');
  });
});

describe('giving back the space of deleted things', () => {
  const DAY = 86_400_000;
  const picture = (id: string, fileId: string): Stroke => ({
    id, tool: 'image', color: '#000000', size: 0, hasPressure: false, createdAt: 2,
    points: [10, 10, 0, 110, 10, 0, 110, 60, 0, 10, 60, 0], image: { fileId },
  });
  const file = (id: string) => ({
    id, name: id, mime: 'image/jpeg', size: 1000, data: new Blob([new Uint8Array(1000)], { type: 'image/jpeg' }), createdAt: 1, uploaded: 0 as const,
  });
  const inDrive = (name: string) => [...files.values()].filter((f) => !f.trashed && f.name.startsWith(name)).length;
  /** The daily clean-up `days` from now. */
  const syncLater = async (db: NoteboardDB, days: number) => {
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real + days * DAY);
    try {
      await syncDevice(db);
    } finally {
      spy.mockRestore();
    }
  };
  const open = (db: NoteboardDB) => {
    const engine = new SyncEngine(db);
    engine.setPaused(true); // no syncing by itself during the test
    return engine;
  };
  /** Physics: a picture on page 1, a second page with a picture of its own, a recording. */
  const physics = async () => {
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const { addPage } = await import('../db/pages');
    const nb = await createNotebook(db, 'Physics', null);
    const second = (await addPage(db, nb.id))!.id;
    await db.files.bulkPut([file('photo'), file('second'), file('voice')]);
    await applyStrokeChange(db, nb.pageIds[0]!, [stroke(`ink-${nb.id}`), picture(`p1-${nb.id}`, 'photo')], []);
    await applyStrokeChange(db, second, [picture(`p2-${nb.id}`, 'second')], []);
    await db.items.update(nb.id, { recordings: [{ id: 'r', fileId: 'voice', name: 'x', createdAt: 1, durationMs: 5 }] } as Partial<Notebook>);
    await syncDevice(db);
    expect(inDrive('file_')).toBe(3);
    return { db, nb, first: nb.pageIds[0]!, second };
  };

  it('keeps everything that is in use or in the trash, however long', async () => {
    const { db, nb } = await physics();
    await syncLater(db, 40);
    await syncLater(db, 80);
    await trashItems(db, [nb.id]);
    await syncLater(db, 120);
    await syncLater(db, 200);
    expect(inDrive('file_')).toBe(3);
    expect(inDrive('page_')).toBe(2);
    expect(await db.files.count()).toBe(3);
  });

  it('removes the files of a deleted notebook after 30 days, not before', async () => {
    const { purgeItems } = await import('../db/library');
    const { db, nb } = await physics();
    await purgeItems(db, [nb.id]);
    await syncLater(db, 2);
    await syncLater(db, 20);
    expect(inDrive('file_')).toBe(3);
    await syncLater(db, 33);
    expect(inDrive('file_')).toBe(0);
    expect(await db.files.count()).toBe(0);
    await syncLater(db, 35);
    expect(inDrive('file_')).toBe(0);
  });

  it('a deleted page, picture and recording go, the rest stays', async () => {
    const { deletePage } = await import('../db/pages');
    const { deleteRecording } = await import('../db/library');
    const { db, nb, first, second } = await physics();
    await deletePage(db, nb.id, second);
    await deleteRecording(db, nb.id, 'r');
    await syncLater(db, 2);
    await syncLater(db, 33);
    expect([inDrive(`page_${first}`), inDrive(`page_${second}`)]).toEqual([1, 0]);
    expect([inDrive('file_photo'), inDrive('file_second'), inDrive('file_voice')]).toEqual([1, 0, 0]);
    expect((await loadPage(db, first))!.strokes).toHaveLength(2);
    expect(await db.pages.count()).toBe(1);
    await applyStrokeChange(db, first, [], [`p1-${nb.id}`]);
    await syncLater(db, 35);
    await syncLater(db, 66);
    expect(inDrive('file_')).toBe(0);
    expect((await loadPage(db, first))!.strokes).toHaveLength(1);
  });

  it('a picture that is used again within the 30 days stays', async () => {
    const { db, nb, first } = await physics();
    await applyStrokeChange(db, first, [], [`p1-${nb.id}`]);
    await syncLater(db, 2);
    await applyStrokeChange(db, first, [picture('undone', 'photo')], []);
    await syncLater(db, 33);
    expect(inDrive('file_photo')).toBe(1);
    // The 30 days start again when it is deleted again.
    await applyStrokeChange(db, first, [], ['undone']);
    await syncLater(db, 35);
    await syncLater(db, 40);
    expect(inDrive('file_photo')).toBe(1);
  });

  it('a file used by another notebook, or only on the clipboard, stays', async () => {
    const { purgeItems } = await import('../db/library');
    const { db, nb } = await physics();
    const other = await createNotebook(db, 'Copy', null);
    await applyStrokeChange(db, other.pageIds[0]!, [picture('copy', 'photo')], []);
    await purgeItems(db, [nb.id]);
    const engine = open(db);
    engine.keepFiles(() => ['second']);
    for (const f of files.values()) f.modifiedTime = new Date(1).toISOString();
    await engine.freeSpace(false);
    expect([inDrive('file_photo'), inDrive('file_second'), inDrive('file_voice')]).toEqual([1, 1, 0]);
  });

  it('"Free up space" counts first, then removes at once, also from the Drive trash', async () => {
    const { purgeItems } = await import('../db/library');
    const { db, nb } = await physics();
    const other = await createNotebook(db, 'Chemistry', null);
    await applyStrokeChange(db, other.pageIds[0]!, [stroke('chem')], []);
    await purgeItems(db, [nb.id]);
    const engine = open(db);
    const found = await engine.freeSpace(true);
    expect(found).toMatchObject({ files: 3, pages: 2, deviceBytes: 3000 });
    expect(found.driveBytes).toBeGreaterThan(3000);
    expect(inDrive('file_')).toBe(3);
    expect(await engine.freeSpace(false)).toMatchObject({ files: 3, pages: 2, driveBytes: found.driveBytes });
    expect([...files.values()].filter((f) => f.name.startsWith('file_') || f.trashed)).toEqual([]);
    expect(await engine.freeSpace(true)).toMatchObject({ files: 0, pages: 0, driveBytes: 0 });
    expect((await loadPage(db, other.pageIds[0]!))!.strokes).toHaveLength(1);
    await syncDevice(db);
    expect(inDrive('page_')).toBe(1);
  });

  it('another device that still used the file offline gives it back', async () => {
    const { db: a, nb, first } = await physics();
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await syncDevice(b);
    // On B, offline: the picture is copied to a new notebook. On A it is deleted and cleaned up.
    const mine = await createNotebook(b, 'Mine', null);
    await applyStrokeChange(b, mine.pageIds[0]!, [picture('on-b', 'photo')], []);
    await applyStrokeChange(a, first, [], [`p1-${nb.id}`]);
    const engine = open(a);
    await engine.freeSpace(false);
    expect(inDrive('file_photo')).toBe(0);
    await syncDevice(b);
    await syncDevice(b);
    expect(inDrive('file_photo')).toBe(1);
    await syncDevice(a);
    expect(await a.files.get('photo')).toBeTruthy();
    expect((await loadPage(a, mine.pageIds[0]!))!.strokes).toHaveLength(1);
    // And it comes to rest: no second copy.
    await syncLater(b, 2);
    await syncLater(a, 2);
    expect(inDrive('file_photo')).toBe(1);
  });

  it('a file just uploaded by another device, whose page is still on its way, stays', async () => {
    const { db } = await physics();
    const root = [...files.values()].find((f) => f.appProperties.noteboardRoot)!;
    files.set('x', { id: 'x', name: 'file_fresh.pdf', parents: [root.id], mimeType: 'application/pdf', appProperties: { kind: 'file', fileId: 'fresh' }, data: new Uint8Array(5), modifiedTime: new Date().toISOString(), trashed: false });
    await open(db).freeSpace(false);
    expect(inDrive('file_fresh')).toBe(1);
  });

  it('without Google Drive, this device is tidied as well', async () => {
    const { cleanUpOffline } = await import('./cleanup');
    const { purgeItems } = await import('../db/library');
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'N', null);
    await db.files.bulkPut([file('photo'), file('kept')]);
    const other = await createNotebook(db, 'M', null);
    await applyStrokeChange(db, nb.pageIds[0]!, [picture('a1', 'photo')], []);
    await applyStrokeChange(db, other.pageIds[0]!, [picture('a2', 'kept')], []);
    await purgeItems(db, [nb.id]);
    await cleanUpOffline(db);
    expect(await db.files.count()).toBe(2);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * DAY);
    await cleanUpOffline(db);
    spy.mockRestore();
    expect(await db.files.toCollection().primaryKeys()).toEqual(['kept']);
  });

  it('deleting a shared notebook stops its link, also one made on another device', async () => {
    const { createShare, listShares } = await import('../share/share');
    const { purgeItems } = await import('../db/library');
    const { db: a, nb } = await physics();
    const other = await createNotebook(a, 'Still shared', null);
    await syncDevice(a);
    const drive = new DriveClient('test-token');
    await createShare(a, drive, nb.id);
    // As made by an older version: nothing on the copies says what they belong to.
    for (const f of files.values()) delete f.appProperties.of;
    await createShare(a, drive, nb.id);
    const kept = await createShare(a, drive, other.id);
    const b = new NoteboardDB(`b-${crypto.randomUUID()}`);
    await syncDevice(b);
    await trashItems(b, [nb.id]);
    await syncDevice(b);
    expect(inDrive('share_')).toBe(3);
    await purgeItems(b, [nb.id]);
    await syncDevice(b);
    expect([...files.values()].filter((f) => f.appProperties.kind === 'share').map((f) => f.id)).toEqual([kept.manifestId]);
    await syncDevice(a);
    expect((await listShares(a)).map((s) => s.itemId)).toEqual([other.id]);
  });
});

describe('encrypting in the background', () => {
  const picture = (id: string, fileId: string): Stroke => ({
    id, tool: 'image', color: '#000000', size: 0, hasPressure: false, createdAt: 2,
    points: [10, 10, 0, 110, 10, 0, 110, 60, 0, 10, 60, 0], image: { fileId },
  });
  const file = (id: string) => ({
    id, name: id, mime: 'image/jpeg', size: 3, data: new Blob([new Uint8Array(3)], { type: 'image/jpeg' }), createdAt: 1, uploaded: 0 as const,
  });
  const quiet = (db: NoteboardDB) => {
    const engine = new SyncEngine(db);
    engine.setPaused(true);
    return engine;
  };
  const library = async (pages: number) => {
    const { addPage } = await import('../db/pages');
    const db = new NoteboardDB(`a-${crypto.randomUUID()}`);
    const nb = await createNotebook(db, 'Secret', null);
    for (let i = 1; i < pages; i++) await addPage(db, nb.id);
    const ids = ((await db.items.get(nb.id)) as Notebook).pageIds;
    for (const id of ids) await applyStrokeChange(db, id, [stroke(`ink-${id}`)], []);
    return { db, nb, ids };
  };
  const readable = () => [...files.values()].filter((f) => /^(page|file)_/.test(f.name) && !f.trashed).length;

  it('ink written and pictures placed while it runs are encrypted too', async () => {
    const { db, nb, ids } = await library(6);
    const keys = await createSpace(db, 'open sesame');
    const steps: number[] = [];
    await hideInto(db, keys, [nb.id], {
      onProgress: (done) => void steps.push(done),
      alone: async (work) => {
        // Everything was encrypted ahead; now two pages change before the last part.
        await db.files.put(file('late'));
        await applyStrokeChange(db, ids[0]!, [stroke('late-ink')], []);
        await applyStrokeChange(db, ids[3]!, [picture('late-picture', 'late')], [`ink-${ids[3]}`]);
        return work();
      },
    });
    expect(steps.at(-1)).toBe(6);
    expect(await db.pages.count()).toBe(0);
    expect(await db.files.count()).toBe(0);
    const session = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    expect((await loadPage(session.db, ids[0]!))!.strokes.map((s) => s.id)).toContain('late-ink');
    expect((await loadPage(session.db, ids[3]!))!.strokes.map((s) => s.id)).toEqual(['late-picture']);
    expect(await session.db.files.get('late')).toBeTruthy();
    await session.end();
  });

  it('never uploads the readable pages and files of what is being encrypted, nor waits for other uploads', async () => {
    const { db, nb } = await library(5);
    await db.files.put(file('photo'));
    await applyStrokeChange(db, nb.pageIds[0]!, [picture('p', 'photo')], []);
    const other = await createNotebook(db, 'Open', null);
    await applyStrokeChange(db, other.pageIds[0]!, [stroke('o')], []);
    const engine = quiet(db);
    const keys = await createSpace(db, 'open sesame');
    const release = engine.hold([nb.id]);
    await engine.syncNow(true);
    expect(readable()).toBe(1); // only the page of the other notebook
    await applyStrokeChange(db, other.pageIds[0]!, [stroke('o2')], []);
    let during = -1;
    await hideInto(db, keys, [nb.id], {
      alone: (work) =>
        engine.afterPull(() => {
          during = [...files.values()].filter((f) => f.name.startsWith('data_')).length;
          return work();
        }),
    });
    release();
    expect(during).toBeLessThanOrEqual(1); // at most the key
    await engine.syncNow(true);
    await engine.syncNow(true);
    expect(readable()).toBe(1);
    expect([...files.values()].filter((f) => f.name.startsWith('data_')).length).toBe(5 + 1 + 2);
    expect(await whereNotesAre(db)).toMatchObject({ waiting: 0, changes: false });
  });

  it('readable ink left behind when the app was closed is erased at the next launch', async () => {
    const { removeHiddenInk } = await import('../hidden/transfer');
    const { db, nb } = await library(5);
    let turns = 0;
    await hideInto(db, await createSpace(db, 'open sesame'), [nb.id], {
      // Closed while the ink was being erased.
      pause: async () => {
        if ((await db.pages.count()) === 0 && ++turns > 1) throw new Error('closed');
      },
    });
    expect(await db.strokes.count()).toBe(3);
    await removeHiddenInk(db);
    expect(await db.strokes.count()).toBe(0);
    const session = await HiddenSession.start(db, await unlockKeys(db, 'open sesame'));
    expect(await session.db.strokes.count()).toBe(5);
    await session.end();
  });

  it('a link made while it runs stops the hiding, and nothing is lost', async () => {
    const { db, nb, ids } = await library(2);
    const keys = await createSpace(db, 'open sesame');
    await expect(
      hideInto(db, keys, [nb.id], {
        alone: async (work) => {
          await db.setMeta('shares', [{ itemId: nb.id, name: 'Secret' }]);
          return work();
        },
      }),
    ).rejects.toThrow('view-only link');
    expect((await loadPage(db, ids[0]!))!.strokes).toHaveLength(1);
    expect((await db.items.get(nb.id))!.deleted).toBe(false);
  });

  it('encrypted pages go up several at a time, and readable copies go away the same way', async () => {
    const { db, nb } = await library(40);
    await syncDevice(db);
    expect(readable()).toBe(40);
    await hideInto(db, await createSpace(db, 'open sesame'), [nb.id]);
    let active = 0;
    let most = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return fakeFetch(input, init);
    });
    await syncDevice(db);
    expect(most).toBe(6);
    expect(readable()).toBe(0);
    expect([...files.values()].filter((f) => f.name.startsWith('data_')).length).toBe(42);
  });

  it('"Free up space" removes only what its size was shown for', async () => {
    const { purgeItems } = await import('../db/library');
    const { db, nb } = await library(2);
    const other = await createNotebook(db, 'Other', null);
    await db.files.bulkPut([file('one'), file('two')]);
    await applyStrokeChange(db, nb.pageIds[0]!, [picture('p1', 'one')], []);
    await applyStrokeChange(db, other.pageIds[0]!, [picture('p2', 'two')], []);
    await syncDevice(db);
    for (const f of files.values()) f.modifiedTime = new Date(1).toISOString();
    await purgeItems(db, [nb.id]);
    const engine = quiet(db);
    const found = await engine.freeSpace(true);
    expect(found).toMatchObject({ files: 1, pages: 2 });
    // Meanwhile a picture is deleted in an open notebook (and can be brought back with undo).
    await applyStrokeChange(db, other.pageIds[0]!, [], ['p2']);
    const steps: string[] = [];
    await engine.freeSpace(false, { only: new Set(found.keys), onProgress: (d, t) => void steps.push(`${d}/${t}`) });
    expect(steps.at(-1)).toBe('3/3');
    expect(await db.files.toCollection().primaryKeys()).toEqual(['two']);
    expect([...files.values()].some((f) => f.name.startsWith('file_two'))).toBe(true);
  });
});

describe('PDFs from the "Add to Noteboard" shortcut', () => {
  const uuid = '11111111-2222-4333-8444-555555555555';
  const put = (name: string, rootId: string, content = 'PDF') => {
    const f: FakeFile = { id: crypto.randomUUID(), name, parents: [rootId], mimeType: 'application/pdf', appProperties: { kind: 'shared' }, data: new TextEncoder().encode(content), modifiedTime: stamp(), trashed: false };
    files.set(f.id, f);
    changeLog.push(f.id);
    return f;
  };
  const device = async () => {
    const db = new NoteboardDB(`in-${crypto.randomUUID()}`);
    const engine = new SyncEngine(db);
    const notices: string[] = [];
    let reads = 0;
    engine.notify = (n) => notices.push(n.text);
    engine.readPdf = async (data, fileId) => {
      reads++;
      if ((await data.text()) === 'BAD') return null;
      if ((await data.text()) === 'LATER') throw new Error('no connection');
      return [0, 1].map((pageIndex) => ({ width: 600, height: 800, background: { kind: 'pdf' as const, fileId, pageIndex } }));
    };
    const run = () => (engine as unknown as { run(d: DriveClient): Promise<void> }).run(new DriveClient('test-token'));
    await run();
    return { db, run, notices, reads: () => reads, root: (await db.getMeta<string>('driveRootId'))! };
  };
  const live = async (db: NoteboardDB) => (await db.items.toArray()).filter((i) => !i.deleted);

  it('becomes a notebook in its folder, on every device, uploaded only once', async () => {
    const a = await device();
    const b = await device();
    const f = put(`shared_${uuid}_গণিত Lecture.pdf`, a.root);
    await a.run();
    const [folder, nb] = [(await live(a.db)).find((i) => i.kind === 'folder')!, (await live(a.db)).find((i) => i.kind === 'notebook') as Notebook];
    expect([folder.name, nb.name, nb.parentId, nb.pageIds.length]).toEqual(['Shared to Noteboard', 'গণিত Lecture', folder.id, 2]);
    expect(a.notices).toEqual(['“গণিত Lecture” was added to “Shared to Noteboard”.']);
    expect(files.get(f.id)!.name).toBe(`file_${uuid}-pdf.pdf`);
    expect([...files.values()].filter((x) => x.mimeType === 'application/pdf')).toHaveLength(1);
    await b.run();
    expect((await live(b.db)).map((i) => i.id).sort()).toEqual((await live(a.db)).map((i) => i.id).sort());
    expect(await (await b.db.files.get(`${uuid}-pdf`))!.data.text()).toBe('PDF');
    expect((await loadPage(b.db, nb.pageIds[1]!))!.background).toEqual({ kind: 'pdf', fileId: `${uuid}-pdf`, pageIndex: 1 });
    expect(b.reads()).toBe(0);
    await a.run();
    expect(a.reads()).toBe(1);
  });

  it('taken in by two devices at the same moment, it is one notebook', async () => {
    const a = await device();
    const b = await device();
    const f = put(`shared_${uuid}_Notes.pdf`, a.root);
    const before = structuredClone(f);
    await a.run();
    await applyStrokeChange(a.db, `${uuid}-1`, [stroke('ink')], []);
    await a.run();
    // The other device still sees the file as it was.
    files.set(f.id, before);
    changeLog.push(f.id);
    const library = [...files.values()].find((x) => x.name === 'library.json')!;
    files.delete(library.id);
    await b.run();
    files.set(library.id, library);
    files.set(f.id, f);
    for (const d of [a, b, a, b]) await d.run();
    for (const d of [a, b]) {
      expect((await live(d.db)).filter((i) => i.kind === 'notebook')).toHaveLength(1);
      expect((await loadPage(d.db, `${uuid}-1`))!.strokes.map((s) => s.id)).toEqual(['ink']);
    }
  });

  it('a renamed folder is used again, a deleted one is replaced', async () => {
    const a = await device();
    put(`shared_${uuid}_One.pdf`, a.root);
    await a.run();
    await a.db.items.update('shared-to-noteboard', { name: 'Inbox' });
    put(`shared_${uuid.replace(/1/g, '2')}_Two.pdf`, a.root);
    await a.run();
    expect(a.notices[1]).toContain('“Inbox”');
    await trashItems(a.db, ['shared-to-noteboard']);
    put(`shared_${uuid.replace(/1/g, '3')}_Three.pdf`, a.root);
    await a.run();
    expect(a.notices[2]).toContain('“Shared to Noteboard”');
    expect((await a.db.items.get(uuid.replace(/1/g, '3')))!.parentId).toBe('shared-to-noteboard-2');
  });

  it('a PDF that cannot be opened is reported once; one that fails for now is kept', async () => {
    const a = await device();
    const bad = put(`shared_${uuid}_Locked.pdf`, a.root, 'BAD');
    const later = put(`shared_${uuid.replace(/1/g, '2')}_Later.pdf`, a.root, 'LATER');
    const nb = await createNotebook(a.db, 'Mine', null);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await a.run();
    expect(a.notices).toEqual([expect.stringContaining('could not be added')]);
    expect([files.get(bad.id)!.trashed, files.get(later.id)!.trashed, files.get(later.id)!.name]).toEqual([true, false, later.name]);
    expect([...files.values()].some((f) => f.appProperties.notebookId === nb.id)).toBe(true);
  });

  it('names in other alphabets fit into a Drive property', async () => {
    const { propertyText } = await import('./drive');
    expect(new TextEncoder().encode(propertyText('গ'.repeat(90))).length).toBeLessThanOrEqual(110);
    expect(propertyText('Lecture.pdf')).toBe('Lecture.pdf');
  });
});

describe('share links on other devices', () => {
  it('appear, change and disappear there, and can be stopped from there', async () => {
    const { createShare, listShares, stopShare, syncShares, updateShare } = await import('../share/share');
    const drive = new DriveClient('test-token');
    const a = new NoteboardDB(`la-${crypto.randomUUID()}`);
    const b = new NoteboardDB(`lb-${crypto.randomUUID()}`);
    const nb = await createNotebook(a, 'Physics', null);
    await a.files.put({ id: 'pic', name: 'p', mime: 'image/png', size: 3, data: new Blob(['PIC']), createdAt: 1, uploaded: 0 });
    await applyStrokeChange(a, nb.pageIds[0]!, [{ ...stroke('img'), tool: 'image', image: { fileId: 'pic' } } as Stroke], []);
    const first = await createShare(a, drive, nb.id);
    const shareFiles = () => [...files.values()].filter((f) => f.appProperties.kind === 'share').length;
    expect(shareFiles()).toBe(2);

    await syncDevice(b);
    expect(await listShares(b)).toMatchObject([{ itemId: nb.id, manifestId: first.manifestId, name: 'Physics', allowDownload: false }]);
    await updateShare(a, drive, first.manifestId, { allowDownload: true });
    await syncShares(b, drive);
    expect((await listShares(b))[0]!.allowDownload).toBe(true);

    // Stopped on the other device: the copies go too, and the first device notices.
    await stopShare(b, drive, first.manifestId);
    expect(shareFiles()).toBe(0);
    await syncShares(a, drive);
    expect(await listShares(a)).toEqual([]);

    // Nothing changed: the list only, no downloads.
    const second = await createShare(a, drive, nb.id);
    await syncShares(a, drive);
    const spy = vi.spyOn(drive, 'downloadJson');
    await syncShares(a, drive);
    expect(spy).not.toHaveBeenCalled();
    expect((await listShares(a)).map((s) => s.manifestId)).toEqual([second.manifestId]);
  });
});

describe('updating a share link', () => {
  const drive = new DriveClient('test-token');
  const load = () => import('../share/share');
  const pic = (id: string, fileId: string) => ({ ...stroke(id), tool: 'image', image: { fileId } }) as Stroke;
  const copies = () => [...files.values()].filter((f) => f.appProperties.kind === 'share' && f.name.startsWith('asset_')).map((f) => f.name).sort();
  /** Tuition: Class 9 (Algebra with a picture, Geometry), Class 10 (Trigonometry), Answer key. */
  async function tuition() {
    const db = new NoteboardDB(`up-${crypto.randomUUID()}`);
    const root = await createFolder(db, 'Tuition', null);
    const nine = await createFolder(db, 'Class 9', root.id);
    const ten = await createFolder(db, 'Class 10', root.id);
    const algebra = await createNotebook(db, 'Algebra', nine.id);
    const geometry = await createNotebook(db, 'Geometry', nine.id);
    const trig = await createNotebook(db, 'Trigonometry', ten.id);
    const key = await createNotebook(db, 'Answer key', root.id);
    for (const id of ['one', 'two']) await db.files.put({ id, name: id, mime: 'image/png', size: 3, data: new Blob([id]), createdAt: 1, uploaded: 0 });
    await applyStrokeChange(db, algebra.pageIds[0]!, [pic('p1', 'one')], []);
    const read = async (id: string) => (await load()).readManifest(files.get(id)!.data);
    /** What the window shows: changed notebooks of the link. */
    const changed = async (manifestId: string) => {
      const { shareCandidates, isChanged, listShares } = await load();
      const link = (await listShares(db)).find((s) => s.manifestId === manifestId)!;
      const items = await db.items.toArray();
      return (await shareCandidates(db, items, items.find((i) => i.id === root.id)!)).filter((c) => link.contents![c.notebook.id] && isChanged(c, link.contents![c.notebook.id]!, link.updatedAt!)).map((c) => c.notebook.name);
    };
    return { db, root, nine, ten, algebra, geometry, trig, key, read, changed };
  }

  it('holds only what was chosen; the rest is not even named', async () => {
    const { createShare } = await load();
    const t = await tuition();
    const link = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.algebra.id]), label: 'Class 9 students' });
    const m = await t.read(link.manifestId);
    expect(m.notebooks.map((n) => n.name)).toEqual(['Algebra']);
    expect(m.folders!.map((f) => f.name)).toEqual(['Class 9']);
    for (const secret of ['Geometry', 'Class 10', 'Trigonometry', 'Answer key', 'students', t.geometry.id, t.ten.id]) expect(JSON.stringify(m)).not.toContain(secret);
    expect(files.get(link.manifestId)!.appProperties.label).toBe('Class 9 students');
    await expect(createShare(t.db, drive, t.root.id, { chosen: new Set() })).rejects.toThrow('at least one');
  });

  it('adds, changes and removes under the same address, only when asked', async () => {
    const { createShare, updateShare, listShares, stopShare } = await load();
    const t = await tuition();
    const { manifestId } = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.algebra.id, t.geometry.id]) });
    expect(await t.changed(manifestId)).toEqual([]);
    const before = files.get(manifestId)!.data;

    await applyStrokeChange(t.db, t.algebra.pageIds[0]!, [pic('p2', 'two')], []);
    expect(await t.changed(manifestId)).toEqual(['Algebra']);
    await syncDevice(t.db);
    expect(files.get(manifestId)!.data).toBe(before); // a sync does not touch the link
    const picture = [...files.values()].find((f) => f.name === 'asset_one')!.id;

    await updateShare(t.db, drive, manifestId, { chosen: new Set([t.algebra.id, t.trig.id]) });
    let m = await t.read(manifestId);
    expect(m.notebooks.map((n) => n.name)).toEqual(['Algebra', 'Trigonometry']);
    expect(m.folders!.map((f) => f.name)).toEqual(['Class 9', 'Class 10']);
    const algebra = m.notebooks[0]!;
    if (algebra.locked) throw new Error('not locked');
    expect(algebra.content.pages[0]!.strokes.map((s) => s.id)).toEqual(['p1', 'p2']);
    expect(algebra.content.assets.one!.driveId).toBe(picture); // not uploaded again
    expect(copies()).toEqual(['asset_one', 'asset_two']);
    expect(await t.changed(manifestId)).toEqual([]);

    // A picture that is gone from the notes leaves the link too, and so do renames arrive.
    await applyStrokeChange(t.db, t.algebra.pageIds[0]!, [], ['p1']);
    const { renameItem } = await import('../db/library');
    await renameItem(t.db, t.trig.id, 'Trig 2');
    expect((await t.changed(manifestId)).sort()).toEqual(['Algebra', 'Trig 2']);
    await updateShare(t.db, drive, manifestId, { chosen: new Set([t.algebra.id, t.trig.id]) });
    m = await t.read(manifestId);
    expect(m.notebooks.map((n) => n.name)).toEqual(['Algebra', 'Trig 2']);
    expect(copies()).toEqual(['asset_two']);

    await stopShare(t.db, drive, manifestId);
    expect([...files.values()].filter((f) => f.appProperties.kind === 'share')).toEqual([]);
    expect(await listShares(t.db)).toEqual([]);
  });

  it('an update that fails leaves the old content, and nothing half done', async () => {
    const { createShare, updateShare } = await load();
    const t = await tuition();
    const { manifestId } = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.algebra.id]) });
    const before = files.get(manifestId)!.data;
    await applyStrokeChange(t.db, t.algebra.pageIds[0]!, [pic('p2', 'two')], ['p1']);
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      if (init?.method === 'PATCH') throw new TypeError('offline');
      return fakeFetch(input, init);
    });
    await expect(updateShare(t.db, drive, manifestId, {})).rejects.toThrow('offline');
    expect(files.get(manifestId)!.data).toBe(before);
    expect(copies()).toEqual(['asset_one']);

    // Drive took it, but the answer was lost: the new pictures must stay.
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const answer = await fakeFetch(input, init);
      if (init?.method === 'PATCH') throw new TypeError('lost');
      return answer;
    });
    await updateShare(t.db, drive, manifestId, { chosen: new Set([t.algebra.id]) });
    expect(copies()).toEqual(['asset_two']);
    expect(await t.changed(manifestId)).toEqual([]);
  });

  it('asks for the passcode of a locked notebook only when it is new in the link or changed', async () => {
    const { createShare, updateShare, openLocked, stopShare } = await load();
    const { makeNotebookLock } = await import('../security/notebookLock');
    const { setNotebookSettings } = await import('../db/library');
    const t = await tuition();
    await setNotebookSettings(t.db, t.algebra.id, { lock: await makeNotebookLock('river stone 9') });
    const passcodes = new Map([[t.algebra.id, 'river stone 9']]);
    const both = new Set([t.algebra.id, t.key.id]);
    const { manifestId } = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.key.id]) });
    await expect(updateShare(t.db, drive, manifestId, { chosen: both })).rejects.toThrow('passcode');
    await updateShare(t.db, drive, manifestId, { chosen: both, passcodes });
    const sealed = async () => {
      const n = (await t.read(manifestId)).notebooks.find((x) => x.id === t.algebra.id)!;
      if (!n.locked) throw new Error('must stay locked');
      return n;
    };
    const first = await sealed();
    await applyStrokeChange(t.db, t.key.pageIds[0]!, [stroke('k')], []);
    await updateShare(t.db, drive, manifestId, { chosen: both });
    expect((await sealed()).sealed).toBe(first.sealed);

    await applyStrokeChange(t.db, t.algebra.pageIds[0]!, [stroke('new')], []);
    expect(await t.changed(manifestId)).toEqual(['Algebra']);
    await expect(updateShare(t.db, drive, manifestId, { chosen: both })).rejects.toThrow('passcode');
    await updateShare(t.db, drive, manifestId, { chosen: both, passcodes });
    const now = await openLocked(await sealed(), 'river stone 9');
    expect(now.pages[0]!.strokes.map((s) => s.id).sort()).toEqual(['new', 'p1']);
    expect(Object.values(now.assets).map((a) => a.driveId)).toEqual(first.files); // the encrypted picture is used again

    // With another passcode everything is encrypted anew, the picture too.
    await setNotebookSettings(t.db, t.algebra.id, { lock: await makeNotebookLock('second word') });
    expect(await t.changed(manifestId)).toEqual(['Algebra']);
    await updateShare(t.db, drive, manifestId, { chosen: both, passcodes: new Map([[t.algebra.id, 'second word']]) });
    expect((await sealed()).files).not.toEqual(first.files);
    expect(copies()).toEqual(['asset_one']);
    // Taken out of the link: its picture goes with it.
    await updateShare(t.db, drive, manifestId, { chosen: new Set([t.key.id]) });
    expect(copies()).toEqual([]);
    await stopShare(t.db, drive, manifestId);
  });

  it('another device has the same choice and can update; links of older versions work too', async () => {
    const { createShare, updateShare, syncShares, listShares, stopShare } = await load();
    const t = await tuition();
    const { manifestId } = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.algebra.id]), label: 'Class 9' });
    await syncDevice(t.db);
    const b = new NoteboardDB(`up-b-${crypto.randomUUID()}`);
    await syncDevice(b);
    expect((await listShares(b))[0]).toMatchObject({ label: 'Class 9', contents: { [t.algebra.id]: { locked: false } } });
    expect(Object.keys((await listShares(b))[0]!.contents!)).toEqual([t.algebra.id]);
    await applyStrokeChange(b, t.algebra.pageIds[0]!, [pic('p2', 'two')], []);
    await updateShare(b, drive, manifestId, { chosen: new Set([t.algebra.id, t.geometry.id]) });
    await syncDevice(b);
    await syncDevice(t.db);
    await syncShares(t.db, drive);
    expect(Object.keys((await listShares(t.db))[0]!.contents!).sort()).toEqual([t.algebra.id, t.geometry.id].sort());

    // As an older version left it: no versions in the link, no contents on the device.
    const m = await t.read(manifestId);
    for (const n of m.notebooks) delete n.rev;
    delete m.updatedAt;
    await drive.updateJson(manifestId, m);
    await t.db.setMeta('shares', (await listShares(t.db)).map(({ contents: _c, updatedAt: _u, label: _l, ...old }) => old));
    await syncDevice(t.db);
    expect(await t.changed(manifestId)).toEqual([]);

    // Stopped on the other device while this one still shows it.
    await stopShare(b, drive, manifestId);
    expect([...files.values()].filter((f) => f.appProperties.kind === 'share')).toEqual([]);
    await expect(updateShare(t.db, drive, manifestId, {})).rejects.toThrow('stopped on another device');
    expect(await listShares(t.db)).toEqual([]);
  });

  it('notes in the link of a folder cannot be hidden until they are taken out', async () => {
    const { createShare, updateShare } = await load();
    const t = await tuition();
    const { manifestId } = await createShare(t.db, drive, t.root.id, { chosen: new Set([t.algebra.id, t.key.id]) });
    const keys = await createSpace(t.db, 'open sesame');
    await expect(hideInto(t.db, keys, [t.key.id])).rejects.toThrow('contains these notes');
    await updateShare(t.db, drive, manifestId, { chosen: new Set([t.algebra.id]) });
    await hideInto(t.db, keys, [t.key.id]);
    expect((await t.db.items.get(t.key.id))!.deleted).toBe(true);
  });
});
describe('colours, stickers, papers and the own order on two devices', () => {
  const picture = (id: string, fileId: string, crop?: { x: number; y: number; w: number; h: number }): Stroke => ({
    id, tool: 'image', color: '#000000', size: 0, hasPressure: false, createdAt: 2,
    points: [10, 10, 0, 110, 10, 0, 110, 60, 0, 10, 60, 0], image: { fileId, ...(crop && { crop }) },
  });
  const file = (id: string) => ({ id, name: id, mime: 'image/jpeg', size: 9, data: new Blob([`BYTES-${id}`], { type: 'image/jpeg' }), createdAt: 1, uploaded: 0 as const });
  const two = () => [new NoteboardDB(`a-${crypto.randomUUID()}`), new NoteboardDB(`b-${crypto.randomUUID()}`)] as const;
  const inDrive = (name: string) => [...files.values()].filter((f) => !f.trashed && f.name.startsWith(name)).length;
  const syncIn = async (db: NoteboardDB, days: number) => {
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real + days * 86_400_000);
    try {
      await syncDevice(db);
    } finally {
      spy.mockRestore();
    }
  };

  it('what both devices add is kept, and a removal reaches the other one', async () => {
    const { putEntry, removeEntry, readCollections } = await import('../db/collections');
    const [a, b] = two();
    await syncDevice(a);
    await syncDevice(b);
    await putEntry('colors', { id: '#112233' }, a);

    await putEntry('colors', { id: '#445566' }, b);
    for (const db of [a, b, a]) await syncDevice(db);
    for (const db of [a, b]) {
      const c = await readCollections(db);
      expect(c.colors.items.map((x) => x.id).sort()).toEqual(['#112233', '#445566']);

    }
    await removeEntry('colors', '#112233', b);
    for (const db of [b, a, b]) await syncDevice(db);
    for (const db of [a, b]) expect((await readCollections(db)).colors.items.map((x) => x.id)).toEqual(['#445566']);
  });

  it('a sticker arrives with its picture, also from a notebook kept on this iPad only, and outlives the notebook', async () => {
    const { saveSticker, readSaved, stickerInk } = await import('../db/savedInk');
    const { readCollections, removeEntry } = await import('../db/collections');
    const [a, b] = two();
    const nb = await createNotebook(a, 'Diary', null);
    await a.files.bulkPut([file('photo'), file('private')]);
    await applyStrokeChange(a, nb.pageIds[0]!, [picture('p', 'photo', { x: 0, y: 0, w: 0.5, h: 1 }), picture('q', 'private')], []);
    await setLocalOnly(a, nb.id, true);
    await saveSticker([picture('p', 'photo', { x: 0, y: 0, w: 0.5, h: 1 })], 'Flower', a);
    await syncDevice(a);
    expect(inDrive('file_photo')).toBe(1);
    expect(inDrive('file_private')).toBe(0);
    expect((await whereNotesAre(a)).waiting).toBe(0);
    await syncDevice(b);
    const entry = (await readCollections(b)).stickers.items[0]!;
    expect(await (await b.files.get('photo'))?.data.text()).toBe('BYTES-photo');
    const ink = stickerInk((await readSaved(entry, b))!, { x: 200, y: 200 });
    expect(ink[0]!.image).toEqual({ fileId: 'photo', crop: { x: 0, y: 0, w: 0.5, h: 1 } });
    expect(ink[0]!.points.slice(0, 2)).toEqual([150, 175]); // in the middle of the spot

    // The notebook goes for good; the sticker still needs its picture. Then the sticker goes too.
    const { purgeItems } = await import('../db/library');
    await trashItems(a, [nb.id]);
    await purgeItems(a, [nb.id]);
    await syncIn(a, 40);
    await syncIn(a, 80);
    expect(inDrive('file_photo')).toBe(1);
    expect(await a.files.get(entry.fileId)).toBeTruthy();
    await removeEntry('stickers', entry.id, a);
    await syncIn(a, 81);
    await syncIn(a, 120);
    expect(inDrive('file_photo')).toBe(0);
    expect(inDrive(`file_${entry.fileId}`)).toBe(0);
  });

  it('the design of video classes reaches the other device with its pictures, which stay as long as it needs them', async () => {
    const { readClassDesign, saveClassDesign } = await import('../db/videoClass');
    const { standardDesign } = await import('../ink/videoClass');
    const [a, b] = two();
    await a.files.bulkPut([file('logo'), file('old')]);
    const design = { ...standardDesign(), channel: 'Maths daily', logo: { fileId: 'logo', width: 10, height: 10 }, photo: { fileId: 'old', width: 10, height: 10 } };
    await saveClassDesign(design, '2', a);
    await syncDevice(a);
    await syncDevice(b);
    expect(await readClassDesign(b)).toEqual({ design, number: '2' });
    expect(await (await b.files.get('logo'))?.data.text()).toBe('BYTES-logo');
    // The photo is taken out on the other device; only the photo is cleaned up.
    await saveClassDesign({ ...design, photo: undefined }, '3', b);
    await syncDevice(b);
    await syncDevice(a);
    expect((await readClassDesign(a)).number).toBe('3');
    await syncIn(a, 40);
    await syncIn(a, 80);
    expect(inDrive('file_old')).toBe(0);
    expect(inDrive('file_logo')).toBe(1);
    expect(await a.files.get('logo')).toBeTruthy();
  });

  it('a new page takes over the own paper of the page before it, on every device', async () => {
    const { savePaperOf, addPaperPage } = await import('../db/savedInk');
    const { readCollections } = await import('../db/collections');
    const { addPage } = await import('../db/pages');
    const [a, b] = two();
    const design = await createNotebook(a, 'Design', null);
    await applyStrokeChange(a, design.pageIds[0]!, [stroke('frame')], []);
    await savePaperOf(a, design.pageIds[0]!, 'Frame');
    await syncDevice(a);
    await syncDevice(b);
    const nb = await createNotebook(b, 'Notes', null);
    const first = (await addPaperPage(b, nb.id, (await readCollections(b)).papers.items[0]!, undefined, b))!;
    await applyStrokeChange(b, first, [stroke('mine')], []);
    const next = (await addPage(b, nb.id))!.id;
    await syncDevice(b);
    await syncDevice(a);
    const page = (await loadPage(a, next))!;
    expect(page.strokes).toHaveLength(1); // the frame, not what was written
    expect(page.strokes[0]).toMatchObject({ paper: true, flat: true, locked: true });
    expect(page.strokes[0]!.id).not.toBe((await loadPage(a, first))!.strokes.find((s) => s.paper)!.id);
  });

  it('arranging on one device and renaming on the other keeps both', async () => {
    const { arrangeItem, renameItem, sortItems } = await import('../db/library');
    const [a, b] = two();
    const made = [];
    for (const name of ['One', 'Two', 'Three']) made.push(await createNotebook(a, name, null));
    await syncDevice(a);
    await syncDevice(b);
    const [one, , three] = made;
    await arrangeItem(a, made.map((m) => m.id), three!.id, one!.id, false);
    await renameItem(b, three!.id, 'Third');
    for (const db of [a, b, a]) await syncDevice(db);
    const orders = await Promise.all([a, b].map(async (db) => sortItems(await db.items.toArray(), 'manual').map((i) => i.name)));
    expect(orders[0]).toEqual(orders[1]);
    expect(orders[0]!.indexOf('Third')).toBe(orders[0]!.indexOf('One') - 1);
  });

  it('a share link never holds what was cropped away', async () => {
    const { createShare, readManifest } = await import('../share/share');
    const [a] = two();
    const nb = await createNotebook(a, 'Trip', null);
    await a.files.put(file('photo'));
    await applyStrokeChange(a, nb.pageIds[0]!, [picture('p', 'photo', { x: 0, y: 0, w: 0.5, h: 1 })], []);
    const record = await createShare(a, new DriveClient('test-token'), nb.id);
    // Pictures cannot be cut in this test environment, so it must be left out, not sent whole.
    expect([...files.values()].some((f) => new TextDecoder().decode(f.data).includes('BYTES-photo'))).toBe(false);
    const manifest = await readManifest(files.get(record.manifestId)!.data);
    expect(JSON.stringify(manifest)).not.toContain('"crop"');
  });
});
