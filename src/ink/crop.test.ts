import { describe, expect, it } from 'vitest';
import type { Stroke } from '../model/types';
import { cropPixels, cropped, dragCrop, framePoint, inFrame, WHOLE, wholeFrame } from './crop';

const picture = (points: number[]): Stroke => ({ id: 'p', tool: 'image', color: '#000', size: 0, hasPressure: false, points, image: { fileId: 'f' }, createdAt: 5 });
const straight = picture([100, 100, 0, 300, 100, 0, 300, 200, 0, 100, 200, 0]);
// Turned by a quarter.
const turned = picture([300, 100, 0, 300, 300, 0, 200, 300, 0, 200, 100, 0]);
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));

describe('cropping a picture', () => {
  it('cuts the edges off without moving or scaling what stays', () => {
    const c = cropped(straight, { x: 0.25, y: 0.5, w: 0.5, h: 0.5 });
    near(c.points, [150, 150, 0, 250, 150, 0, 250, 200, 0, 150, 200, 0]);
    expect(c.image).toEqual({ fileId: 'f', crop: { x: 0.25, y: 0.5, w: 0.5, h: 0.5 } });
    expect(c.id).not.toBe('p');
    expect(c.createdAt).toBe(5);
  });

  it('keeps the whole picture: the crop can be changed and taken away later', () => {
    for (const s of [straight, turned]) {
      const twice = cropped(cropped(s, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }), { x: 0.5, y: 0.1, w: 0.4, h: 0.8 });
      near(twice.points, cropped(s, { x: 0.5, y: 0.1, w: 0.4, h: 0.8 }).points);
      const back = cropped(twice, WHOLE);
      near(back.points, s.points);
      expect(back.image).toEqual({ fileId: 'f' });
    }
  });

  it('finds a spot of a turned picture', () => {
    const f = wholeFrame(turned);
    const p = framePoint(f, 0.3, 0.7);
    const q = inFrame(f, p);
    near([q.x, q.y], [0.3, 0.7]);
  });

  it('handles stay inside the picture and leave a piece of it', () => {
    const c = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
    near(Object.values(dragCrop(c, 'nw', -1, 0.1)), [0, 0.3, 0.8, 0.5]);
    near(Object.values(dragCrop(c, 'e', -1, 0.4)), [0.2, 0.2, 0.05, 0.6]);
    near(Object.values(dragCrop(c, 's', 0, 5)), [0.2, 0.2, 0.6, 0.8]);
    near(Object.values(dragCrop(c, null, 5, -5)), [0.4, 0, 0.6, 0.6]);
  });

  it('is at least one pixel and never past the edge', () => {
    expect(cropPixels({ x: 0.999, y: 0, w: 0.001, h: 1 }, 100, 50)).toEqual({ x: 99, y: 0, w: 1, h: 50 });
    expect(cropPixels({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 101, 51)).toEqual({ x: 51, y: 26, w: 50, h: 25 });
  });
});
