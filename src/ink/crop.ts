import { newId, type Stroke } from '../model/types';
import type { Point } from './geometry';

/** The part of a picture that is shown, as fractions of the whole picture. */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const WHOLE: Crop = { x: 0, y: 0, w: 1, h: 1 };
export type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const CROP_HANDLES: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Where the whole picture lies on the page: its top left corner, and its two sides from there. */
export interface Frame {
  o: Point;
  u: Point;
  v: Point;
}

/** The frame of the whole picture, from the corners of the part that is shown. Works for turned and mirrored ones. */
export function wholeFrame(stroke: Pick<Stroke, 'points' | 'image'>): Frame {
  const p = stroke.points;
  const c = stroke.image?.crop ?? WHOLE;
  const u = { x: (p[3]! - p[0]!) / c.w, y: (p[4]! - p[1]!) / c.w };
  const v = { x: (p[9]! - p[0]!) / c.h, y: (p[10]! - p[1]!) / c.h };
  return { o: { x: p[0]! - u.x * c.x - v.x * c.y, y: p[1]! - u.y * c.x - v.y * c.y }, u, v };
}

/** A spot of the picture (0–1 across and down) on the page. */
export const framePoint = (f: Frame, x: number, y: number): Point => ({ x: f.o.x + f.u.x * x + f.v.x * y, y: f.o.y + f.u.y * x + f.v.y * y });

/** The other way: a spot of the page in the picture. */
export function inFrame(f: Frame, p: Point): Point {
  const det = f.u.x * f.v.y - f.u.y * f.v.x || 1e-9;
  const dx = p.x - f.o.x;
  const dy = p.y - f.o.y;
  return { x: (dx * f.v.y - dy * f.v.x) / det, y: (dy * f.u.x - dx * f.u.y) / det };
}

export const cropCorners = (f: Frame, c: Crop): Point[] => [framePoint(f, c.x, c.y), framePoint(f, c.x + c.w, c.y), framePoint(f, c.x + c.w, c.y + c.h), framePoint(f, c.x, c.y + c.h)];

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** The crop after dragging a handle (or, with null, the crop itself) by `dx`, `dy` of the picture. `min`: smallest part left. */
export function dragCrop(c: Crop, handle: CropHandle | null, dx: number, dy: number, min = 0.05): Crop {
  if (!handle) return { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) };
  let [left, top, right, bottom] = [c.x, c.y, c.x + c.w, c.y + c.h];
  if (handle.includes('w')) left = clamp(left + dx, 0, Math.max(0, right - min));
  if (handle.includes('e')) right = clamp(right + dx, Math.min(1, left + min), 1);
  if (handle.includes('n')) top = clamp(top + dy, 0, Math.max(0, bottom - min));
  if (handle.includes('s')) bottom = clamp(bottom + dy, Math.min(1, top + min), 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

const isWhole = (c: Crop) => c.x < 0.001 && c.y < 0.001 && c.w > 0.998 && c.h > 0.998;

/** The picture with another crop, as a new item in the same layer. The picture itself is not scaled or moved. */
export function cropped(stroke: Stroke, crop: Crop): Stroke {
  const c = isWhole(crop) ? WHOLE : crop;
  const { crop: _before, ...image } = stroke.image!;
  return {
    ...stroke,
    id: newId(),
    points: cropCorners(wholeFrame(stroke), c).flatMap((p) => [p.x, p.y, 0]),
    image: c === WHOLE ? image : { ...image, crop: c },
  };
}

/** The part of a picture of `width` × `height` pixels, in whole pixels. */
export function cropPixels(c: Crop, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const x = clamp(Math.round(c.x * width), 0, width - 1);
  const y = clamp(Math.round(c.y * height), 0, height - 1);
  return { x, y, w: clamp(Math.round(c.w * width), 1, width - x), h: clamp(Math.round(c.h * height), 1, height - y) };
}
