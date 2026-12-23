/**
 * Drag and drop by pointer, so it works the same with a finger, the Pencil and a mouse. (The
 * browser's own drag and drop needs a long press on the iPad, where the menu opens.)
 */
export interface DragPlan {
  /** Written on the small label under the pointer. */
  name: string;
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

/** Follows the pointer that is already down until it is lifted. */
export function startDrag(pointerId: number, at: { x: number; y: number }, source: HTMLElement, plan: DragPlan): void {
  const label = document.createElement('div');
  label.className = 'drag-label';
  const name = document.createElement('span');
  name.textContent = plan.name;
  const hint = document.createElement('span');
  hint.className = 'drag-hint';
  label.append(name, hint);
  document.body.append(label);
  source.setAttribute('data-dragged', '');
  document.documentElement.setAttribute('data-dragging', '');

  let { x, y } = at;
  let over: ReturnType<DragPlan['over']> = null;
  const look = () => {
    const el = document.elementFromPoint(x, y);
    const next = el && plan.over(el, x, y);
    if (next?.target !== over?.target || next?.side !== over?.side) {
      over?.target.removeAttribute('data-over');
      next?.target.setAttribute('data-over', next.side ?? '');
    }
    over = next;
    hint.textContent = next?.hint ?? '';
    const list = el?.closest('.main, .sidebar');
    if (list) {
      const box = list.getBoundingClientRect();
      const by = edgeScroll(y, box.top, box.bottom);
      if (by) list.scrollTop += by;
    }
    label.style.transform = `translate(${x}px, ${y}px)`;
  };
  // Once per frame: the list under a resting finger may be scrolling.
  let frame = requestAnimationFrame(function each() {
    look();
    frame = requestAnimationFrame(each);
  });

  const finish = (drop: boolean) => {
    cancelAnimationFrame(frame);
    if (drop) look();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    window.removeEventListener('keydown', onKey, true);
    over?.target.removeAttribute('data-over');
    source.removeAttribute('data-dragged');
    document.documentElement.removeAttribute('data-dragging');
    label.remove();
    // Lifting the pointer is not a tap on what is under it.
    const noClick = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('click', noClick, true);
    window.setTimeout(() => window.removeEventListener('click', noClick, true), 60);
    if (drop) over?.drop();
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
