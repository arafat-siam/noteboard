import { describe, expect, it } from 'vitest';
import {
  angleOfDegrees,
  armTowards,
  chooseRay,
  displayDegrees,
  edgeNear,
  formatLength,
  keepOnScreen,
  projectOnEdge,
  protractorDegrees,
  snapAngle,
  uprightAngle,
  type ProtractorGuide,
  type RulerGuide,
} from './guides';

const ruler: RulerGuide = { kind: 'ruler', cx: 400, cy: 300, angle: 0, width: 80 };
const protractor: ProtractorGuide = { kind: 'protractor', cx: 400, cy: 300, angle: 0, radius: 150, arm: 35 };

describe('ruler and protractor', () => {
  it('strokes near the ruler follow its edge exactly', () => {
    const edge = edgeNear(ruler, { x: 300, y: 350 })!; // 10 px below the lower edge (y = 340)
    expect(edge).not.toBeNull();
    expect(projectOnEdge(edge, { x: 320, y: 358 })).toEqual({ x: 320, y: 340 });
    expect(projectOnEdge(edge, { x: 500, y: 343 }, 2)).toEqual({ x: 500, y: 342 });
    expect(edgeNear(ruler, { x: 300, y: 450 })).toBeNull(); // far away: normal ink
  });

  it('strokes near the protractor follow its arc', () => {
    const edge = edgeNear(protractor, { x: 400, y: 140 })!;
    const p = projectOnEdge(edge, { x: 520, y: 200 });
    expect(Math.hypot(p.x - 400, p.y - 300)).toBeCloseTo(150);
    expect(protractorDegrees(protractor, { x: 400, y: 150 })).toBe(90);
    expect(protractorDegrees(protractor, { x: 550, y: 300 })).toBe(0);
  });

  it('angles snap to 15° steps and read 0–180°', () => {
    expect(snapAngle((44 * Math.PI) / 180)).toBeCloseTo(Math.PI / 4);
    expect(snapAngle((40 * Math.PI) / 180)).toBeCloseTo((40 * Math.PI) / 180);
    expect(displayDegrees(angleOfDegrees(30))).toBe(30); // rises to the right
    expect(displayDegrees(angleOfDegrees(190))).toBe(10);
    expect(displayDegrees(angleOfDegrees(180))).toBe(0);
  });

  it('the ruler has no ends', () => {
    const edge = edgeNear(ruler, { x: 5000, y: 345 })!;
    expect(projectOnEdge(edge, { x: 6000, y: 390 })).toEqual({ x: 6000, y: 340 });
    expect(edgeNear(ruler, { x: 300, y: 330 })).not.toBeNull(); // just inside the edge
    expect(edgeNear(ruler, { x: 300, y: 300 })).toBeNull(); // in the middle of it
  });

  it('a line along the arm has exactly its angle and begins at the corner', () => {
    const at = (deg: number, r: number, off = 0) => ({ x: 400 + Math.cos(angleOfDegrees(deg)) * r, y: 300 + Math.sin(angleOfDegrees(deg)) * r + off });
    const edge = edgeNear(protractor, at(35, 80, 8))!;
    expect(edge.kind).toBe('ray');
    expect(protractorDegrees(protractor, projectOnEdge(edge, { x: 700, y: 60 }))).toBe(35);
    expect(projectOnEdge(edge, { x: 100, y: 400 })).toEqual({ x: 400, y: 300 }); // not past the corner
    // The flat side goes both ways.
    const flat = edgeNear(protractor, { x: 480, y: 306 })!;
    expect(projectOnEdge(flat, { x: 200, y: 320 }, 5)).toEqual({ x: 200, y: 300 });
  });

  it('a line from the corner takes the way it sets off', () => {
    const start = edgeNear(protractor, { x: 405, y: 296 })!;
    expect(start.kind).toBe('corner');
    expect(projectOnEdge(start, { x: 405, y: 296 })).toEqual({ x: 400, y: 300 });
    expect(chooseRay(start, { x: 408, y: 295 }).kind).toBe('corner'); // too early to tell
    const up = chooseRay(start, { x: 430, y: 276 });
    expect(protractorDegrees(protractor, projectOnEdge(up, { x: 500, y: 240 }))).toBe(35);
    expect(projectOnEdge(chooseRay(start, { x: 360, y: 302 }), { x: 300, y: 310 })).toEqual({ x: 300, y: 300 });
  });

  it('the arm, the writing and the middle stay where they can be used', () => {
    expect(armTowards(protractor, { x: 400, y: 100 })).toBe(90);
    expect(armTowards({ ...protractor, angle: angleOfDegrees(20) }, { x: 400, y: 100 })).toBe(70);
    for (const deg of [0, 80, 100, 170, 190, 260, 350]) {
      const a = uprightAngle(angleOfDegrees(deg));
      expect(Math.cos(a)).toBeGreaterThan(-1e-9);
      expect(displayDegrees(a)).toBeCloseTo(deg % 180);
    }
    expect(keepOnScreen(ruler, 300, 200)).toMatchObject({ cx: 236, cy: 136 });
  });

  it('writes lengths in centimetres or inches', () => {
    expect(formatLength(96, 'in')).toBe('1.00 in');
    expect(formatLength(96, 'cm')).toBe('2.5 cm');
  });
});
