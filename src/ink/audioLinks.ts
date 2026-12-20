import { newId, type Stroke } from '../model/types';
import { strokeBounds, unionRects, type Rect } from './geometry';

/**
 * Writing linked to a moment of a recording. Every stroke of the writing carries the link, all
 * with the same link id, so it stays while parts are erased, moved or resized, and shows one mark.
 */
export type AudioLink = NonNullable<Stroke['audioLink']>;

export interface AudioMark {
  link: AudioLink;
  strokes: Stroke[];
  bounds: Rect;
}

/** The marks of a page, one for each link. */
export function audioMarks(strokes: Stroke[]): AudioMark[] {
  const byId = new Map<string, Stroke[]>();
  for (const s of strokes) {
    if (!s.audioLink) continue;
    const same = byId.get(s.audioLink.id);
    if (same) same.push(s);
    else byId.set(s.audioLink.id, [s]);
  }
  return [...byId.values()].map((same) => ({ link: same[0]!.audioLink!, strokes: same, bounds: unionRects(same.map(strokeBounds))! }));
}

/** Where a mark goes (its top left corner): right of the writing, or else where it covers no other ink. */
export function markSpot(mark: AudioMark, others: Rect[], size: { width: number; height: number }, pageWidth: number, gap: number): { x: number; y: number } {
  const b = mark.bounds;
  const right = b.x + b.width;
  const middle = b.y + b.height / 2 - size.height / 2;
  const inside = (x: number) => Math.max(gap, Math.min(x, pageWidth - size.width - gap));
  const spots = [
    { x: right + gap, y: middle },
    { x: b.x - gap - size.width, y: middle },
    { x: inside(right - size.width), y: b.y - gap - size.height },
    { x: inside(right - size.width), y: b.y + b.height + gap },
  ];
  const free = (p: { x: number; y: number }) =>
    p.x >= 0 &&
    p.y >= 0 &&
    p.x + size.width <= pageWidth &&
    !others.some((o) => o.x < p.x + size.width && o.x + o.width > p.x && o.y < p.y + size.height && o.y + o.height > p.y);
  return spots.find(free) ?? { x: inside(right + gap), y: middle };
}

/** Copies get links of their own, or copy and original would share one mark. */
export function renewAudioLinks(copies: Stroke[]): Stroke[] {
  const ids = new Map<string, string>();
  return copies.map((s) => {
    if (!s.audioLink) return s;
    if (!ids.has(s.audioLink.id)) ids.set(s.audioLink.id, newId());
    return { ...s, audioLink: { ...s.audioLink, id: ids.get(s.audioLink.id)! } };
  });
}

/** Longer or taller than this (page units) it is a drawing, not a letter. */
const MAX_LETTER = 150;

/**
 * The words around a handwritten line: what one tap on a letter means. Drawings, text boxes and
 * pictures stand for themselves; linked writing is all of what was linked.
 */
export function writingAround(strokes: Stroke[], hit: Stroke): Stroke[] {
  if (hit.audioLink) return strokes.filter((s) => s.audioLink?.id === hit.audioLink!.id);
  if (hit.group) return strokes.filter((s) => s.group === hit.group);
  const small = (b: Rect) => b.width <= MAX_LETTER * 2 && b.height <= MAX_LETTER / 2;
  let box = strokeBounds(hit);
  if (hit.tool !== 'pen' || !small(box)) return [hit];
  const rest = new Map(strokes.filter((s) => s.tool === 'pen' && !s.locked && !s.audioLink && !s.group && s.id !== hit.id).map((s) => [s, strokeBounds(s)]));
  for (const [s, b] of rest) if (!small(b)) rest.delete(s);
  const found = new Set([hit]);
  const heights = [box.height];
  for (let grown = true; grown; ) {
    grown = false;
    const line = Math.min(60, Math.max(16, heights.slice().sort((a, b) => a - b)[heights.length >> 1]!));
    for (const [s, b] of rest) {
      const gap = Math.max(b.x - (box.x + box.width), box.x - (b.x + b.width));
      const shared = Math.min(b.y + b.height, box.y + box.height) - Math.max(b.y, box.y);
      const next = unionRects([box, b])!;
      // On the same line of writing, no more than a space away. Dots and accents float above their letter.
      const touches = b.height < line / 2 ? shared > -line / 2 : shared >= Math.min(b.height, box.height) * 0.4;
      if (gap > line * 1.2 || !touches || next.height > line * 2.6) continue;
      rest.delete(s);
      found.add(s);
      heights.push(b.height);
      box = next;
      grown = true;
    }
  }
  return strokes.filter((s) => found.has(s));
}
