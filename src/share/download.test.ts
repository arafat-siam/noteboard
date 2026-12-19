import { describe, expect, it } from 'vitest';
import { sharedFolderZip, zipPaths, type FolderTree } from './download';
import type { SharedNotebook } from './share';
import { crc32, makeZip } from './zip';

const page = { id: 'p', notebookId: 'n', template: 'blank', width: 400, height: 600, strokes: [], deletedStrokeIds: [], updatedAt: 1 };
const notebook = (id: string, name: string, folderId: string, locked = false) =>
  ({ id, name, coverColor: '#333', path: '', folderId, locked, ...(locked ? { sealed: 'x' } : { content: { pages: [page], assets: {} } }) }) as unknown as SharedNotebook;

const tree: FolderTree = {
  folders: [
    { id: 'a', name: 'Maths', color: '#111', parentId: 'r' },
    { id: 'b', name: 'Maths', color: '#111', parentId: 'r' },
    { id: 'c', name: 'Week 1/2', color: '#111', parentId: 'a' },
  ],
  folderOf: (n) => n.folderId!,
};
const all = [notebook('1', 'Notes', 'r'), notebook('2', 'notes', 'r'), notebook('3', 'Limits', 'c'), notebook('4', 'Exam', 'b', true)];

describe('downloads from a shared link', () => {
  it('crc32 matches the known check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('keeps the folders and never gives two files the same name', () => {
    expect(zipPaths(tree, all, { id: 'r', name: 'School' }).map((p) => p.path)).toEqual([
      'School/Notes.pdf',
      'School/notes (2).pdf',
      'School/Maths/Week 1-2/Limits.pdf',
      'School/Maths (2)/Exam.pdf',
    ]);
    expect(zipPaths(tree, all, { id: 'a', name: 'Maths' }).map((p) => p.path)).toEqual(['Maths/Week 1-2/Limits.pdf']);
  });

  it('puts a PDF per open notebook in the ZIP and names the locked ones', async () => {
    const steps: number[] = [];
    const open = (n: SharedNotebook) => (n.locked ? undefined : { content: n.content, passcode: null });
    const { zip, skipped } = await sharedFolderZip(zipPaths(tree, all, { id: 'r', name: 'School' }), open, (d) => steps.push(d));
    expect(skipped).toEqual(['Exam']);
    expect(steps).toEqual([0, 1, 2, 3]);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(3);
    let at = view.getUint32(end + 16, true);
    for (let i = 0; i < 3; i++) {
      expect(view.getUint32(at, true)).toBe(0x02014b50);
      const start = view.getUint32(at + 42, true);
      const name = view.getUint16(start + 26, true);
      const size = view.getUint32(start + 18, true);
      const data = bytes.slice(start + 30 + name, start + 30 + name + size);
      expect(new TextDecoder().decode(data.slice(0, 5))).toBe('%PDF-');
      expect(view.getUint32(start + 14, true)).toBe(crc32(data));
      at += 46 + name;
    }
  });

  it('fails instead of leaving out a picture that cannot be downloaded', async () => {
    const n = notebook('1', 'Notes', 'r');
    const content = { pages: [page], assets: { f: { driveId: 'd', mime: 'image/png' } } } as never;
    const list = [{ notebook: n, path: 'Notes.pdf' }];
    await expect(sharedFolderZip(list, () => ({ content, passcode: null }), () => undefined, () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
  });

  it('writes names in other languages as UTF-8', async () => {
    const text = new TextDecoder().decode(await (await makeZip([{ path: 'গণিত.pdf', data: new Blob(['x']) }])).arrayBuffer());
    expect(text).toContain('গণিত.pdf');
  });
});
