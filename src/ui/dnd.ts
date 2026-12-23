/**
 * Drag and drop by pointer, so it works the same with a finger, the Pencil and a mouse. (The
 * browser's own drag and drop needs a long press on the iPad, where the menu opens.)
 */
export interface DragPlan {
  /** Written on the small label under the pointer. */
  name: string;
  /** The item itself follows the pointer (a copy of it), instead of its name. */
  lift?: boolean;
  /** Its neighbours move aside while it is dragged among them. All tiles in order, the item too. */
  arrange?: { tiles: HTMLElement[]; drop: (index: number) => void };
  /** What a drop at this element would do ('Move to Physics'), or null where nothing can be dropped. */
  over: (el: Element, x: number, y: number) => { target: HTMLElement; hint: string; drop: () => void; /** Shows a line at that side of the target. */ side?: 'before' | 'after' } | null;
}

/** Near the edge of a list (px) it scrolls by itself. */
const EDGE = 56;

/** How far (px per frame) a list scrolls with the pointer at `y`. */
export function edgeScroll(y: number, top: number, bottom: number): number {
  const into = y < top + EDGE ? y - (top + EDGE) : y > bottom - EDGE ? y - (bottom - EDGE) : 0;
  return Math.max(-14, Math.min(14, into / 4));
}

/** The side of a tile that the pointer is near (within a third of it), or null in its middle. */
export function nearSide(box: { left: number; top: number; width: number; height: number }, x: number, y: number, upright: boolean): 'before' | 'after' | null {
  const at = upright ? (y - box.top) / box.height : (x - box.left) / box.width;
  return at < 1 / 3 ? 'before' : at > 2 / 3 ? 'after' : null;
}

export interface Box { left: number; top: number; width: number; height: number }

/** The place (index) that the pointer is at or nearest to; null when it is well outside all of them. */
export function placeUnder(slots: Box[], x: number, y: number, margin = 60): number | null {
  let best: number | null = null;
  let least = margin;
  slots.forEach((s, i) => {
    const away = Math.hypot(Math.max(s.left - x, 0, x - s.left - s.width), Math.max(s.top - y, 0, y - s.top - s.height));
    if (away < least) [best, least] = [i, away];
  });
  return best;
}

/** Where the tile at `i` stands while the one at `from` is held over `to`. */
export function movedAside(i: number, from: number, to: number): number {
  if (i === from) return to;
  if (from < i && i <= to) return i - 1;
  if (to <= i && i < from) return i + 1;
  return i;
}

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A copy of the item that can be moved anywhere on the screen. */
function copyOf(source: HTMLElement): HTMLElement {
  const box = source.getBoundingClientRect();
  const ghost = document.createElement('div');
  // Styles of the library hang on these classes.
  ghost.className = 'library drag-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.cssText = `left: ${box.left}px; top: ${box.top}px; width: ${box.width}px; height: ${box.height}px;`;
  const holder = document.createElement('div');
  holder.className = `${source.parentElement?.className ?? ''} drag-ghost-holder`;
  const copy = source.cloneNode(true) as HTMLElement;
  for (const name of ['data-drop-folder', 'data-drop-notebook', 'data-lifted', 'data-dragged']) copy.removeAttribute(name);
  // What is drawn on a canvas is not copied with it.
  const drawn = source.querySelectorAll('canvas');
  copy.querySelectorAll('canvas').forEach((c, i) => {
    if (drawn[i]!.width && drawn[i]!.height) c.getContext('2d')?.drawImage(drawn[i]!, 0, 0);
  });
  holder.append(copy);
  ghost.append(holder);
  document.body.append(ghost);
  return ghost;
}

/** Follows the pointer that is already down until it is lifted. */
export function startDrag(pointerId: number, at: { x: number; y: number }, source: HTMLElement, plan: DragPlan): void {
  let { x, y } = at;
  const ghost = plan.lift ? copyOf(source) : null;
  const label = document.createElement('div');
  label.className = 'drag-label';
  const hint = document.createElement('span');
  hint.className = 'drag-hint';
  if (!ghost) {
    const name = document.createElement('span');
    name.textContent = plan.name;
    label.append(name);
  }
  label.append(hint);
  document.body.append(label);

  const list = source.closest<HTMLElement>('.main, .sidebar');
  const scrolled0 = list?.scrollTop ?? 0;
  const tiles = plan.arrange?.tiles ?? [];
  const from = tiles.indexOf(source);
  // Where the places are does not change while the tiles move aside.
  const slots: Box[] = tiles.map((t) => t.getBoundingClientRect());
  let to = from;
  source.setAttribute('data-dragged', '');
  document.documentElement.setAttribute('data-dragging', '');

  const aside = (next: number) => {
    if (next === to) return;
    to = next;
    tiles.forEach((tile, i) => {
      const p = slots[movedAside(i, from, to)]!;
      const [dx, dy] = [p.left - slots[i]!.left, p.top - slots[i]!.top];
      tile.style.transition = calm() ? 'none' : 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
      tile.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
    });
  };

  let over: ReturnType<DragPlan['over']> = null;
  let seen = '';
  const look = () => {
    const where = `translate(${x - at.x}px, ${y - at.y}px)`;
    if (ghost) ghost.style.transform = where;
    label.style.transform = `translate(${x}px, ${y}px)`;
    // Nothing new under a resting pointer: nothing to measure.
    const now = `${x} ${y} ${list?.scrollTop}`;
    if (now !== seen) {
      seen = now;
      const el = document.elementFromPoint(x, y);
      const next = el && plan.over(el, x, y);
      if (next?.target !== over?.target || next?.side !== over?.side) {
        over?.target.removeAttribute('data-over');
        next?.target.setAttribute('data-over', next.side ?? '');
      }
      over = next;
      const text = next?.hint ?? '';
      if (hint.textContent !== text) hint.textContent = text;
      if (ghost) label.style.visibility = text ? '' : 'hidden';
      ghost?.toggleAttribute('data-into', !!next && !next.side);
      if (from >= 0) aside(next || (el && list && !list.contains(el)) ? from : (placeUnder(slots, x, y + list!.scrollTop - scrolled0) ?? from));
    }
    if (list) {
      const box = list.getBoundingClientRect();
      const by = x >= box.left && x <= box.right ? edgeScroll(y, box.top, box.bottom) : 0;
      if (by) list.scrollTop += by;
    }
  };
  // Once per frame: the list under a resting finger may be scrolling.
  let frame = requestAnimationFrame(function each() {
    look();
    frame = requestAnimationFrame(each);
  });

  const straighten = (atOnce: boolean) => {
    for (const tile of tiles) {
      if (atOnce) tile.style.transition = 'none';
      tile.style.transform = '';
    }
    window.setTimeout(() => tiles.forEach((t) => (t.style.transition = '')), atOnce ? 60 : 260);
  };

  const finish = (drop: boolean) => {
    cancelAnimationFrame(frame);
    if (drop) look();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    window.removeEventListener('keydown', onKey, true);
    over?.target.removeAttribute('data-over');
    document.documentElement.removeAttribute('data-dragging');
    label.remove();
    // Lifting the pointer is not a tap on what is under it.
    swallowClick(60);
    const into = drop && over;
    const placed = drop && !over && from >= 0 && to !== from;
    if (placed) {
      // The new order is there at once; the item only has to land.
      plan.arrange!.drop(to);
      straighten(true);
    } else straighten(false);
    if (into) into.drop();
    if (!ghost) {
      source.removeAttribute('data-dragged');
      return;
    }
    const slot = placed ? slots[to]! : null;
    const home = slot ?? { left: parseFloat(ghost.style.left), top: parseFloat(ghost.style.top) };
    const dx = home.left - parseFloat(ghost.style.left);
    const dy = home.top - parseFloat(ghost.style.top) - ((list?.scrollTop ?? 0) - scrolled0);
    const away = into && !into.side;
    const landing = ghost.animate(
      [{ transform: ghost.style.transform, opacity: 1 }, away ? { transform: ghost.style.transform, opacity: 0 } : { transform: `translate(${dx}px, ${dy}px)`, opacity: 1 }],
      { duration: calm() ? 0 : 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' },
    );
    ghost.setAttribute('data-landing', '');
    const done = () => {
      ghost.remove();
      // Moved into a folder: it stays out of sight until the library is read again.
      window.setTimeout(() => source.removeAttribute('data-dragged'), away ? 600 : 0);
    };
    landing.onfinish = landing.oncancel = done;
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId === pointerId) ({ clientX: x, clientY: y } = e);
  };
  const onEnd = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (e.type === 'pointerup') ({ clientX: x, clientY: y } = e);
    finish(e.type === 'pointerup');
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    finish(false);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
  window.addEventListener('keydown', onKey, true);
}

/** The click that follows the pointer going up does nothing. */
export function swallowClick(ms: number): void {
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener('click', stop, true);
  window.setTimeout(() => window.removeEventListener('click', stop, true), ms);
}
