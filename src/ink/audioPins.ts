import { newId, type Stroke } from '../model/types';
import { strokeBounds, unionRects, type Point, type Rect } from './geometry';

/**
 * Audio pins: a small play button anywhere on a page, for a moment of one of the notebook's
 * recordings or a voice note made on the spot (a recording marked `note`). A pin is a stroke with
 * `tool: 'audio'`, one point (its middle) and `pin`, so it is selected, moved, undone, synced and
 * merged like everything else. On the page it is a button (ui/AudioPins.tsx); on a canvas it is
 * drawn only while it is moved with a selection.
 */

/** How wide a pin is, in page units. */
export const PIN_SIZE = 30;

export const isPin = (s: Stroke): s is Stroke & { pin: NonNullable<Stroke['pin']> } => s.tool === 'audio' && !!s.pin;

export function makePin(at: Point, moment: { rec: string; t: number }, id = newId(), createdAt = Date.now()): Stroke {
  return { id, tool: 'audio', color: '#1d1d1f', size: PIN_SIZE, hasPressure: false, points: [at.x, at.y, 0.5], createdAt, pin: { rec: moment.rec, t: Math.max(0, Math.round(moment.t)) } };
}

/** Keeps all of a pin on the page. */
export const onPage = (p: Point, page: { width: number; height: number }): Point => ({
  x: Math.max(PIN_SIZE / 2 + 2, Math.min(p.x, page.width - PIN_SIZE / 2 - 2)),
  y: Math.max(PIN_SIZE / 2 + 2, Math.min(p.y, page.height - PIN_SIZE / 2 - 2)),
});

/** Where a pin for this writing goes: right of it, or else where it covers no other ink. */
export function spotBeside(writing: Rect, others: Rect[], page: { width: number; height: number }): Point {
  const away = PIN_SIZE / 2 + 8;
  const middle = writing.y + writing.height / 2;
  const right = writing.x + writing.width;
  const free = (p: Point) => {
    const q = onPage(p, page);
    const r = PIN_SIZE / 2;
    return q.x === p.x && q.y === p.y && !others.some((o) => o.x < p.x + r && o.x + o.width > p.x - r && o.y < p.y + r && o.y + o.height > p.y - r);
  };
  const spots = [
    { x: right + away, y: middle },
    { x: writing.x - away, y: middle },
    { x: right - PIN_SIZE / 2, y: writing.y - away },
    { x: right - PIN_SIZE / 2, y: writing.y + writing.height + away },
  ];
  return spots.find(free) ?? onPage(spots[0]!, page);
}

/**
 * The first version linked the writing itself (`audioLink` on every stroke). Such links become
 * pins beside the writing. All ids follow from the old ones, so two devices make the same pins.
 */
export function pinsFromLinks(strokes: Stroke[], page: { width: number; height: number }): { added: Stroke[]; removedIds: string[] } {
  const linked = strokes.filter((s) => s.audioLink);
  const pins = new Map<string, Stroke[]>();
  for (const s of linked) pins.set(s.audioLink!.id, [...(pins.get(s.audioLink!.id) ?? []), s]);
  const added = linked.map(({ audioLink: _old, ...s }): Stroke => ({ ...s, id: `${s.id}-u` }));
  for (const [id, writing] of pins) {
    const others = strokes.filter((s) => !s.locked && !writing.includes(s)).map(strokeBounds);
    const at = spotBeside(unionRects(writing.map(strokeBounds))!, others, page);
    added.push(makePin(at, writing[0]!.audioLink!, `pin-${id}`, Math.max(...writing.map((s) => s.createdAt))));
  }
  return { added, removedIds: linked.map((s) => s.id) };
}

/** Longer or taller than this (page units) it is a drawing, not a letter. */
const MAX_LETTER = 150;

/** The words around a handwritten line: what one tap on a letter means. Drawings, text boxes and pictures stand for themselves. */
export function writingAround(strokes: Stroke[], hit: Stroke): Stroke[] {
  if (hit.group) return strokes.filter((s) => s.group === hit.group);
  const small = (b: Rect) => b.width <= MAX_LETTER * 2 && b.height <= MAX_LETTER / 2;
  let box = strokeBounds(hit);
  if (hit.tool !== 'pen' || !small(box)) return [hit];
  const rest = new Map(strokes.filter((s) => s.tool === 'pen' && !s.locked && !s.group && s.id !== hit.id).map((s) => [s, strokeBounds(s)]));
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
