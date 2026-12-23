import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { isPhone } from './device';
import type { ToolKind, ToolSettings } from '../ink/InkPage';
import { BRUSHES, BRUSH_ORDER, HIGHLIGHTER_OPACITY, resolveBrush, type BrushKind } from '../ink/brushes';
import {
  ERASER_SIZE_RANGE,
  HIGHLIGHTER_COLORS,
  HIGHLIGHTER_SIZE_RANGE,
  LASER_COLORS,
  MAX_SLOTS,
  PEN_COLORS,
  PEN_SIZE_RANGE,
  quickColorsOf,
  type QuickColors,
  SHAPE_SIZE_RANGE,
  TAPE_COLORS,
  TAPE_SIZE_RANGE,
  type PenSlot,
} from '../ink/palette';
import { Slider } from '../ink/Slider';
import { drawStroke } from '../ink/render';
import { SHAPE_TOOLS } from '../ink/shapeTool';
import { TEXT_FONT_ORDER, TEXT_FONTS } from '../ink/text';
import { ITEM_KINDS } from '../ink/selection';
import type { PenStyle, Stroke } from '../model/types';
import { DashSample, Icon, ShapeGlyph, type IconName } from './Icon';
import { FavoriteColors } from './FavoriteColors';
import { PenIcon, type PenIconKind } from './PenIcon';
import type { ToolPreset } from '../ink/presets';
import { endOf, shownItems, TOOLBAR_ITEMS, type ToolbarItem } from '../ink/toolbar';
import type { Guide } from '../ink/guides';
import { displayColor } from '../ink/inkTheme';
import { samplePaper } from './EditorBar';
import { MenuItem, MenuSeparator } from './Menu';

export type PaletteSide = 'top' | 'bottom' | 'left' | 'right';
export type PaletteStyle = 'floating' | 'docked';
export interface PaletteLayout {
  style: PaletteStyle;
  side: PaletteSide;
  /** Like Drawboard: a finger tap on empty space hides the top bar and shrinks the tools. */
  tapHidesBars?: boolean;
}

const LAYOUT_KEY = 'noteboard.palette.layout';
/** Phones have their own: reading first, toolbar at the bottom. */
const PHONE_LAYOUT_KEY = 'noteboard.palette.layout.phone';
const OLD_DOCK_KEY = 'noteboard.palette.dock';
const MINIMIZED_KEY = 'noteboard.palette.minimized';

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

/** Toolbar style and position, remembered on this device. */
export function usePaletteLayout(): [PaletteLayout, (l: PaletteLayout) => void] {
  const [key] = useState(() => (isPhone() ? PHONE_LAYOUT_KEY : LAYOUT_KEY));
  const [layout, setLayout] = useState<PaletteLayout>(() => {
    try {
      const saved = JSON.parse(readStorage(key) ?? 'null') as PaletteLayout | null;
      if (saved && ['top', 'bottom', 'left', 'right'].includes(saved.side)) return saved;
    } catch {
      /* fall through */
    }
    const old = key === LAYOUT_KEY ? readStorage(OLD_DOCK_KEY) : null;
    return { style: 'floating', side: old === 'top' ? 'top' : 'bottom' };
  });
  return [
    layout,
    (l) => {
      setLayout(l);
      writeStorage(key, JSON.stringify(l));
    },
  ];
}

interface Props {
  settings: ToolSettings;
  update: (patch: Partial<ToolSettings>) => void;
  selectSlot: (id: string) => void;
  updateSlot: (patch: Partial<PenSlot>) => void;
  addSlot: () => void;
  removeSlot: (id: string) => void;
  selectTool: (tool: ToolKind) => void;
  /** What is in the toolbar, in order (Customize toolbar). */
  toolbar: ToolbarItem[];
  onCustomize: () => void;
  /** The user's own quick colours (missing: the standard ones). */
  quickColors?: QuickColors;
  onQuickColors: (colors: QuickColors | undefined) => void;
  history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean };
  /** The ruler or protractor on the page. */
  guide: Guide['kind'] | null;
  onGuide: (kind: Guide['kind']) => void;
  layout: PaletteLayout;
  setLayout: (layout: PaletteLayout) => void;
  /** Select everything on the page on screen. */
  onSelectAll?: () => void;
  /** The bars are hidden (tap on empty space): show only the small pen button. */
  barsHidden?: boolean;
  /** The Back button is in the bottom left corner: a toolbar at the bottom leaves room for it. */
  backShown?: boolean;
  /** Moves a pen to another place in the tray (drag to reorder). */
  moveSlot?: (id: string, toIndex: number) => void;
  /** The small pen button was tapped while the bars are hidden. */
  onShowBars?: () => void;
  /** Toolbar presets (named sets of pens). */
  presets?: ToolPreset[];
  presetId?: string | null;
  defaultPresetId?: string | null;
  presetActions?: {
    switchTo: (id: string) => void;
    create: () => void;
    rename: (id: string) => void;
    setDefault: (id: string) => void;
    remove: (id: string) => void;
  };
}

type Popover = 'slot' | 'eraser' | 'lasso' | 'text' | 'shape' | 'tape' | 'laser' | 'tools' | 'more' | 'presets' | 'color';

export const TOOL_ICONS: Record<Exclude<ToolKind, 'pen' | 'highlighter'>, IconName> = {
  eraser: 'eraser',
  lasso: 'lasso',
  text: 'text',
  shape: 'shapes',
  tape: 'tape',
  laser: 'laser',
  hand: 'hand',
};

/** Name and icon of everything the toolbar can hold. */
export const ITEM_LOOK: Record<ToolbarItem, { label: string; icon: IconName }> = {
  pens: { label: 'Pens', icon: 'pen' },
  hand: { label: 'Hand', icon: 'hand' },
  eraser: { label: 'Eraser', icon: 'eraser' },
  lasso: { label: 'Lasso', icon: 'lasso' },
  text: { label: 'Text', icon: 'text' },
  shape: { label: 'Shapes', icon: 'shapes' },
  tape: { label: 'Tape', icon: 'tape' },
  laser: { label: 'Laser pointer', icon: 'laser' },
  ruler: { label: 'Ruler', icon: 'ruler' },
  protractor: { label: 'Protractor', icon: 'protractor' },
  history: { label: 'Undo, redo', icon: 'undo' },
  colors: { label: 'Quick colours', icon: 'palette' },
};

export const slotIcon = (slot: PenSlot): PenIconKind => (slot.kind === 'highlighter' ? 'highlighter' : slot.brush);

/** The colour's hex code, to type or copy. */
function HexField({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  return (
    <label className="hex-field">
      <span>Hex</span>
      <input
        value={hex}
        maxLength={7}
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => {
          const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
          setHex(v);
          if (/^#[0-9a-f]{6}$/i.test(v)) onChange(v.toLowerCase());
        }}
      />
    </label>
  );
}

/** Colour swatches plus a picker for any colour (and, unless `hex` is off, its hex code). */
function ColorPicker({ colors, value, onChange, label = 'Colour', hex = true, ink = true }: { colors: string[]; value: string; onChange: (c: string) => void; label?: string; hex?: boolean; /** Pen, text and shape colours look as on the page; highlighter, tape and laser are the same on night pages. */ ink?: boolean }) {
  return (
    <div className="color-picker">
      <div className="color-grid" role="group" aria-label={label}>
        {colors.map((c) => (
          <button
            key={c}
            className={`color-dot ${c.toLowerCase() === value.toLowerCase() ? 'selected' : ''}`}
            // Black shows white on night pages.
            style={{ background: ink ? displayColor(c) : c }}
            aria-label={`${label} ${c}`}
            onClick={() => onChange(c)}
          />
        ))}
        <label className="color-dot custom" aria-label={`Custom ${label.toLowerCase()}`}>
          <input type="color" value={value.length === 7 ? value : '#000000'} onChange={(e) => onChange(e.target.value)} />
        </label>
        <FavoriteColors standard={colors} value={value} onChange={onChange} className="color-dot" shown={ink ? displayColor : undefined} label={label} />
      </div>
      {hex && <HexField value={value} onChange={onChange} />}
    </div>
  );
}

/** A labelled slider row that works with Pencil and fingers. */
function SliderRow(props: { label: string; value: number; min: number; max: number; step: number; format?: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <div className="slider-row">
      <span>{props.label}</span>
      <Slider value={props.value} min={props.min} max={props.max} step={props.step} label={props.label} onInput={props.onChange} onCommit={props.onChange} />
      <span className="slider-value">{props.format ? props.format(props.value) : props.value}</span>
    </div>
  );
}

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="toggle-row" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className={`switch ${on ? 'on' : ''}`} />
    </button>
  );
}

function Segmented<T extends string | number | null>(props: { value: T; options: { value: T; label: ReactNode; aria?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" style={{ gridTemplateColumns: `repeat(${props.options.length}, 1fr)` }}>
      {props.options.map((o) => (
        <button key={String(o.value)} className={o.value === props.value ? 'on' : ''} aria-label={o.aria} aria-pressed={o.value === props.value} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Live sample of the pen, drawn by the real ink renderer. */
function PenPreview({ stroke }: { stroke: Omit<Stroke, 'points' | 'id' | 'createdAt'> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 280;
    const h = canvas.clientHeight || 46;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const points: number[] = [];
    const n = 80;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      points.push(16 + t * (w - 32), h / 2 + Math.sin(t * Math.PI * 2.2) * (h * 0.26), 0.25 + 0.75 * Math.sin(t * Math.PI));
    }
    drawStroke(ctx, { ...stroke, id: `preview-${Math.random()}`, points, createdAt: 0 } as Stroke, true);
  });
  return <canvas ref={ref} className="pen-preview" style={{ background: samplePaper() }} aria-hidden="true" />;
}

/**
 * The tool bar. Two styles: floating (a pill you can drag to any edge) or docked (a full-width
 * bar joined to the edge of the screen), and either one on the top, bottom, left or right.
 */
export function ToolPalette(props: Props) {
  const { settings, update, layout, setLayout, barsHidden = false } = props;
  const { side } = layout;
  // Hidden bars always shrink to the floating pen button, docked or not.
  const style: PaletteStyle = barsHidden ? 'floating' : layout.style;
  const vertical = side === 'left' || side === 'right';
  const [minimized, setMinimized] = useState(() => isPhone() || readStorage(MINIMIZED_KEY) === '1');
  const [popover, setPopover] = useState<Popover | null>(null);
  /** The pen panel's second page: pen type, line and fine tuning. */
  const [penDetails, setPenDetails] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const flipFrom = useRef<DOMRect | null>(null);

  const activeSlot = settings.slots.find((s) => s.id === settings.activeSlot) ?? settings.slots[0];
  const penInHand = settings.tool === 'pen' || settings.tool === 'highlighter';
  const isMinimized = (minimized && style === 'floating') || barsHidden;

  // ---- Tools that do not fit move under "…", the last ones first -----------------------------
  const inHand = penInHand ? null : (settings.tool as ToolbarItem);
  const [screen, setScreen] = useState(0);
  useEffect(() => {
    const on = () => setScreen((n) => n + 1);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  /** Counted for this toolbar on this screen; anything else starts again from everything. */
  const fitKey = [screen, style, side, isMinimized, side === 'bottom' && props.backShown, settings.slots.length, inHand, ...props.toolbar].join('|');
  const [fit, setFit] = useState({ key: fitKey, folded: 0 });
  const folded = fit.key === fitKey ? fit.folded : 0;
  const shown = shownItems(props.toolbar, folded, inHand);
  useLayoutEffect(() => {
    const row = rootRef.current?.querySelector<HTMLElement>('.palette-row');
    if (!row || folded >= props.toolbar.length) return;
    const over = vertical ? row.scrollHeight > row.clientHeight + 1 : row.scrollWidth > row.clientWidth + 1;
    if (over) setFit({ key: fitKey, folded: folded + 1 });
  }, [fitKey, folded]); // eslint-disable-line react-hooks/exhaustive-deps
  /** In the "…" menu: every tool that is not in sight. */
  const menuTools = TOOLBAR_ITEMS.filter((x) => !shown.includes(x) && x !== 'pens' && x !== 'history' && x !== 'colors');

  useEffect(() => {
    // A phone always starts with the page alone.
    if (!isPhone()) writeStorage(MINIMIZED_KEY, minimized ? '1' : '0');
  }, [minimized]);

  // Close popovers when touching anywhere outside the palette.
  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPopover(null);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [popover]);

  // A bar at the top or bottom: the panel opens over the button it belongs to, inside the screen.
  useLayoutEffect(() => {
    const bar = rootRef.current;
    const panel = bar?.querySelector<HTMLElement>(':scope > .palette-popover');
    if (!bar || !panel) return;
    if (vertical) {
      panel.style.left = panel.style.translate = '';
      return;
    }
    const from =
      bar.querySelector(popover === 'slot' ? '.pen.active' : `[data-opens="${popover}"]`) ?? bar.querySelector('[data-opens="tools"]') ?? bar;
    const box = bar.getBoundingClientRect();
    const anchor = from.getBoundingClientRect();
    const left = Math.min(window.innerWidth - panel.offsetWidth - 12, Math.max(12, anchor.left + anchor.width / 2 - panel.offsetWidth / 2));
    panel.style.left = `${left - box.left - bar.clientLeft}px`;
    panel.style.translate = 'none';
  });

  // FLIP: glide from where it was released (or its old size) to its new home.
  useLayoutEffect(() => {
    const el = rootRef.current;
    const from = flipFrom.current;
    flipFrom.current = null;
    if (!el || !from) return;
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
      duration: 320,
      easing: 'cubic-bezier(0.2, 0.9, 0.25, 1.1)',
    });
  }, [side, minimized, style, barsHidden]);

  // ---- dragging a floating bar to any edge (from anywhere that isn't a button) ----------
  const onPointerDown = (e: React.PointerEvent) => {
    if (style !== 'floating') return;
    if ((e.target as Element).closest('button, input, label, select, .palette-popover, [role="slider"]')) return;
    // A pen list that scrolls is for scrolling: moving the toolbar starts from its ends instead.
    const tray = (e.target as Element).closest<HTMLElement>('.pen-tray');
    if (tray && (tray.scrollWidth > tray.clientWidth + 1 || tray.scrollHeight > tray.clientHeight + 1)) return;
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const el = rootRef.current;
    if (!d || d.id !== e.pointerId || !el) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    if (!d.moved) setPopover(null);
    d.moved = true;
    el.style.transform = `translate(${dx}px, ${dy}px) scale(1.03)`;
    el.classList.add('dragging');
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const el = rootRef.current;
    dragRef.current = null;
    if (!d || !el || !d.moved) return;
    flipFrom.current = el.getBoundingClientRect();
    el.style.transform = '';
    el.classList.remove('dragging');
    // The nearest edge of the screen wins.
    const w = window.innerWidth;
    const h = window.innerHeight;
    const distances: [PaletteSide, number][] = [
      ['top', e.clientY / h],
      ['bottom', (h - e.clientY) / h],
      ['left', (e.clientX / w) * 1.6],
      ['right', ((w - e.clientX) / w) * 1.6],
    ];
    const next = distances.sort((a, b) => a[1] - b[1])[0]![0];
    if (next === side) {
      const from = flipFrom.current;
      flipFrom.current = null;
      const to = el.getBoundingClientRect();
      el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'translate(0, 0)' }], {
        duration: 320,
        easing: 'cubic-bezier(0.2, 0.9, 0.25, 1.1)',
      });
    } else {
      setLayout({ ...layout, side: next });
    }
  };
  const dragProps = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp };

  const classes = `tool-palette${props.backShown ? ' with-back' : ''} ${style} side-${side}${vertical ? ' vertical' : ''}`;

  // ---- Press and hold a pen, then drag it to reorder the tray (saved in the toolbar preset) ----
  const reorder = useRef<{
    id: string;
    pointerId: number;
    x: number;
    y: number;
    timer: number;
    active: boolean;
    el: HTMLElement;
    others: { el: HTMLElement; mid: number }[];
    mid: number;
    step: number;
    target: number;
    from: number;
    /** Pen list scroll position when the drag started (it auto-scrolls near its ends). */
    scroll0: number;
  } | null>(null);
  const justReordered = useRef(false);
  const trayRef = useRef<HTMLDivElement>(null);
  // While a pen is being dragged, the pen list must not scroll under the finger (Safari would
  // otherwise scroll and then cancel the drag).
  useEffect(() => {
    const tray = trayRef.current;
    if (!tray) return;
    const block = (e: TouchEvent) => {
      if (reorder.current?.active) e.preventDefault();
    };
    tray.addEventListener('touchmove', block, { passive: false });
    return () => tray.removeEventListener('touchmove', block);
  });
  const endReorder = (commit: boolean) => {
    const r = reorder.current;
    reorder.current = null;
    if (!r) return;
    window.clearTimeout(r.timer);
    if (!r.active) return;
    r.el.classList.remove('reordering');
    r.el.style.transform = '';
    for (const o of r.others) o.el.style.transform = '';
    justReordered.current = true;
    window.setTimeout(() => (justReordered.current = false), 400);
    if (commit && r.target !== r.from) props.moveSlot?.(r.id, r.target);
  };
  const reorderProps = (id: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (!props.moveSlot || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const el = e.currentTarget;
      const pens = [...(el.parentElement?.querySelectorAll<HTMLElement>('[data-slot]') ?? [])];
      const mid = (b: DOMRect) => (vertical ? b.top + b.height / 2 : b.left + b.width / 2);
      const own = el.getBoundingClientRect();
      const from = pens.indexOf(el);
      const next = pens[from + 1] ?? pens[from - 1];
      const step = next ? Math.abs(mid(next.getBoundingClientRect()) - mid(own)) : vertical ? own.height : own.width;
      const state = {
        id,
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        active: false,
        el,
        others: pens.filter((p) => p !== el).map((p) => ({ el: p, mid: mid(p.getBoundingClientRect()) })),
        mid: mid(own),
        step,
        target: from,
        from,
        timer: 0,
        scroll0: 0,
      };
      state.timer = window.setTimeout(() => {
        state.active = true;
        const tray = trayRef.current;
        state.scroll0 = tray ? (vertical ? tray.scrollTop : tray.scrollLeft) : 0;
        setPopover(null);
        el.classList.add('reordering');
        try {
          el.setPointerCapture(state.pointerId);
        } catch {
          // Synthetic or already-released pointers can't be captured; dragging still works.
        }
        navigator.vibrate?.(8);
      }, 320);
      reorder.current = state;
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const r = reorder.current;
      if (!r || r.pointerId !== e.pointerId) return;
      const dx = e.clientX - r.x;
      const dy = e.clientY - r.y;
      if (!r.active) {
        // Moving before the hold completes is a scroll or a tap, not a reorder.
        if (Math.hypot(dx, dy) > 8) endReorder(false);
        return;
      }
      e.preventDefault();
      // Near either end of a scrolling pen list, scroll it so far-away places can be reached.
      const tray = trayRef.current;
      if (tray) {
        const box = tray.getBoundingClientRect();
        const at = vertical ? e.clientY : e.clientX;
        const start = vertical ? box.top : box.left;
        const end = vertical ? box.bottom : box.right;
        const edge = 28;
        const by = at < start + edge ? -8 : at > end - edge ? 8 : 0;
        if (by) {
          if (vertical) tray.scrollTop += by;
          else tray.scrollLeft += by;
        }
      }
      const scrolled = tray ? (vertical ? tray.scrollTop : tray.scrollLeft) - r.scroll0 : 0;
      // Positions are measured as they were when the drag started; scrolling shifts the pen too.
      const d = (vertical ? dy : dx) + scrolled;
      r.el.style.transform = vertical ? `translateY(${d}px)` : `translateX(${d}px)`;
      const centre = r.mid + d;
      // Where it would land: count the pens whose middle it has passed.
      let target = r.from;
      for (const o of r.others) {
        if (o.mid < r.mid && centre < o.mid) target--;
        if (o.mid > r.mid && centre > o.mid) target++;
      }
      r.target = Math.max(0, Math.min(r.others.length, target));
      // Make room: the pens it passed slide one place the other way.
      for (const o of r.others) {
        const shift = o.mid < r.mid && centre < o.mid ? r.step : o.mid > r.mid && centre > o.mid ? -r.step : 0;
        o.el.style.transform = shift ? (vertical ? `translateY(${shift}px)` : `translateX(${shift}px)`) : '';
      }
    },
    onPointerUp: () => endReorder(true),
    onPointerCancel: () => endReorder(false),
  });

  /** The quick colour being changed (press and hold). */
  const [editing, setEditing] = useState(0);
  const hold = useRef<{ x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);
  const endHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => endHold, []);

  // No hooks (useState, useRef, useEffect …) below this return: React would close the whole app.
  if (isMinimized) {
    return (
      <div ref={rootRef} className={`${classes} minimized`} {...dragProps}>
        <button
          className="palette-mini"
          aria-label="Show tools"
          onClick={() => {
            flipFrom.current = rootRef.current?.getBoundingClientRect() ?? null;
            if (barsHidden) props.onShowBars?.();
            else setMinimized(false);
          }}
        >
          {settings.tool !== 'pen' && settings.tool !== 'highlighter' ? (
            <Icon name={TOOL_ICONS[settings.tool]} size={26} />
          ) : (
            activeSlot && (
              <span className="mini-pen">
                <PenIcon kind={slotIcon(activeSlot)} color={activeSlot.color} />
              </span>
            )
          )}
        </button>
      </div>
    );
  }

  const toggle = (name: Popover) => {
    setPenDetails(false);
    setPopover((p) => (p === name ? null : name));
  };

  // ---- Quick colours: for the tool in hand (text and shapes), otherwise for the pen ----------
  const quickKind = settings.tool !== 'text' && settings.tool !== 'shape' && activeSlot?.kind === 'highlighter' ? 'highlighter' : 'pen';
  const quick = quickColorsOf(props.quickColors, quickKind);
  const colorInHand = settings.tool === 'text' ? settings.text.color : settings.tool === 'shape' ? settings.shape.color : penInHand ? activeSlot?.color : undefined;
  const setQuickColor = (color: string) => {
    if (settings.tool === 'text') update({ text: { ...settings.text, color } });
    else if (settings.tool === 'shape') update({ shape: { ...settings.shape, color } });
    else if (activeSlot) {
      if (!penInHand) props.selectSlot(activeSlot.id);
      props.updateSlot({ color });
    }
  };
  const editColor = (index: number) => {
    endHold();
    held.current = true; // lifting the finger is not a tap
    setEditing(index);
    setPopover('color');
  };
  const changeQuick = (color: string) => {
    const was = quick[editing]!;
    props.onQuickColors({ ...props.quickColors, [quickKind]: quick.map((c, i) => (i === editing ? color : c)) });
    // The colour in hand changes with its button.
    if (was === colorInHand?.toLowerCase()) setQuickColor(color);
  };

  // ---- popovers ----------------------------------------------------------------------
  let content: ReactNode = null;
  if (popover === 'slot' && activeSlot) {
    const isHighlighter = activeSlot.kind === 'highlighter';
    const range = isHighlighter ? HIGHLIGHTER_SIZE_RANGE : PEN_SIZE_RANGE;
    const brush = resolveBrush({ brush: activeSlot.brush, penStyle: activeSlot.penStyle });
    const setStyle = (patch: PenStyle) => props.updateSlot({ penStyle: { ...activeSlot.penStyle, ...patch } });
    const kinds = [
      ...BRUSH_ORDER.map((b) => ({ key: b as string, label: BRUSHES[b].label, kind: 'pen' as const, brush: b })),
      { key: 'highlighter', label: 'Highlighter', kind: 'highlighter' as const, brush: activeSlot.brush },
    ];
    content = (
      <div className="palette-popover pen-panel" role="dialog" aria-label="Pen settings">
        <div className="pen-panel-head">
          <span className="popover-title">{isHighlighter ? 'Highlighter' : BRUSHES[activeSlot.brush]?.label ?? 'Pen'}</span>
          {/* Page units are 96 to the inch. */}
          <span className="slider-value">{((activeSlot.size * 25.4) / 96).toFixed(1)} mm</span>
        </div>
        {penDetails ? (
          <>
            <div className="type-chips">
              {kinds.map((opt) => {
                const on = opt.kind === activeSlot.kind && (opt.kind === 'highlighter' || opt.brush === activeSlot.brush);
                return (
                  <button
                    key={opt.key}
                    className={`type-chip ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    onClick={() => {
                      if (opt.kind === activeSlot.kind) props.updateSlot({ brush: opt.brush as BrushKind, penStyle: undefined });
                      else
                        props.updateSlot(
                          opt.kind === 'highlighter'
                            ? { kind: 'highlighter', color: HIGHLIGHTER_COLORS[0]!, size: 20, penStyle: undefined }
                            : { kind: 'pen', brush: opt.brush as BrushKind, color: PEN_COLORS[0]!, size: 2.5, penStyle: undefined },
                        );
                    }}
                  >
                    <span className="chip-pen">
                      <PenIcon kind={opt.kind === 'highlighter' ? 'highlighter' : (opt.brush as BrushKind)} color={activeSlot.color} />
                    </span>
                    {opt.label.replace(' pen', '')}
                  </button>
                );
              })}
            </div>
            {!isHighlighter && (
              <>
                <Segmented
                  value={activeSlot.dash ?? null}
                  options={[
                    { value: null, label: 'Solid' },
                    { value: 'dashed', label: 'Dashed' },
                    { value: 'dotted', label: 'Dotted' },
                  ]}
                  onChange={(v) => props.updateSlot({ dash: v ?? undefined })}
                />
                <div className="slider-rows">
                  <SliderRow label="Opacity" value={brush.opacity} min={0.1} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setStyle({ opacity: v })} />
                  <SliderRow label="Pressure" value={brush.thinning} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setStyle({ thinning: v })} />
                  {!brush.calligraphy && (
                    <SliderRow label="Taper" value={brush.taper} min={0} max={40} step={1} onChange={(v) => setStyle({ taper: v })} />
                  )}
                  <SliderRow label="Smoothing" value={brush.stabilize} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setStyle({ stabilize: v })} />
                </div>
              </>
            )}
            <HexField value={activeSlot.color} onChange={(c) => props.updateSlot({ color: c })} />
            <div className="popover-actions">
              {activeSlot.penStyle && (
                <button className="link" onClick={() => props.updateSlot({ penStyle: undefined })}>
                  Reset to defaults
                </button>
              )}
              <button
                className="link danger-text"
                disabled={settings.slots.length <= 1}
                onClick={() => {
                  setPopover(null);
                  props.removeSlot(activeSlot.id);
                }}
              >
                Remove this pen
              </button>
            </div>
            <button className="panel-link" onClick={() => setPenDetails(false)}>
              Colour and thickness <Icon name="chevronLeft" size={17} />
            </button>
          </>
        ) : (
          <>
            <PenPreview
              stroke={{
                tool: isHighlighter ? 'highlighter' : 'pen',
                color: activeSlot.color,
                size: activeSlot.size,
                hasPressure: true,
                penStyle: activeSlot.penStyle,
                ...(isHighlighter ? {} : { brush: activeSlot.brush, ...(activeSlot.dash ? { dash: activeSlot.dash } : {}) }),
              }}
            />
            <div className="size-slider">
              <Slider
                value={activeSlot.size}
                min={range.min}
                max={range.max}
                step={range.step}
                label="Thickness"
                onInput={(v) => props.updateSlot({ size: v })}
                onCommit={(v) => props.updateSlot({ size: v })}
              />
            </div>
            {isHighlighter && (
              <SliderRow label="Opacity" value={activeSlot.penStyle?.opacity ?? HIGHLIGHTER_OPACITY} min={0.1} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setStyle({ opacity: v })} />
            )}
            <ColorPicker hex={false} ink={!isHighlighter} colors={isHighlighter ? HIGHLIGHTER_COLORS : PEN_COLORS} value={activeSlot.color} onChange={(c) => props.updateSlot({ color: c })} />
            <button className="panel-link" onClick={() => setPenDetails(true)}>
              Pen type and line <Icon name="chevronRight" size={17} />
            </button>
          </>
        )}
      </div>
    );
  } else if (popover === 'eraser') {
    content = (
      <div className="palette-popover" role="dialog" aria-label="Eraser settings">
        <div className="popover-title">Eraser</div>
        <Segmented
          value={settings.eraserMode}
          options={[
            { value: 'stroke', label: 'Whole stroke' },
            { value: 'partial', label: 'Precise' },
          ]}
          onChange={(v) => update({ eraserMode: v })}
        />
        <SliderRow label="Size" value={settings.eraserSize} min={ERASER_SIZE_RANGE.min} max={ERASER_SIZE_RANGE.max} step={ERASER_SIZE_RANGE.step} onChange={(v) => update({ eraserSize: v })} />
        <Toggle label="Highlighter only" hint="Leaves pen ink untouched" on={!!settings.eraseHighlighterOnly} onChange={(v) => update({ eraseHighlighterOnly: v })} />
        <p className="popover-hint">The eraser does not remove pictures or text boxes. Select them and choose Delete.</p>
      </div>
    );
  } else if (popover === 'lasso') {
    const lasso = settings.lasso ?? { mode: 'free' as const, kinds: [] };
    content = (
      <div className="palette-popover" role="dialog" aria-label="Lasso">
        <div className="popover-title">Lasso</div>
        <Segmented
          value={lasso.mode}
          options={[
            { value: 'free', label: 'Freehand' },
            { value: 'rect', label: 'Rectangle' },
          ]}
          onChange={(v) => update({ lasso: { ...lasso, mode: v } })}
        />
        <div className="field-caption">Select only</div>
        <div className="kind-chips">
          {ITEM_KINDS.map(({ kind, label }) => {
            const on = !lasso.kinds.length || lasso.kinds.includes(kind);
            return (
              <button
                key={kind}
                className={`kind-chip ${on ? 'on' : ''}`}
                aria-pressed={on}
                onClick={() => {
                  const current = lasso.kinds.length ? lasso.kinds : ITEM_KINDS.map((k) => k.kind);
                  const next = on ? current.filter((k) => k !== kind) : [...current, kind];
                  // All (or none) ticked means "everything".
                  update({ lasso: { ...lasso, kinds: next.length === ITEM_KINDS.length || !next.length ? [] : next } });
                }}
              >
                {on && <Icon name="check" size={14} />}
                {label}
              </button>
            );
          })}
        </div>
        {props.onSelectAll && (
          <button
            className="popover-wide-button"
            onClick={() => {
              setPopover(null);
              props.onSelectAll?.();
            }}
          >
            Select all on this page
          </button>
        )}
        <p className="popover-hint">
          Circle anything, or tap it, to select it. Drag to move, pull a handle to resize, use the round handle to rotate.
          The menu above the selection changes colour, line style, fill and layering. Tip: tap ink with a finger to select it
          with any tool.
        </p>
      </div>
    );
  } else if (popover === 'text') {
    const t = settings.text;
    const setText = (patch: Partial<typeof t>) => update({ text: { ...t, ...patch } });
    content = (
      <div className="palette-popover wide" role="dialog" aria-label="Text settings">
        <div className="popover-title">Text</div>
        <div className="font-chips">
          {TEXT_FONT_ORDER.map((f) => (
            <button key={f} className={`font-chip ${t.font === f ? 'on' : ''}`} style={{ fontFamily: TEXT_FONTS[f].css }} onClick={() => setText({ font: f })}>
              {TEXT_FONTS[f].label}
            </button>
          ))}
        </div>
        <div className="text-style-row">
          <div className="stepper" aria-label="Text size">
            <button aria-label="Smaller" onClick={() => setText({ size: Math.max(8, t.size - 2) })}>
              <Icon name="minus" size={18} />
            </button>
            <span>{t.size} pt</span>
            <button aria-label="Larger" onClick={() => setText({ size: Math.min(120, t.size + 2) })}>
              <Icon name="plus" size={18} />
            </button>
          </div>
          <div className="segmented compact">
            <button className={t.bold ? 'on' : ''} aria-label="Bold" onClick={() => setText({ bold: !t.bold })}>
              <b>B</b>
            </button>
            <button className={t.italic ? 'on' : ''} aria-label="Italic" onClick={() => setText({ italic: !t.italic })}>
              <i>I</i>
            </button>
            <button className={t.underline ? 'on' : ''} aria-label="Underline" onClick={() => setText({ underline: !t.underline })}>
              <u>U</u>
            </button>
          </div>
          <Segmented
            value={t.align}
            options={(['left', 'center', 'right'] as const).map((a) => ({
              value: a,
              aria: `Align ${a}`,
              label: (
                <svg className="icon" viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                  <path d={a === 'left' ? 'M4 6h16M4 10h10M4 14h16M4 18h10' : a === 'center' ? 'M4 6h16M7 10h10M4 14h16M7 18h10' : 'M4 6h16M10 10h10M4 14h16M10 18h10'} />
                </svg>
              ),
            }))}
            onChange={(v) => setText({ align: v })}
          />
        </div>
        <ColorPicker colors={PEN_COLORS} value={t.color} onChange={(c) => setText({ color: c })} label="Text colour" />
        <Toggle label="Highlight behind text" on={!!t.background} onChange={(v) => setText({ background: v ? '#fff3b0' : null })} />
        <p className="popover-hint">Tap the page to add a text box, or drag to set its width. Tap an existing text box to edit it.</p>
      </div>
    );
  } else if (popover === 'shape') {
    const s = settings.shape;
    const setShape = (patch: Partial<typeof s>) => update({ shape: { ...s, ...patch } });
    content = (
      <div className="palette-popover wide" role="dialog" aria-label="Shape settings">
        <div className="popover-title">Shapes</div>
        <div className="shape-grid">
          {SHAPE_TOOLS.map((shape) => (
            <button
              key={shape.kind}
              className={`shape-chip ${s.kind === shape.kind ? 'on' : ''}`}
              aria-label={shape.label}
              title={shape.label}
              aria-pressed={s.kind === shape.kind}
              onClick={() => setShape({ kind: shape.kind })}
            >
              <ShapeGlyph kind={shape.kind} />
            </button>
          ))}
        </div>
        <div className="field-caption">Border</div>
        <Segmented
          value={s.dash}
          options={[
            { value: null, label: <><DashSample dash={null} /><span>Solid</span></> },
            { value: 'dashed', label: <><DashSample dash="dashed" /><span>Dashed</span></> },
            { value: 'dotted', label: <><DashSample dash="dotted" /><span>Dotted</span></> },
          ]}
          onChange={(v) => setShape({ dash: v })}
        />
        <SliderRow label="Width" value={s.size} min={SHAPE_SIZE_RANGE.min} max={SHAPE_SIZE_RANGE.max} step={SHAPE_SIZE_RANGE.step} format={(v) => v.toFixed(1)} onChange={(v) => setShape({ size: v })} />
        <ColorPicker colors={PEN_COLORS} value={s.color} onChange={(c) => setShape({ color: c })} label="Border colour" />
        <div className="field-caption">Fill</div>
        <div className="color-grid">
          <button className={`color-dot no-fill ${s.fill ? '' : 'selected'}`} aria-label="No fill" onClick={() => setShape({ fill: null })} />
          {PEN_COLORS.slice(0, 8).map((c) => (
            <button key={c} className={`color-dot ${s.fill === c ? 'selected' : ''}`} style={{ background: displayColor(c) }} aria-label={`Fill ${c}`} onClick={() => setShape({ fill: c })} />
          ))}
          <label className="color-dot custom" aria-label="Custom fill">
            <input type="color" value={s.fill ?? '#2f6fde'} onChange={(e) => setShape({ fill: e.target.value })} />
          </label>
          <FavoriteColors standard={PEN_COLORS.slice(0, 8)} value={s.fill ?? undefined} onChange={(c) => setShape({ fill: c })} className="color-dot" shown={displayColor} label="Fill" />
        </div>
        {s.fill && (
          <SliderRow label="Fill opacity" value={s.fillOpacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setShape({ fillOpacity: v })} />
        )}
        <p className="popover-hint">Drag on the page to draw a shape. Near-square shapes snap to squares and circles, and lines snap in 15° steps.</p>
      </div>
    );
  } else if (popover === 'tape') {
    const tp = settings.tape;
    content = (
      <div className="palette-popover" role="dialog" aria-label="Tape settings">
        <div className="popover-title">Tape</div>
        <div className="tape-sample" style={{ height: Math.min(48, tp.width), background: tp.color }} />
        <ColorPicker ink={false} colors={TAPE_COLORS} value={tp.color} onChange={(c) => update({ tape: { ...tp, color: c } })} label="Tape colour" />
        <SliderRow label="Width" value={tp.width} min={TAPE_SIZE_RANGE.min} max={TAPE_SIZE_RANGE.max} step={TAPE_SIZE_RANGE.step} onChange={(v) => update({ tape: { ...tp, width: v } })} />
        <p className="popover-hint">Drag over content to cover it. Tap the tape to reveal what is underneath, and tap again to cover it.</p>
      </div>
    );
  } else if (popover === 'laser') {
    const p = settings.pointer;
    content = (
      <div className="palette-popover" role="dialog" aria-label="Laser pointer settings">
        <div className="popover-title">Laser pointer</div>
        <ColorPicker ink={false} colors={LASER_COLORS} value={p.laserColor} onChange={(c) => update({ pointer: { ...p, laserColor: c } })} label="Laser colour" />
        <SliderRow label="Size" value={p.laserSize} min={4} max={30} step={1} onChange={(v) => update({ pointer: { ...p, laserSize: v } })} />
        <Segmented
          value={p.laserTrail}
          options={[
            { value: 0, label: 'Dot only' },
            { value: 900, label: 'Short trail' },
            { value: 2500, label: 'Long trail' },
          ]}
          onChange={(v) => update({ pointer: { ...p, laserTrail: v } })}
        />
        <p className="popover-hint">Laser marks are never saved. Use the laser when presenting.</p>
      </div>
    );
  } else if (popover === 'presets') {
    const presets = props.presets ?? [];
    const actions = props.presetActions;
    content = (
      <div className="palette-popover wide preset-popover" role="dialog" aria-label="Toolbar presets">
        <div className="popover-title">Toolbar presets</div>
        <div className="preset-list">
          {presets.map((preset) => {
            const active = preset.id === props.presetId;
            return (
              <div key={preset.id} className={`preset-row${active ? ' active' : ''}`}>
                <button className="preset-main" onClick={() => actions?.switchTo(preset.id)} aria-pressed={active}>
                  <span className="preset-pens" aria-hidden="true">
                    {preset.slots.slice(0, 6).map((slot) => (
                      <span key={slot.id} className="preset-swatch" style={{ background: slot.color }} />
                    ))}
                  </span>
                  <span className="preset-name">{preset.name}</span>
                  {preset.id === props.defaultPresetId && <span className="preset-default">Default</span>}
                  {active && <Icon name="check" size={16} className="preset-check" />}
                </button>
                <button className="preset-tool" aria-label={`Rename ${preset.name}`} title="Rename" onClick={() => actions?.rename(preset.id)}>
                  <Icon name="edit" size={16} />
                </button>
                <button
                  className="preset-tool"
                  aria-label={`Use ${preset.name} as the default`}
                  title="Set as default"
                  disabled={preset.id === props.defaultPresetId}
                  onClick={() => actions?.setDefault(preset.id)}
                >
                  <Icon name="star" size={16} filled={preset.id === props.defaultPresetId} />
                </button>
                <button
                  className="preset-tool"
                  aria-label={`Delete ${preset.name}`}
                  title="Delete"
                  disabled={presets.length <= 1}
                  onClick={() => actions?.remove(preset.id)}
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            );
          })}
        </div>
        <button className="preset-new" onClick={() => actions?.create()}>
          <Icon name="plus" size={16} /> New preset from the current toolbar
        </button>
        <p className="popover-hint">Changes to the pens and tools in the toolbar are saved to the selected preset. The default preset is used when Noteboard starts.</p>
      </div>
    );
  } else if (popover === 'color') {
    const own = props.quickColors?.[quickKind];
    content = (
      <div className="palette-popover" role="dialog" aria-label="Quick colour">
        <div className="popover-title">Quick colour</div>
        <ColorPicker ink={quickKind === 'pen'} colors={quickKind === 'highlighter' ? HIGHLIGHTER_COLORS : PEN_COLORS} value={quick[editing]!} onChange={changeQuick} />
        {own && (
          <button
            className="popover-wide-button"
            onClick={() => {
              const { [quickKind]: _, ...rest } = props.quickColors!;
              props.onQuickColors(Object.keys(rest).length ? rest : undefined);
              setPopover(null);
            }}
          >
            Restore the standard colours
          </button>
        )}
        <p className="popover-hint">Saved in this toolbar preset.</p>
      </div>
    );
  } else if (popover === 'tools') {
    const choose = (run: () => void) => () => {
      setPopover(null);
      run();
    };
    content = (
      <div className="palette-popover tools-menu" role="menu" aria-label="More tools">
        {menuTools.map((name) => {
          const { icon, label } = ITEM_LOOK[name];
          const guide = name === 'ruler' || name === 'protractor' ? name : null;
          return (
            <MenuItem
              key={name}
              icon={icon}
              label={label}
              checked={guide ? props.guide === guide : settings.tool === name}
              onClick={choose(() => (guide ? props.onGuide(guide) : props.selectTool(name as ToolKind)))}
            />
          );
        })}
        {menuTools.length > 0 && <MenuSeparator />}
        <MenuItem
          icon="plus"
          label="Add a pen"
          disabled={settings.slots.length >= MAX_SLOTS}
          onClick={() => {
            props.addSlot();
            setPenDetails(true);
            setPopover('slot');
          }}
        />
        {props.presetActions && <MenuItem icon="palette" label="Toolbar presets" onClick={() => setPopover('presets')} />}
        <MenuItem icon="edit" label="Customize toolbar" onClick={choose(props.onCustomize)} />
        <MenuItem icon="sliders" label="Toolbar and Pencil options" onClick={() => setPopover('more')} />
        {style === 'floating' && (
          <MenuItem
            icon={side === 'top' ? 'chevronUp' : side === 'bottom' ? 'chevronDown' : side === 'left' ? 'chevronLeft' : 'chevronRight'}
            label="Minimize toolbar"
            onClick={() => {
              flipFrom.current = rootRef.current?.getBoundingClientRect() ?? null;
              setPopover(null);
              setMinimized(true);
            }}
          />
        )}
      </div>
    );
  } else if (popover === 'more') {
    const p = settings.pointer;
    content = (
      <div className="palette-popover wide" role="dialog" aria-label="Toolbar and Pencil options">
        <div className="popover-title">Toolbar</div>
        <Segmented
          value={style}
          options={[
            { value: 'floating', label: <><Icon name="float" size={18} /> Floating</> },
            { value: 'docked', label: <><Icon name="dock" size={18} /> Docked</> },
          ]}
          onChange={(v) => setLayout({ ...layout, style: v })}
        />
        <Segmented
          value={side}
          options={(['top', 'bottom', 'left', 'right'] as const).map((sd) => ({ value: sd, label: sd[0]!.toUpperCase() + sd.slice(1) }))}
          onChange={(v) => setLayout({ ...layout, side: v })}
        />
        <Toggle
          label="Tap empty space to hide bars"
          hint="Tap empty space with a finger to hide the top bar and minimize the toolbar. Tap again to restore them."
          on={!!layout.tapHidesBars}
          onChange={(v) => setLayout({ ...layout, tapHidesBars: v })}
        />
        <div className="popover-title">Apple Pencil</div>
        <div className="field-caption">Hover pointer</div>
        <Segmented
          value={p.cursor}
          options={[
            { value: 'dot', label: 'Dot' },
            { value: 'ring', label: 'Ring' },
            { value: 'crosshair', label: 'Crosshair' },
          ]}
          onChange={(v) => update({ pointer: { ...p, cursor: v } })}
        />
        <Toggle label="Hover pointer" hint="Shows where ink will land while the Pencil hovers" on={settings.hoverPreview !== false} onChange={(v) => update({ hoverPreview: v })} />
        <Toggle label="Hover palette" hint="Hold the Pencil still just above the page to open it" on={settings.hoverPalette} onChange={(v) => update({ hoverPalette: v })} />
        <Toggle label="Shape recognition" hint="Hold the Pencil still at the end of a stroke" on={settings.shapeSnap} onChange={(v) => update({ shapeSnap: v })} />
        <Toggle
          label="Scribble to erase"
          hint="Zigzag over handwriting with a pen to erase it"
          on={settings.scribbleErase !== false}
          onChange={(v) => update({ scribbleErase: v })}
        />
        {settings.scribbleErase !== false && (
          <div className="sub-options">
            <div className="field-caption">Scribble sensitivity</div>
            <Segmented
              value={settings.scribbleSensitivity ?? 'normal'}
              options={[
                { value: 'low', label: 'Low' },
                { value: 'normal', label: 'Normal' },
                { value: 'high', label: 'High' },
              ]}
              onChange={(v) => update({ scribbleSensitivity: v })}
            />
            <p className="popover-hint">
              {
                {
                  low: 'Erases only after six or more lines back and forth, when the ink is well covered.',
                  normal: 'Erases after four or more lines back and forth over the ink.',
                  high: 'Erases after three lines back and forth. Ordinary writing over ink may be taken for a scribble.',
                }[settings.scribbleSensitivity ?? 'normal']
              }
            </p>
            <Toggle
              label="Erase highlighter too"
              hint="Also removes highlighter that lies under the scribble"
              on={!!settings.scribbleHighlighter}
              onChange={(v) => update({ scribbleHighlighter: v })}
            />
          </div>
        )}
        <Toggle label="Draw with finger" hint="When off, fingers scroll and zoom" on={settings.fingerDraws} onChange={(v) => update({ fingerDraws: v })} />
      </div>
    );
  }

  const toolButton = (tool: Exclude<ToolKind, 'pen' | 'highlighter'>, label: string) => {
    const active = settings.tool === tool;
    return (
      <button
        key={tool}
        data-opens={tool}
        className={`tool-button${active ? ' on' : ''}`}
        aria-label={label}
        title={label}
        aria-pressed={active}
        onClick={() => {
          if (tool === 'hand' && active) props.selectSlot(settings.activeSlot); // nothing to set: back to the pen
          else if (tool !== 'hand' && active) toggle(tool);
          else {
            setPopover(null);
            props.selectTool(tool);
          }
        }}
      >
        <Icon name={TOOL_ICONS[tool]} size={23} />
      </button>
    );
  };

  const pens = (
    <div className="pen-tray" ref={trayRef} style={{ '--pens': Math.min(3, settings.slots.length) } as CSSProperties}>
      {settings.slots.map((slot) => {
        const active = penInHand && slot.id === settings.activeSlot;
        return (
          <button
            key={slot.id}
            data-slot={slot.id}
            className={`pen ${active ? 'active' : ''}`}
            aria-label={`${slot.kind === 'highlighter' ? 'Highlighter' : BRUSHES[slot.brush]?.label ?? 'Pen'}, ${slot.color}`}
            aria-pressed={active}
            {...reorderProps(slot.id)}
            onClick={() => {
              // The press was a drag to reorder, not a tap.
              if (justReordered.current) {
                justReordered.current = false;
                return;
              }
              if (active) toggle('slot');
              else {
                setPopover(null);
                props.selectSlot(slot.id);
              }
            }}
          >
            <span className="pen-art">
              <PenIcon kind={slotIcon(slot)} color={slot.color} />
            </span>
          </button>
        );
      })}
    </div>
  );
  const colours = (
    <div className="palette-group quick-colors" role="group" aria-label="Quick colours">
      {quick.map((c, i) => (
        <button
          key={i}
          data-opens={popover === 'color' && i === editing ? 'color' : undefined}
          className={`tray-color${c === colorInHand?.toLowerCase() ? ' on' : ''}`}
          aria-label={`Colour ${c}. Press and hold to change it.`}
          onPointerDown={(e) => {
            held.current = false;
            endHold();
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            hold.current = { x: e.clientX, y: e.clientY, timer: window.setTimeout(() => editColor(i), 450) };
          }}
          onPointerMove={(e) => {
            if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10) endHold();
          }}
          onPointerUp={endHold}
          onPointerCancel={endHold}
          onPointerLeave={endHold}
          onContextMenu={(e) => {
            e.preventDefault();
            editColor(i);
          }}
          onClick={() => {
            if (held.current) {
              held.current = false;
              return;
            }
            setPopover(null);
            setQuickColor(c);
          }}
        >
          <span style={{ background: quickKind === 'pen' ? displayColor(c) : c }} />
        </button>
      ))}
    </div>
  );
  const moreButton = (
    <button
      key="more"
      data-opens="tools"
      className="tool-button"
      aria-label="More tools"
      title="More tools"
      aria-haspopup="menu"
      aria-expanded={popover === 'tools'}
      onClick={() => toggle('tools')}
    >
      <Icon name="more" size={23} />
    </button>
  );
  /** One tool of the toolbar (undo and redo are two buttons). */
  const buttons = (name: ToolbarItem): ReactNode[] => {
    if (name === 'ruler' || name === 'protractor') {
      const { icon, label } = ITEM_LOOK[name];
      const on = props.guide === name;
      return [
        <button key={name} className={`tool-button${on ? ' on' : ''}`} aria-label={label} title={label} aria-pressed={on} onClick={() => props.onGuide(name)}>
          <Icon name={icon} size={23} />
        </button>,
      ];
    }
    if (name === 'history') {
      const { undo, redo, canUndo, canRedo } = props.history;
      return [
        <button key="undo" className="tool-button" aria-label="Undo" title="Undo" disabled={!canUndo} onClick={undo}>
          <Icon name="undo" size={23} />
        </button>,
        <button key="redo" className="tool-button" aria-label="Redo" title="Redo" disabled={!canRedo} onClick={redo}>
          <Icon name="redo" size={23} />
        </button>,
      ];
    }
    return [toolButton(name as Exclude<ToolKind, 'pen' | 'highlighter'>, ITEM_LOOK[name].label)];
  };
  // Pens and colours are blocks of their own, with a line between them and the tools. "…" comes
  // after the last tool, before the colours if those are at the end.
  const blocks: { key: string; content: ReactNode }[] = [];
  let group: ReactNode[] = [];
  const closeGroup = () => {
    if (group.length) blocks.push({ key: `tools-${blocks.length}`, content: <div className="palette-group">{group}</div> });
    group = [];
  };
  for (let i = 0; i <= shown.length; i++) {
    const name = shown[i];
    if (i === endOf(shown)) {
      group.push(moreButton);
    }
    if (!name) break;
    if (name === 'pens' || name === 'colors') {
      closeGroup();
      blocks.push({ key: name, content: name === 'pens' ? pens : colours });
    } else group.push(...buttons(name));
  }
  closeGroup();

  return (
    <div ref={rootRef} className={classes} {...dragProps}>
      {content}
      <div className="palette-row">
        {blocks.map((b, i) => (
          <Fragment key={b.key}>
            {/* The line beside the colours is hidden with them on narrow screens. */}
            {i > 0 && <span className={`tray-divider${b.key === 'colors' || (i === 1 && blocks[0]!.key === 'colors') ? ' quick-colors' : ''}`} />}
            {b.content}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
