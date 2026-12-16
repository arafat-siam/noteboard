/**
 * Steadies the Pencil while it writes. Slow, small writing shows the digitizer's noise and the
 * hand's tremor most, so slow movement is smoothed and fast movement is left alone (a "One Euro"
 * filter). The smoothing lets go in step with speed, which keeps the ink within about one screen
 * pixel of the tip and small letters round. Works in screen pixels, so zooming in to write gives
 * the same steadiness. The end of the line is always the true position (see InkPage).
 */

/** Smoothing when almost still (Hz): lower is steadier, but follows tiny moves later. */
const MIN_CUTOFF = 6;
/** How quickly it lets go with speed (Hz per px/s). */
const BETA = 0.5;
/** Apparent speed that is only noise (px/s). */
const NOISE_SPEED = 25;
/** Smoothing of the speed estimate (Hz). */
const SPEED_CUTOFF = 30;
/**
 * The speed counts for this long after it drops (s). At a sharp corner the movement stops for an
 * instant; smoothing harder right there would round the corner off.
 */
const SPEED_HOLD = 0.05;
/** The Pencil's sample spacing: the least time assumed between samples (ms). */
const TICK_MS = 1000 / 240;

const alpha = (seconds: number, hz: number) => 1 / (1 + 1 / (2 * Math.PI * hz * seconds));

export class InkFilter {
  private rawX: number;
  private rawY: number;
  private x: number;
  private y: number;
  private dx = 0;
  private dy = 0;
  private speed = 0;
  private t: number;

  constructor(x: number, y: number, time: number) {
    this.rawX = this.x = x;
    this.rawY = this.y = y;
    this.t = time;
  }

  /** The time of each sample of one event. Safari may give them all the same one: spread those. */
  times(stamps: number[]): number[] {
    const n = stamps.length;
    const last = stamps[n - 1]!;
    if (n < 2 || last !== stamps[0]) return stamps;
    const step = Math.max(0, last - this.t) / n;
    return stamps.map((_, i) => last - step * (n - 1 - i));
  }

  add(x: number, y: number, time: number): { x: number; y: number } {
    const dt = Math.max(time - this.t, TICK_MS) / 1000;
    this.t = Math.max(this.t, time);
    const s = alpha(dt, SPEED_CUTOFF);
    this.dx += ((x - this.rawX) / dt - this.dx) * s;
    this.dy += ((y - this.rawY) / dt - this.dy) * s;
    this.rawX = x;
    this.rawY = y;
    const speed = Math.max(0, Math.hypot(this.dx, this.dy) - NOISE_SPEED);
    this.speed = Math.max(speed, this.speed * Math.exp(-dt / SPEED_HOLD));
    const a = alpha(dt, MIN_CUTOFF + BETA * this.speed);
    this.x += (x - this.x) * a;
    this.y += (y - this.y) * a;
    return { x: this.x, y: this.y };
  }
}
