import type { Stroke } from '../model/types';
import { edgeScroll } from '../ui/dnd';
import { boundsOf, strokePoints, type Point } from './geometry';
import { withInk } from './inkTheme';
import { drawStrokes } from './render';

/**
 * With two notebooks side by side, selected ink and pictures can be dragged onto the other one.
 * That makes a copy there, and the original stays where it was: nothing has to be taken off one
 * page and saved on another, so no ink can be lost on the way, and each side undoes its own part.
 */

/** Asks the page under the pointer how it is shown; with `drop`, to take the copy. */
export const INK_DRAG = 'noteboard-ink-drag';
export interface InkDrag {
  strokes: Stroke[];
  /** Where the middle of the ink belongs (client px). It follows the pointer at the page's scale. */
  centre: (scale: number) => Point;
  drop: boolean;
  /** Filled in by the page. */
  page?: { scale: number; dark: boolean };
}

/** A page took something from the other side: its side is now the one in use (detail: the page). */
export const SIDE_USED = 'noteboard-side-used';

/** The picture that follows the pointer is never sharper than this many pixels. */
const MAX_PIXELS = 4e6;

export class DragAcross {
  private x = 0;
  private y = 0;
  private frame = 0;
  private ghost: HTMLDivElement | null = null;
  private look = '';
  private target: Element | null = null;
  private readonly bounds;
  private readonly own: DOMRect;
  /** From the spot that was taken hold of to the middle of the ink (page units). */
  private readonly reach: Point;

  /** Missing when only one notebook is on the screen. */
  static from(page: Element, strokes: Stroke[], grabbed: Point): DragAcross | null {
    const side = page.closest('.side');
    const other = side?.parentElement?.querySelectorAll(':scope > .side:not([data-away])').length === 2;
    return side && other && strokes.length ? new DragAcross(side, strokes, grabbed) : null;
  }

  private constructor(
    private readonly side: Element,
    private readonly strokes: Stroke[],
    grabbed: Point,
  ) {
    this.own = side.getBoundingClientRect();
    this.bounds = boundsOf(strokes.flatMap(strokePoints));
    this.reach = { x: this.bounds.x + this.bounds.width / 2 - grabbed.x, y: this.bounds.y + this.bounds.height / 2 - grabbed.y };
  }

  /** Follows the pointer. True while it is outside its own side. */
  move(x: number, y: number): boolean {
    this.x = x;
    this.y = y;
    const r = this.own;
    const across = x < r.left || x > r.right || y < r.top || y > r.bottom;
    if (across && !this.frame) this.follow();
    else if (!across && this.frame) this.stop();
    return across;
  }

  /** The pointer was lifted (or cancelled). True when the other page took a copy. */
  end(drop: boolean): boolean {
    if (!this.frame) return false;
    if (drop) this.show();
    const target = this.target;
    this.stop();
    if (!drop || !target) return false;
    target.dispatchEvent(new CustomEvent<InkDrag>(INK_DRAG, { detail: this.request(true) }));
    window.dispatchEvent(new CustomEvent(SIDE_USED, { detail: target }));
    return true;
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ghost?.remove();
    this.ghost = null;
    this.look = '';
    this.target = null;
  }

  /** Once per frame: the pages under a resting pointer may be scrolling. */
  private follow = (): void => {
    this.show();
    this.frame = requestAnimationFrame(this.follow);
  };

  private request(drop: boolean): InkDrag {
    return { strokes: this.strokes, drop, centre: (scale) => ({ x: this.x + this.reach.x * scale, y: this.y + this.reach.y * scale }) };
  }

  private show(): void {
    const under = document.elementFromPoint(this.x, this.y);
    const side = under?.closest('.side');
    const other = side && side !== this.side ? under : null;
    const list = other?.closest('.pages-scroll');
    if (list) {
      const box = list.getBoundingClientRect();
      const by = edgeScroll(this.y, box.top, box.bottom);
      if (by) list.scrollTop += by;
    }
    const target = other?.closest('.ink-page') ?? null;
    const ask = this.request(false);
    target?.dispatchEvent(new CustomEvent<InkDrag>(INK_DRAG, { detail: ask }));
    this.target = ask.page ? target : null;
    if (ask.page) this.draw(ask.page);
    if (!this.ghost) return;
    this.ghost.toggleAttribute('data-nowhere', !this.target);
    const at = ask.centre(Number(this.ghost.dataset.scale));
    this.ghost.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
  }

  /** The ink as large and in the colours it will have on that page. */
  private draw({ scale, dark }: { scale: number; dark: boolean }): void {
    const look = `${scale}|${dark}`;
    if (look === this.look) return;
    this.look = look;
    const pad = 24;
    const { x, y, width, height } = this.bounds;
    const w = width + pad * 2;
    const h = height + pad * 2;
    const k = Math.min(scale * Math.min(window.devicePixelRatio || 1, 2), Math.sqrt(MAX_PIXELS / (w * h)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * k);
    canvas.height = Math.ceil(h * k);
    canvas.style.width = `${w * scale}px`;
    canvas.style.height = `${h * scale}px`;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(k, 0, 0, k, (pad - x) * k, (pad - y) * k);
      withInk(dark, () => drawStrokes(ctx, this.strokes));
    }
    if (!this.ghost) {
      this.ghost = document.createElement('div');
      this.ghost.className = 'ink-ghost';
      document.body.append(this.ghost);
    }
    const hint = document.createElement('span');
    hint.textContent = 'Copy here';
    this.ghost.dataset.scale = String(scale);
    this.ghost.replaceChildren(canvas, hint);
  }
}
