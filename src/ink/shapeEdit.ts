import type { Stroke } from '../model/types';
import { arcPoints, arcThrough, evenly, fitArc } from './curves';
import { distance, distanceToSegment, strokePoints, type Point } from './geometry';
import { adjustShape, polylinePoints, simplify } from './shapes';

/**
 * Editing straight-edged shapes by their points, like Drawboard: a line has 2 end points, a
 * rectangle its 4 corners, a triangle / polygon one point per corner. Arcs and smooth curves have
 * points along them that bend the line.
 */
export interface ShapeVertices {
  vertices: Point[];
  closed: boolean;
  /** 4 corners at right angles: dragging a corner keeps it a rectangle. */
  rectangle: boolean;
  /** A smooth curve: its line, and where on it the points (`vertices`) are. */
  curve?: { line: Point[]; at: number[]; arc: boolean };
}

/** The points a shape is edited by, or null for freehand ink, closed curves and pictures. */
export function shapeVertices(stroke: Stroke): ShapeVertices | null {
  return straightVertices(stroke) ?? curveVertices(stroke);
}

/** A clean open curve (even pressure, evenly spaced points, no corners), as recognition makes it. */
function curveVertices(stroke: Stroke): ShapeVertices | null {
  const flat = stroke.points;
  if (stroke.tool !== 'pen' || flat.length < 30) return null;
  for (let i = 5; i < flat.length; i += 3) if (Math.abs(flat[i]! - flat[2]!) > 0.0015) return null;
  const line = strokePoints(stroke);
  const last = line.length - 1;
  let min = Infinity;
  let max = 0;
  let turned = 0;
  for (let i = 1; i <= last; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const d = distance(a, b);
    min = Math.min(min, d);
    max = Math.max(max, d);
    if (i === last) break;
    const c = line[i + 1]!;
    const turn = Math.abs(Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)));
    if (turn > 0.35) return null;
    turned += turn;
  }
  if (turned > 3.4 * Math.PI) return null; // more than recognition makes: writing
  // Stretching a curve changes its spacing; ink from a mouse or finger is only a curve if perfectly even.
  if (max > min * (stroke.hasPressure ? 5 : 1.25) || distance(line[0]!, line[last]!) < 4) return null;
  const circle = fitArc(line);
  const arc = !!circle && circle.error < 0.12;
  const count = arc ? 3 : Math.min(7, Math.max(3, Math.round(turned / (Math.PI / 2)) + 2));
  const at = Array.from({ length: count }, (_, i) => Math.round((last * i) / (count - 1)));
  return { vertices: at.map((i) => line[i]!), closed: false, rectangle: false, curve: { line, at, arc } };
}

/** Drags point `index` of a shape to `to`: where its points are then, and its new line. */
export function reshape(shape: ShapeVertices, index: number, to: Point): { vertices: Point[]; line: Point[] } {
  if (!shape.curve) {
    const vertices = dragVertex(shape, index, to);
    return { vertices, line: polylinePoints(vertices, shape.closed) };
  }
  const { line, at, arc } = shape.curve;
  const v = shape.vertices;
  const end = v.length - 1;
  if (arc) {
    const vertices = v.map((p, i) => (i === index ? { ...to } : p));
    const through = arcThrough(vertices[0]!, vertices[1]!, vertices[2]!);
    return { vertices, line: through ? arcPoints(through) : evenly([vertices[0]!, vertices[2]!]) };
  }
  let moved: Point[];
  if (index === end) moved = adjustShape('curve', line, v[end]!, to);
  else if (index === 0) moved = adjustShape('curve', [...line].reverse(), v[0]!, to).reverse();
  else {
    // The line follows near this point, less and less towards the points beside it. Pulled far, it
    // follows over a longer stretch (up to the ends), so the bend stays round instead of kinked.
    const dx = to.x - v[index]!.x;
    const dy = to.y - v[index]!.y;
    let length = 0;
    for (let i = 1; i < line.length; i++) length += distance(line[i - 1]!, line[i]!);
    const reach = (Math.hypot(dx, dy) * 3 * (line.length - 1)) / length;
    const side = [-1, 1].map((d) => Math.min(d < 0 ? at[index]! : at[end]! - at[index]!, Math.max(Math.abs(at[index + d]! - at[index]!), reach)));
    moved = line.map((p, i) => {
      const far = Math.min(1, Math.abs(i - at[index]!) / side[i < at[index]! ? 0 : 1]!);
      const k = Math.cos((far * Math.PI) / 2) ** 2;
      return { x: p.x + dx * k, y: p.y + dy * k };
    });
  }
  return { vertices: at.map((i) => moved[i]!), line: evenly(moved) };
}

/** The corners of a straight-edged shape. */
function straightVertices(stroke: Stroke): ShapeVertices | null {
  if (stroke.tool === 'image' || stroke.tool === 'text' || stroke.points.length < 6) return null;
  const pts = strokePoints(stroke);
  let vertices = simplify(pts, 0.75);
  if (vertices.length < 2 || vertices.length > 13) return null;
  // Every point must lie on the straight edges (true for snapped shapes, not handwriting).
  for (const p of pts) {
    let best = Infinity;
    for (let i = 1; i < vertices.length; i++) best = Math.min(best, distanceToSegment(p, vertices[i - 1]!, vertices[i]!));
    if (best > 0.9) return null;
  }
  const closed = vertices.length >= 4 && distance(vertices[0]!, vertices[vertices.length - 1]!) < 1;
  if (closed) vertices = vertices.slice(0, -1);
  vertices = dropStraightPoints(vertices, closed);
  if (vertices.length > 12) return null;
  // Too short to edit by its points.
  const span = Math.max(...vertices.map((v) => distance(v, vertices[0]!)));
  if (span < 8) return null;
  return { vertices, closed, rectangle: closed && vertices.length === 4 && rightAngles(vertices) };
}

/** Removes points in the middle of a straight edge (they're not corners). */
function dropStraightPoints(v: Point[], closed: boolean): Point[] {
  const out = v.slice();
  let changed = true;
  while (changed && out.length > (closed ? 3 : 2)) {
    changed = false;
    for (let i = closed ? 0 : 1; i < (closed ? out.length : out.length - 1); i++) {
      const prev = out[(i - 1 + out.length) % out.length]!;
      const next = out[(i + 1) % out.length]!;
      if (distanceToSegment(out[i]!, prev, next) < 0.75) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

function rightAngles(v: Point[]): boolean {
  return v.every((p, i) => {
    const a = v[(i + 3) % 4]!;
    const b = v[(i + 1) % 4]!;
    const ux = a.x - p.x;
    const uy = a.y - p.y;
    const wx = b.x - p.x;
    const wy = b.y - p.y;
    const cos = (ux * wx + uy * wy) / (Math.hypot(ux, uy) * Math.hypot(wx, wy) || 1);
    return Math.abs(cos) < 0.05; // within ~3° of square
  });
}

/**
 * Shape points after dragging point `index` to `to`. Rectangles stay rectangles (the opposite
 * corner stays put, sides keep their direction); other shapes just move that point.
 */
export function dragVertex(shape: ShapeVertices, index: number, to: Point): Point[] {
  const v = shape.vertices;
  if (!shape.rectangle) return v.map((p, i) => (i === index ? { ...to } : { ...p }));
  const o = (index + 2) % 4;
  const n1 = (o + 1) % 4;
  const n3 = (o + 3) % 4;
  const a = v[o]!;
  const unit = (p: Point) => {
    const len = Math.hypot(p.x - a.x, p.y - a.y) || 1;
    return { x: (p.x - a.x) / len, y: (p.y - a.y) / len };
  };
  const e1 = unit(v[n1]!);
  const e2 = unit(v[n3]!);
  const dx = to.x - a.x;
  const dy = to.y - a.y;
  const l1 = dx * e1.x + dy * e1.y;
  const l2 = dx * e2.x + dy * e2.y;
  const out = v.map((p) => ({ ...p }));
  out[n1] = { x: a.x + e1.x * l1, y: a.y + e1.y * l1 };
  out[n3] = { x: a.x + e2.x * l2, y: a.y + e2.y * l2 };
  out[index] = { x: a.x + e1.x * l1 + e2.x * l2, y: a.y + e1.y * l1 + e2.y * l2 };
  return out;
}

/** The stroke redrawn through new shape points (same pen, colour, fill and layer). */
export function strokeThrough(stroke: Stroke, vertices: Point[], closed: boolean, id: string): Stroke {
  return strokeAlong(stroke, polylinePoints(vertices, closed), id);
}

/** The stroke redrawn along a new line. */
export function strokeAlong(stroke: Stroke, pts: Point[], id: string): Stroke {
  let pressure = 0;
  let n = 0;
  for (let i = 2; i < stroke.points.length; i += 3) {
    pressure += stroke.points[i]!;
    n++;
  }
  const pr = n ? pressure / n : 0.5;
  return { ...stroke, id, points: pts.flatMap((p) => [p.x, p.y, pr]) };
}
