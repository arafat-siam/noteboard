import { paddingFor } from './text';
import { newId, PAGE_WIDTH, type Stroke, type StrokeLink } from '../model/types';

/**
 * Printed page layouts (monthly planner, page templates): locked text boxes and lines. Their tiny
 * createdAt numbers mark them as layout (`isPlannerLayout`), under everything the user writes.
 */

export const INK = '#1b1c1f';
export const MUTED = '#74767d';
/** Mid grey, mostly see-through: a quiet line on white paper and in night mode alike. */
const LINE = '#8a8c93';
export const MARGIN = 48;
export const RIGHT = PAGE_WIDTH - MARGIN;

let order = 0;
/** Text whose left edge (or right edge, for right-aligned text) is exactly at the side of the box. */
/** Long sessions start again well below the limit of `isPlannerLayout`. */
const nextOrder = () => (order = order > 900_000 ? 1 : order + 1);
export function textBox(x: number, y: number, w: number, h: number, content: string, opts: { size?: number; bold?: boolean; align?: 'left' | 'right' | 'center'; color?: string; link?: StrokeLink } = {}): Stroke {
  const size = opts.size ?? 16;
  const left = opts.align === 'right' ? x : x - paddingFor(size);
  const width = w + paddingFor(size);
  return {
    id: newId(),
    tool: 'text',
    color: opts.color ?? INK,
    size: 0,
    hasPressure: false,
    createdAt: nextOrder(),
    locked: true,
    points: [left, y, 0, left + width, y, 0, left + width, y + h, 0, left, y + h, 0],
    text: { content, font: 'sans', size, width, height: h, bold: opts.bold, align: opts.align ?? 'left' },
    ...(opts.link ? { link: opts.link } : {}),
  };
}
export function path(points: number[], strong = false): Stroke {
  return {
    id: newId(),
    tool: 'pen',
    brush: 'fineliner',
    penStyle: { opacity: strong ? 0.7 : 0.34 },
    color: LINE,
    size: 1.2,
    hasPressure: false,
    createdAt: nextOrder(),
    locked: true,
    points,
  };
}
export const line = (x1: number, y1: number, x2: number, y2: number, strong = false) => path([x1, y1, 0.5, x2, y2, 0.5], strong);
export const circle = (x: number, y: number, r: number) =>
  path(Array.from({ length: 33 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 16), y + r * Math.sin((i * Math.PI) / 16), 0.5]).flat(), true);

/** Lines to write on, from `top` to `bottom`. */
export function writingLines(x1: number, x2: number, top: number, bottom: number, gap: number): Stroke[] {
  const out: Stroke[] = [];
  for (let y = top + gap; y <= bottom; y += gap) out.push(line(x1, y, x2, y));
  return out;
}
