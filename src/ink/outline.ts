import { getStroke, getStrokeOutlinePoints, type StrokeOptions } from 'perfect-freehand';
import type { InputPoint } from './smoothing';

/**
 * The outline of a line, true to the hand at any zoom.
 *
 * perfect-freehand simplifies by fixed page distances: it skips the start of a line until it is
 * as long as the pen is wide, draws the last 3 units straight and drops outline points closer
 * than about half the pen's width. Nobody sees that at 100%, but written at 259% it cut the hooks
 * off letters and made the tip wriggle. So the centre line is followed here, sample by sample,
 * and handed over enlarged, which shrinks those distances to nothing.
 */
const ENLARGE = 24;
/** Detail of the outline in page units: finer than a screen pixel can show at any zoom. */
const DETAIL = 0.22;
/** The pen turns around corners in steps of at most this angle, so they come out round. */
const TURN = Math.PI / 15;

type StrokePoint = Parameters<typeof getStrokeOutlinePoints>[0][number];

export function lineOutline(input: InputPoint[], options: StrokeOptions & { size: number }): number[][] {
  // Dots and the like: the library's round dot is just right.
  if (input.length < 3) return getStroke(input, options);
  const follow = 0.15 + (1 - (options.streamline ?? 0)) * 0.85;
  const points: StrokePoint[] = [];
  let [x, y] = input[0]!;
  let length = 0;
  points.push({ point: [x * ENLARGE, y * ENLARGE], pressure: input[0]![2], vector: [1, 1], distance: 0, runningLength: 0 });
  for (let i = 1; i < input.length; i++) {
    const [ix, iy, pressure] = input[i]!;
    // The end is always the true position: while writing, that is the Pencil's tip.
    const t = i === input.length - 1 ? 1 : follow;
    const nx = x + (ix - x) * t;
    const ny = y + (iy - y) * t;
    const d = Math.hypot(nx - x, ny - y);
    if (d < 1e-4) continue;
    length += d;
    points.push({
      point: [nx * ENLARGE, ny * ENLARGE],
      pressure,
      vector: [(x - nx) / d, (y - ny) / d],
      distance: d * ENLARGE,
      runningLength: length * ENLARGE,
    });
    x = nx;
    y = ny;
  }
  if (points.length < 3) return getStroke(input, options);
  points[0]!.vector = points[1]!.vector;
  const turned = withTurns(points);
  const enlarge = (end: StrokeOptions['start']) => ({ ...end, taper: typeof end?.taper === 'number' ? end.taper * ENLARGE : end?.taper });
  const outline = getStrokeOutlinePoints(turned, {
    ...options,
    size: options.size * ENLARGE,
    smoothing: DETAIL / options.size,
    start: enlarge(options.start),
    end: enlarge(options.end),
  });
  return outline.map((p) => [p[0]! / ENLARGE, p[1]! / ENLARGE]);
}

/** Where the line changes direction, repeats the point while the pen turns to the new one. */
function withTurns(points: StrokePoint[]): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    out.push(p);
    const next = points[i + 1];
    if (!next || i === 0) continue;
    const [ax, ay] = p.vector as [number, number];
    const [bx, by] = next.vector as [number, number];
    const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    const steps = Math.ceil(Math.abs(turn) / TURN);
    for (let k = 1; k < steps; k++) {
      const c = Math.cos((turn * k) / steps);
      const n = Math.sin((turn * k) / steps);
      out.push({ ...p, distance: 0, vector: [ax * c - ay * n, ax * n + ay * c] });
    }
  }
  return out;
}
