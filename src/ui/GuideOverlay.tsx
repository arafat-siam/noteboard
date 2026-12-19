import { memo, useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  angleOfDegrees,
  armTowards,
  displayDegrees,
  edgeNear,
  getGuide,
  keepOnScreen,
  lengthUnit,
  onGuideChange,
  setGuide,
  setLengthUnit,
  snapAngle,
  uprightAngle,
  type Guide,
  type LengthUnit,
  type ProtractorGuide,
  type RulerGuide,
} from '../ink/guides';
import { isPalmSized, likelyPalm, penActiveWithin } from '../ink/penState';
import { Icon } from './Icon';

type Part = 'move' | 'turn' | 'size' | 'arm';
interface Spot {
  x: number;
  y: number;
}
interface Gesture {
  part: Part;
  guide: Guide;
  points: Map<number, Spot>;
  /** Not moving until the finger has gone a little way: taps and a resting hand change nothing. */
  moving: boolean;
  slop: number;
  /** Turning: the direction to the finger at the last move, and the angle before snapping. */
  from: number | null;
  raw: number;
  tap: (() => void) | null;
}

/** Smallest and largest protractor (client px). */
const MIN_RADIUS = 120;
const MAX_RADIUS = 520;
const STRIP = 44;

const place = (g: Guide) => setGuide(keepOnScreen(g, window.innerWidth, window.innerHeight));
const clampRadius = (r: number) => Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, r));

/** Shows the ruler or protractor and lets fingers (or a mouse) move and turn it. */
export function GuideOverlay({ scale }: { scale: number }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onGuideChange(redraw), []);
  useEffect(() => {
    const fit = () => {
      const g = getGuide();
      if (g) place(g);
      redraw();
    };
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const guide = getGuide();
  const layer = useRef<HTMLDivElement>(null);
  const touches = useRef(new Map<number, Spot>());
  const gesture = useRef<Gesture | null>(null);
  /** The angle being typed: of the ruler or the arm, or the tilt of the whole protractor. */
  const [panel, setPanel] = useState<null | 'angle' | 'tilt'>(null);

  const shown = guide?.kind;
  useEffect(() => {
    setPanel(null);
    touches.current.clear();
    gesture.current = null;
    // Like on the page: the Pencil never scrolls here and does not wait for Scribble.
    const el = layer.current;
    if (!el) return;
    const claim = (e: TouchEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('button, input')) return;
      const stylus = [...e.changedTouches].some((t) => (t as Touch & { touchType?: string }).touchType === 'stylus');
      if (stylus && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', claim, { passive: false });
    el.addEventListener('touchmove', claim, { passive: false });
    return () => {
      el.removeEventListener('touchstart', claim);
      el.removeEventListener('touchmove', claim);
    };
  }, [shown]);

  if (!guide) return null;

  const restart = (g: Guide, part: Part, moving: boolean, slop = 4, tap: Gesture['tap'] = null) => {
    gesture.current = { part, guide: g, points: new Map(touches.current), moving, slop, from: null, raw: g.angle, tap };
  };

  const begin = (part: Part, tap?: () => void) => (e: React.PointerEvent) => {
    if ((e.target as Element).closest('button')) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'pen' && part === 'move') {
      // The Pencil draws along the edges; it does not push the ruler around.
      if (edgeNear(guide, { x: e.clientX, y: e.clientY })) drawOnPage(e);
      return;
    }
    // The writing hand rests on the ruler: it must not move.
    if (e.pointerType === 'touch' && (isPalmSized(e) || penActiveWithin(300))) return;
    layer.current?.setPointerCapture(e.pointerId);
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const second = touches.current.size > 1;
    restart(guide, second ? 'move' : part, false, part === 'move' && e.pointerType === 'touch' && likelyPalm(e) ? 14 : 5, second ? null : (tap ?? null));
  };

  const move = (e: React.PointerEvent) => {
    const s = gesture.current;
    const g = getGuide();
    if (!touches.current.has(e.pointerId) || !s || !g) return;
    const p = { x: e.clientX, y: e.clientY };
    touches.current.set(e.pointerId, p);
    if (penActiveWithin(0) && e.pointerType === 'touch') {
      // Held with a finger while the Pencil draws: the ruler stays exactly where it is.
      restart(g, s.part, false, 10);
      return;
    }
    const p0 = s.points.get(e.pointerId);
    if (!p0) return;
    if (!s.moving) {
      if (Math.hypot(p.x - p0.x, p.y - p0.y) < s.slop) return;
      s.moving = true;
      s.tap = null;
    }
    const ids = [...touches.current.keys()];
    if (ids.length >= 2) {
      // Two fingers: move with their middle, turn with the line between them, and the protractor
      // also grows and shrinks with their distance.
      const [a0, b0] = [s.points.get(ids[0]!), s.points.get(ids[1]!)];
      const [a1, b1] = [touches.current.get(ids[0]!)!, touches.current.get(ids[1]!)!];
      if (!a0 || !b0) return;
      const turn = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
      const next = {
        ...s.guide,
        cx: s.guide.cx + (a1.x + b1.x - a0.x - b0.x) / 2,
        cy: s.guide.cy + (a1.y + b1.y - a0.y - b0.y) / 2,
        angle: snapAngle(s.guide.angle + turn),
      };
      if (next.kind === 'protractor') {
        const grow = Math.hypot(b1.x - a1.x, b1.y - a1.y) / Math.max(40, Math.hypot(b0.x - a0.x, b0.y - a0.y));
        next.radius = clampRadius((s.guide as ProtractorGuide).radius * grow);
      }
      place(next);
      return;
    }
    if (s.part === 'move') {
      place({ ...s.guide, cx: s.guide.cx + p.x - p0.x, cy: s.guide.cy + p.y - p0.y });
    } else if (s.part === 'turn') {
      // Right beside the middle the direction means nothing: the finger first moves outwards.
      const far = Math.hypot(p.x - g.cx, p.y - g.cy) > 24;
      const now = Math.atan2(p.y - g.cy, p.x - g.cx);
      if (far && s.from !== null) {
        const by = now - s.from;
        s.raw += by - 2 * Math.PI * Math.round(by / (2 * Math.PI));
        setGuide({ ...g, angle: snapAngle(s.raw) });
      }
      s.from = far ? now : null;
    } else if (g.kind === 'protractor') {
      if (s.part === 'arm') setGuide({ ...g, arm: armTowards(g, p) });
      else setGuide({ ...g, radius: clampRadius((s.guide as ProtractorGuide).radius + Math.hypot(p.x - g.cx, p.y - g.cy) - Math.hypot(p0.x - g.cx, p0.y - g.cy)) });
    }
  };

  const end = (e: React.PointerEvent) => {
    if (!touches.current.delete(e.pointerId)) return;
    const tap = e.type === 'pointerup' ? gesture.current?.tap : null;
    const g = getGuide();
    if (touches.current.size && g) restart(g, 'move', true);
    else gesture.current = null;
    tap?.();
  };

  const turnBy = (deg: number) => {
    const to = Math.round(displayDegrees(guide.angle) + deg);
    setGuide({ ...guide, angle: angleOfDegrees(to) });
  };
  /** Arrow keys turn the dial, the arm and the protractor by one degree. */
  const keys = (turn: (deg: number) => void, open?: () => void) => (e: React.KeyboardEvent) => {
    const by = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? -1 : 0;
    if (by) turn(by);
    else if (open && (e.key === 'Enter' || e.key === ' ')) open();
    else return;
    e.preventDefault();
  };
  const setArm = (deg: number) => guide.kind === 'protractor' && setGuide({ ...guide, arm: Math.max(0, Math.min(180, deg)) });

  const close = (
    <button className="guide-button guide-close" aria-label={guide.kind === 'ruler' ? 'Put the ruler away' : 'Put the protractor away'} onClick={() => setGuide(null)}>
      <Icon name="close" size={16} />
    </button>
  );
  const toggle = (which: 'angle' | 'tilt') => setPanel((now) => (now === which ? null : which));

  return (
    <>
      <div className="guide-layer" ref={layer} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {guide.kind === 'ruler' ? (
          <Ruler guide={guide} scale={scale} onPointerDown={begin('move')}>
            <Dial
              label="Ruler angle"
              className="ruler-dial"
              value={displayDegrees(guide.angle)}
              upright={-uprightAngle(guide.angle)}
              onPointerDown={begin('turn', () => toggle('angle'))}
              onKeyDown={keys(turnBy, () => toggle('angle'))}
            />
            {close}
          </Ruler>
        ) : (
          <Protractor guide={guide} onPointerDown={begin('move')}>
            <Dial
              label="Angle of the arm"
              className="protractor-arm"
              value={guide.arm}
              upright={-guide.angle}
              style={armSpot(guide)}
              onPointerDown={begin('arm', () => toggle('angle'))}
              onKeyDown={keys((by) => setArm(guide.arm + by), () => toggle('angle'))}
            />
            <div className="protractor-strip" style={{ top: guide.radius, width: guide.radius * 2 }} onPointerDown={begin('move')}>
              {close}
              <div
                className="guide-button"
                role="slider"
                tabIndex={0}
                aria-label="Turn the protractor"
                aria-valuenow={displayDegrees(guide.angle)}
                onPointerDown={begin('turn', () => toggle('tilt'))}
                onKeyDown={keys(turnBy, () => toggle('tilt'))}
              >
                <Icon name="sync" size={16} />
              </div>
              <div
                className="guide-button"
                role="slider"
                tabIndex={0}
                aria-label="Resize the protractor"
                aria-valuenow={Math.round(guide.radius)}
                onPointerDown={begin('size')}
                onKeyDown={keys((by) => setGuide({ ...guide, radius: clampRadius(guide.radius + by * 10) }))}
              >
                <Icon name="resize" size={16} />
              </div>
            </div>
          </Protractor>
        )}
      </div>
      {panel && (
        <AnglePanel
          key={panel}
          guide={guide}
          label={guide.kind === 'ruler' ? 'Ruler angle' : panel === 'tilt' ? 'Tilt of the protractor' : 'Angle of the arm'}
          value={guide.kind === 'protractor' && panel === 'angle' ? guide.arm : displayDegrees(guide.angle)}
          onChange={(deg) => (guide.kind === 'protractor' && panel === 'angle' ? setArm(deg) : setGuide({ ...guide, angle: angleOfDegrees(deg) }))}
          onClose={() => setPanel(null)}
        />
      )}
    </>
  );
}

/** Hands the Pencil to the page under the ruler, which draws along the edge. */
function drawOnPage(e: React.PointerEvent): void {
  const page = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.closest('.ink-page'));
  const n = e.nativeEvent;
  page?.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: n.pointerId,
      pointerType: n.pointerType,
      isPrimary: n.isPrimary,
      clientX: n.clientX,
      clientY: n.clientY,
      screenX: n.screenX,
      screenY: n.screenY,
      button: n.button,
      buttons: n.buttons,
      pressure: n.pressure,
      tiltX: n.tiltX,
      tiltY: n.tiltY,
      width: n.width,
      height: n.height,
    }),
  );
}

// ---- Ruler ------------------------------------------------------------------------------------

function Ruler({ guide, scale, onPointerDown, children }: { guide: RulerGuide; scale: number; onPointerDown: (e: React.PointerEvent) => void; children: ReactNode }) {
  // The middle is always on the screen, so this reaches past every edge at any angle.
  const half = Math.ceil(Math.hypot(window.innerWidth, window.innerHeight)) + 40;
  return (
    <div
      className="ruler"
      role="group"
      aria-label={`Ruler, ${displayDegrees(guide.angle)} degrees`}
      style={{
        width: half * 2,
        height: guide.width,
        transform: `translate(${guide.cx - half}px, ${guide.cy - guide.width / 2}px) rotate(${uprightAngle(guide.angle)}rad)`,
      }}
      onPointerDown={onPointerDown}
    >
      <RulerScale half={half} height={guide.width} scale={scale} unit={lengthUnit()} />
      {children}
    </div>
  );
}

/** The marks along both edges, counted from the dial in both directions. */
const RulerScale = memo(function RulerScale({ half, height, scale, unit }: { half: number; height: number; scale: number; unit: LengthUnit }) {
  const perWhole = unit === 'in' ? 16 : 10;
  const whole = (unit === 'in' ? 96 : 96 / 2.54) * scale;
  const step = whole / perWhole;
  // Zoomed out, marks and numbers that would run together are left out.
  const every = [1, 2, 5, 8, 10, 16].find((n) => perWhole % n === 0 && step * n >= 3.5) ?? perWhole;
  const numbers = [1, 2, 5, 10, 20].find((n) => whole * n >= 26) ?? 50;
  let path = '';
  const texts: JSX.Element[] = [];
  const count = Math.floor(half / step);
  for (let i = -count; i <= count; i++) {
    if (i % every) continue;
    const x = half + i * step;
    const h = i % perWhole === 0 ? 14 : i % (perWhole / 2) === 0 ? 10 : unit === 'in' && i % 4 === 0 ? 8 : 5;
    path += `M${x.toFixed(2)} 0V${h}M${x.toFixed(2)} ${height}V${height - h}`;
    const n = Math.abs(i / perWhole);
    // Nothing under the dial.
    if (i % (perWhole * numbers) === 0 && Math.abs(x - half) > 36)
      texts.push(
        <text key={i} x={x} y={25}>
          {n}
        </text>,
        <text key={`b${i}`} x={x} y={height - 17}>
          {n}
        </text>,
      );
  }
  return (
    <svg className="ruler-ticks" width={half * 2} height={height} aria-hidden="true">
      <path d={path} />
      {texts}
    </svg>
  );
});

/** A round handle that shows its angle: drag it to turn, tap it to type. */
function Dial(props: {
  label: string;
  className: string;
  value: number;
  /** Turns the number back to level. */
  upright: number;
  style?: CSSProperties;
  onPointerDown: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  return (
    <div
      className={`guide-dial ${props.className}`}
      role="slider"
      tabIndex={0}
      aria-label={`${props.label}. Drag to turn, tap to type.`}
      aria-valuemin={0}
      aria-valuemax={180}
      aria-valuenow={props.value}
      style={props.style}
      onPointerDown={props.onPointerDown}
      onKeyDown={props.onKeyDown}
    >
      <span style={{ transform: `rotate(${props.upright}rad)` }}>{props.value}°</span>
    </div>
  );
}

// ---- Protractor -------------------------------------------------------------------------------

/** How far outside the round edge the arm's handle sits. */
const ARM_OUT = 34;
function armSpot(g: ProtractorGuide): CSSProperties {
  const a = angleOfDegrees(g.arm);
  return { left: g.radius + Math.cos(a) * (g.radius + ARM_OUT), top: g.radius + Math.sin(a) * (g.radius + ARM_OUT) };
}

function Protractor({ guide, onPointerDown, children }: { guide: ProtractorGuide; onPointerDown: (e: React.PointerEvent) => void; children: ReactNode }) {
  const r = guide.radius;
  const arm = angleOfDegrees(guide.arm);
  return (
    <div
      className="protractor"
      role="group"
      aria-label={`Protractor, arm at ${guide.arm} degrees`}
      style={{
        width: r * 2,
        height: r + STRIP,
        transform: `translate(${guide.cx - r}px, ${guide.cy - r}px) rotate(${guide.angle}rad)`,
        transformOrigin: `${r}px ${r}px`,
      }}
    >
      <svg width={r * 2} height={r + STRIP} className="protractor-svg" aria-hidden="true">
        <path
          d={`M0 ${r}A${r} ${r} 0 0 1 ${r * 2} ${r}V${r + STRIP - 14}a14 14 0 0 1 -14 14H14a14 14 0 0 1 -14 -14Z`}
          className="protractor-body"
          onPointerDown={onPointerDown}
        />
        <ProtractorScale r={r} />
        <path className="protractor-turn" d={`M${r + 34} ${r}A34 34 0 0 0 ${r + Math.cos(arm) * 34} ${r + Math.sin(arm) * 34}`} />
        <line className="protractor-line" x1={r} y1={r} x2={r + Math.cos(arm) * (r + ARM_OUT)} y2={r + Math.sin(arm) * (r + ARM_OUT)} />
        <circle cx={r} cy={r} r={3.5} />
      </svg>
      {children}
    </div>
  );
}

const ProtractorScale = memo(function ProtractorScale({ r }: { r: number }) {
  let path = '';
  const texts: JSX.Element[] = [];
  const fine = r >= 180 ? 1 : 5;
  const numbers = r >= 170 ? 10 : 30;
  for (let d = 0; d <= 180; d += fine) {
    const a = angleOfDegrees(d);
    const len = d % 10 === 0 ? 14 : d % 5 === 0 ? 10 : 5;
    const at = (q: number) => `${(r + Math.cos(a) * q).toFixed(2)} ${(r + Math.sin(a) * q).toFixed(2)}`;
    path += `M${at(r)}L${at(r - len)}`;
    if (d % numbers === 0 && d > 0 && d < 180)
      texts.push(
        <text key={d} x={r + Math.cos(a) * (r - 24)} y={r + Math.sin(a) * (r - 24) + 3.5}>
          {d}
        </text>,
      );
  }
  return (
    <>
      <path d={path} className="protractor-marks" />
      <line x1={0} y1={r} x2={r * 2} y2={r} />
      {texts}
    </>
  );
});

// ---- Typing an angle --------------------------------------------------------------------------

const PRESETS = [0, 30, 45, 60, 90];

function AnglePanel({ guide, label, value, onChange, onClose }: { guide: Guide; label: string; value: number; onChange: (deg: number) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    // Above the middle of the guide, or below it when there is no room; it then stays there.
    const box = ref.current!.getBoundingClientRect();
    const gap = guide.kind === 'ruler' ? 60 : STRIP + 12;
    const above = guide.cy - gap - box.height;
    const below = guide.cy + gap;
    const top = guide.kind === 'ruler' && above > 80 ? above : below + box.height < window.innerHeight - 12 ? below : Math.max(80, above);
    setSpot({ left: Math.max(12, Math.min(window.innerWidth - box.width - 12, guide.cx - box.width / 2)), top });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.('.guide-panel, .guide-layer')) close.current();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, []);

  const set = (deg: number) => {
    setDraft(null);
    onChange(deg);
  };
  const unit = lengthUnit();
  return (
    <div
      className="guide-panel"
      ref={ref}
      role="dialog"
      aria-label={label}
      style={spot ?? { visibility: 'hidden' }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="field-label">{label}</div>
      <div className="guide-value">
        <button aria-label="One degree less" onClick={() => set(Math.ceil(value) - 1)}>
          <Icon name="minus" size={18} />
        </button>
        <label>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${label} in degrees`}
            value={draft ?? String(value)}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              setDraft(e.target.value);
              const deg = parseFloat(e.target.value.replace(',', '.'));
              if (Number.isFinite(deg) && deg >= 0 && deg <= 180) onChange(Math.round(deg * 10) / 10);
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => e.key === 'Enter' && onClose()}
          />
          °
        </label>
        <button aria-label="One degree more" onClick={() => set(Math.floor(value) + 1)}>
          <Icon name="plus" size={18} />
        </button>
      </div>
      <div className="guide-presets">
        {PRESETS.map((deg) => (
          <button key={deg} className={value === deg ? 'on' : ''} onClick={() => set(deg)}>
            {deg}°
          </button>
        ))}
      </div>
      <div className="segmented" role="group" aria-label="Unit of length">
        {(['cm', 'in'] as const).map((u) => (
          <button key={u} className={unit === u ? 'on' : ''} aria-pressed={unit === u} onClick={() => setLengthUnit(u)}>
            {u === 'cm' ? 'Centimetres' : 'Inches'}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Puts the ruler or protractor on screen (or away again). */
export function toggleGuide(kind: Guide['kind']): void {
  if (getGuide()?.kind === kind) {
    setGuide(null);
    return;
  }
  const { innerWidth: w, innerHeight: h } = window;
  if (kind === 'ruler') place({ kind, cx: w / 2, cy: h / 2, angle: 0, width: 92 });
  else place({ kind, cx: w / 2, cy: h / 2 + 100, angle: 0, radius: clampRadius(Math.min(240, w * 0.34, h * 0.36)), arm: 45 });
}
