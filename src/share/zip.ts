/**
 * A plain ZIP file without compression (PDFs are compressed already), so no library is needed.
 * The contents stay Blobs: only one file at a time is read into memory.
 */
export interface ZipEntry {
  /** With "/" between folders. */
  path: string;
  data: Blob;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const MAX = 0xffffffff;

export async function makeZip(entries: ZipEntry[], now = new Date()): Promise<Blob> {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { path, data } of entries) {
    const name = new TextEncoder().encode(path);
    const crc = crc32(new Uint8Array(await data.arrayBuffer()));
    // The fields that the file's own header and the list at the end have in common.
    const common = (v: DataView, at: number) => {
      v.setUint16(at, 20, true); // version needed
      v.setUint16(at + 2, 0x0800, true); // names are UTF-8
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, data.size, true);
      v.setUint32(at + 18, data.size, true);
      v.setUint16(at + 22, name.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const listed = new DataView(new ArrayBuffer(46));
    listed.setUint32(0, 0x02014b50, true);
    listed.setUint16(4, 20, true);
    common(listed, 6);
    listed.setUint32(42, offset, true);
    parts.push(local.buffer as ArrayBuffer, name, data);
    directory.push(listed.buffer as ArrayBuffer, name);
    offset += 30 + name.length + data.size;
    directorySize += 46 + name.length;
    if (offset > MAX) throw new Error('This folder is too large for one ZIP file. Please download the notebooks one by one.');
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer as ArrayBuffer], { type: 'application/zip' });
}
