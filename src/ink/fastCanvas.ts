/**
 * Optional 120 Hz ink ("High refresh ink", off by default).
 *
 * Safari puts page changes on screen about 60 times a second, even on a 120 Hz iPad. A canvas
 * handed over to an OffscreenCanvas is reported to be exempt: what is drawn on it is shown
 * without waiting for the page. The screen itself only speeds up while something moves on it,
 * so a tiny, practically invisible element moves while the Pencil writes.
 * Based on https://rida.dev/blog/bypassing-ios-safari-60-fps-limit — it can only be judged on an
 * iPad, hence the switch.
 */

const surfaces = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();

export const fastInkSupported = (): boolean =>
  typeof HTMLCanvasElement !== 'undefined' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype;

/**
 * What to size and draw on for this canvas element. Handing over can't be undone, so the element
 * must be a new one when the setting changes (InkPage gives it another key).
 */
export function surfaceOf(el: HTMLCanvasElement, fast: boolean): HTMLCanvasElement {
  const known = surfaces.get(el);
  if (known) return known;
  if (!fast || !fastInkSupported()) return el;
  // Only width, height and the 2d context are used, which both kinds of canvas share.
  const surface = el.transferControlToOffscreen() as unknown as HTMLCanvasElement;
  surfaces.set(el, surface);
  return surface;
}

/** Sizes a surface; 0 frees its memory. Returns whether the size changed (which clears it). */
export function sizeSurface(surface: HTMLCanvasElement, width: number, height: number): boolean {
  // An OffscreenCanvas of size 0 never shows its (empty) picture, so the old one would stay.
  const least = surface instanceof HTMLCanvasElement ? 0 : 1;
  const w = Math.max(least, width);
  const h = Math.max(least, height);
  if (surface.width === w && surface.height === h) return false;
  surface.width = w;
  surface.height = h;
  if (least && !width) surface.getContext('2d')?.clearRect(0, 0, 1, 1);
  return true;
}

let mover: HTMLElement | null = null;
let until = 0;
let timer: number | null = null;
let down = false;

/** Keeps the screen at its full refresh rate for the next moment. */
export function keepScreenFast(): void {
  until = performance.now() + 700;
  if (timer != null) return;
  if (!mover) {
    mover = document.createElement('div');
    mover.className = 'screen-mover';
    mover.setAttribute('aria-hidden', 'true');
    mover.innerHTML = '<i></i>';
    document.body.appendChild(mover);
  }
  mover.hidden = false;
  const tick = () => {
    if (performance.now() > until) {
      timer = null;
      if (mover) mover.hidden = true;
      return;
    }
    down = !down;
    mover!.scrollTo({ top: down ? 4000 : 0, behavior: 'smooth' });
    timer = window.setTimeout(tick, 300);
  };
  tick();
}
