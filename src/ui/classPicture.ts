import type { NoteboardDB } from '../db/db';
import { storeImage } from '../ink/images';
import { CLASS_HEIGHT, CLASS_WIDTH, type ClassPicture } from '../ink/videoClass';

/** Pictures for a video class, cut to their place on the page (`back` = the whole page, `photo` = its left side). */
const PLACE = { back: { width: CLASS_WIDTH, height: CLASS_HEIGHT, k: 1.5 }, photo: { width: 500, height: CLASS_HEIGHT, k: 2 } };

export async function storeClassPicture(file: Blob, what: 'back' | 'photo' | 'logo', db: NoteboardDB): Promise<ClassPicture & { dark: boolean }> {
  if (what === 'logo') return { ...(await storeImage(file, 'Logo', db)), dark: false };
  const image = await createImageBitmap(file);
  const { width, height, k } = PLACE[what];
  const canvas = document.createElement('canvas');
  canvas.width = width * k;
  canvas.height = height * k;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
  ctx.drawImage(image, (canvas.width - image.width * scale) / 2, (canvas.height - image.height * scale) / 2, image.width * scale, image.height * scale);
  image.close();
  let dark = false;
  if (what === 'back') {
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4 * 211) {
      sum += 0.3 * data[i]! + 0.59 * data[i + 1]! + 0.11 * data[i + 2]!;
      n++;
    }
    dark = sum / n < 128;
    // Paler or darker, so that writing on it can be read.
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = dark ? '#111214' : '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the picture.'))), 'image/jpeg', 0.85));
  const { fileId } = await storeImage(blob, what === 'back' ? 'Class background' : 'Class photo', db);
  return { fileId, width, height, dark };
}
