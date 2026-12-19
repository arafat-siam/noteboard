/**
 * Finished shapes: what shape recognition and the Shapes tool make, as opposed to handwriting.
 * They are stored as plain strokes, but must not be smoothed like handwriting: that rounded every
 * corner except the one where the line starts and ends. They are told apart by their points, so
 * shapes already in people's notes are drawn correctly too.
 */

/** Corners turn at least this much at one point; the points of a curve turn less than SMOOTH. */
const CORNER = (25 * Math.PI) / 180;
const SMOOTH = (15 * Math.PI) / 180;
/** Straight pieces are at least this long (page units): shorter ones are somebody's handwriting. */
const MIN_PIECE = 3;

/** One pressure all along. A Pencil's pressure is never perfectly even. */
function evenPressure(points: number[]): boolean {
  const p = points[2]!;
  for (let i = 5; i < points.length; i += 3) if (Math.abs(points[i]! - p) > 0.0015) return false;
  return true;
}

/** A finished shape that ends exactly where it starts (its ends must not taper). */
export function isClosedShape(points: number[]): boolean {
  const n = points.length;
  return n >= 12 && Math.hypot(points[0]! - points[n - 3]!, points[1]! - points[n - 2]!) < 0.05 && evenPressure(points);
}

/**
 * A finished shape with corners. `hasPressure` false is a mouse or finger, whose ink always has
 * even pressure: there the pieces must also be perfectly straight with evenly spaced points.
 */
export function hasCorners(points: number[], hasPressure: boolean): boolean {
  if (points.length < 9 || !evenPressure(points)) return false;
  let corners = 0;
  let piece = 0;
  let step = -1;
  for (let i = 3; i + 2 < points.length; i += 3) {
    const ax = points[i]! - points[i - 3]!;
    const ay = points[i + 1]! - points[i - 2]!;
    const a = Math.hypot(ax, ay);
    if (!a) return false;
    piece += a;
    if (!hasPressure) {
      if (step >= 0 && Math.abs(a - step) > 0.06) return false;
      step = a;
    }
    if (i + 5 >= points.length) break;
    const bx = points[i + 3]! - points[i]!;
    const by = points[i + 4]! - points[i + 1]!;
    const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
    if (turn > CORNER) {
      if (piece < MIN_PIECE) return false;
      corners++;
      piece = 0;
      step = -1;
    } else if (hasPressure ? turn > SMOOTH : (turn * a) / 2 > 0.04) return false;
  }
  // A closed shape also has the corner where it starts.
  return piece >= MIN_PIECE && corners > 0;
}
