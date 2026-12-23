import { expect, test, vi } from 'vitest';
import { readStored, unlockPdf, type FileSource } from './pdf';

const failing = (times: number) => {
  const arrayBuffer = vi.fn(async () => {
    if (times-- > 0) throw new DOMException('The I/O read operation failed.', 'NotReadableError');
    return new Uint8Array([1, 2]).buffer;
  });
  const source = { files: { get: async () => ({ data: { arrayBuffer } as unknown as Blob, mime: 'application/pdf' }) } } satisfies FileSource;
  return { source, arrayBuffer };
};

test.each([true, false])('nothing of the password stays in an unlocked PDF (object streams: %s)', async (useObjectStreams) => {
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Secret');
  pdf.addPage([300, 400]);
  pdf.encrypt({ userPassword: 'river', ownerPassword: 'owner', permissions: {} });
  const bytes = await pdf.save({ useObjectStreams });
  expect(await unlockPdf(bytes, 'wrong')).toBeNull();
  const open = (await unlockPdf(bytes, 'river'))!;
  expect(new TextDecoder('latin1').decode(open)).not.toMatch(/\/Encrypt|\/StdCF|\/AuthEvent/);
  const again = await PDFDocument.load(open);
  expect(again.getPages().map((p) => p.getWidth())).toEqual([595, 300]);
});

test('a file that cannot be read for a moment is read again', async () => {
  const { source, arrayBuffer } = failing(2);
  expect(await readStored(source, 'a', [0, 0])).toEqual(new Uint8Array([1, 2]));
  expect(arrayBuffer).toHaveBeenCalledTimes(3);
});

test('a file that stays unreadable is an error, and one that is not here is null', async () => {
  await expect(readStored(failing(9).source, 'a', [0, 0])).rejects.toThrow('I/O read');
  expect(await readStored({ files: { get: async () => undefined } }, 'a')).toBeNull();
});
