import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SLOTS, quickColorsOf, type QuickColors } from '../ink/palette';
import { displayColor } from '../ink/inkTheme';
import { activePresetId, updatePreset, usePresets, writePresets } from '../ink/presets';
import { endOf, placeItem, TOOLBAR_ITEMS, toolbarOf, type ToolbarItem } from '../ink/toolbar';
import { newId } from '../model/types';
import { sync } from '../sync/instance';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { PenIcon } from './PenIcon';
import { ITEM_LOOK, slotIcon } from './ToolPalette';

interface Drag {
  item: ToolbarItem;
  pointerId: number;
  x: number;
  y: number;
  /** Where in the tile it was picked up. */
  dx: number;
  dy: number;
  moved: boolean;
}

/** Choose which tools are in the toolbar, and their order, by dragging (or with + and −). */
export function CustomizeToolbar({ presetId, onClose }: { presetId?: string | null; onClose: () => void }) {
  const state = usePresets();
  const [chosen, setChosen] = useState<string | null>(presetId ?? activePresetId());
  const preset = state?.presets.find((p) => p.id === chosen) ?? state?.presets.find((p) => p.id === state.defaultId) ?? state?.presets[0];

  // Opened from Settings before any notebook: there is no preset to change yet.
  const creating = useRef(false);
  useEffect(() => {
    if (!state || state.presets.length || creating.current) return;
    creating.current = true;
    const id = newId();
    const now = Date.now();
    void writePresets({ ...state, presets: [{ id, name: 'Default', slots: DEFAULT_SLOTS, updatedAt: now }], defaultId: id, defaultAt: now });
  }, [state]);

  const saved = toolbarOf(preset?.toolbar);
  const savedKey = saved.join();
  /** The order while dragging, and until the saved one has caught up. */
  const [draft, setDraft] = useState<ToolbarItem[] | null>(null);
  const items = draft ?? saved;
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    if (!drag) setDraft(null);
  }, [savedKey, preset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (next: ToolbarItem[] | undefined) => {
    if (!preset) return;
    const order = toolbarOf(next);
    setDraft(order.join() === savedKey ? null : order);
    if (next && order.join() === savedKey) return;
    void updatePreset(preset.id, { toolbar: next }).then(() => sync.syncSoon());
  };

  const inRef = useRef<HTMLDivElement>(null);
  const outRef = useRef<HTMLDivElement>(null);
  const rest = TOOLBAR_ITEMS.filter((x) => !items.includes(x));

  /** The order if the tile were let go at this spot. */
  const orderAt = (item: ToolbarItem, x: number, y: number): ToolbarItem[] => {
    const out = outRef.current?.getBoundingClientRect();
    if (out && y > out.top - 18) return placeItem(items, item, null);
    const tiles = [...(inRef.current?.querySelectorAll<HTMLElement>('[data-item]') ?? [])].filter((t) => t.dataset.item !== item);
    const before = tiles.filter((t) => {
      const r = t.getBoundingClientRect();
      return r.bottom < y || (r.top <= y && r.left + r.width / 2 < x);
    });
    return placeItem(items, item, before.length);
  };

  const tile = (item: ToolbarItem, inBar: boolean) => {
    const { label } = ITEM_LOOK[item];
    const at = items.indexOf(item);
    return (
      <div
        key={item}
        data-item={item}
        className={`tb-tile${drag?.moved && drag.item === item ? ' held' : ''}`}
        role="group"
        tabIndex={0}
        aria-label={inBar ? `${label}, place ${at + 1} of ${items.length}. Use the arrow keys to move it.` : `${label}, not in the toolbar`}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          if (!by || !inBar || at + by < 0 || at + by >= items.length) return;
          e.preventDefault();
          save(placeItem(items, item, at + by));
        }}
        onPointerDown={(e) => {
          if (drag || (e.target as Element).closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
          const r = e.currentTarget.getBoundingClientRect();
          setDrag({ item, pointerId: e.pointerId, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false });
        }}
      >
        <ItemPicture item={item} quick={preset?.quickColors} />
        <span className="tb-label">{label}</span>
        {item !== 'pens' && (
          <button
            className="tb-change"
            aria-label={inBar ? `Remove ${label} from the toolbar` : `Add ${label} to the toolbar`}
            onClick={() => save(placeItem(items, item, inBar ? null : endOf(items)))}
          >
            <Icon name={inBar ? 'minus' : 'plus'} size={14} />
          </button>
        )}
      </div>
    );
  };

  // The tile moves between two lists while it is dragged, so the pointer is followed on the window.
  const live = useRef({ drag, orderAt, save });
  live.current = { drag, orderAt, save };
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const d = live.current.drag;
      if (!d || e.pointerId !== d.pointerId) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      setDrag({ ...d, x: e.clientX, y: e.clientY, moved: true });
      setDraft(live.current.orderAt(d.item, e.clientX, e.clientY));
    };
    const end = (e: PointerEvent) => {
      const d = live.current.drag;
      if (!d || e.pointerId !== d.pointerId) return;
      setDrag(null);
      if (e.type === 'pointerup' && d.moved) live.current.save(live.current.orderAt(d.item, e.clientX, e.clientY));
      else setDraft(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [dragging]);

  if (!state || !preset) return null;
  return (
    <Modal title="Customize toolbar" onClose={onClose}>
      <div className="tb-custom">
        {state.presets.length > 1 && (
          <label className="tb-preset">
            <span>Toolbar preset</span>
            <select value={preset.id} onChange={(e) => setChosen(e.target.value)}>
              {state.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="tb-preview" aria-hidden="true">
          {items.map((item, i) => (
            <span key={item} className={item === 'pens' ? 'tb-pens' : undefined}>
              {item === 'pens' ? (
                preset.slots.slice(0, 5).map((slot) => <PenIcon key={slot.id} kind={slotIcon(slot)} color={slot.color} />)
              ) : (
                <ItemPicture item={item} quick={preset.quickColors} />
              )}
              {i === endOf(items) - 1 && <Icon name="more" size={22} />}
            </span>
          ))}
        </div>

        <div className="field-label">In the toolbar</div>
        <div className="tb-tiles" ref={inRef}>
          {items.map((item) => tile(item, true))}
        </div>
        <div className="field-label">Not in the toolbar</div>
        <div className="tb-tiles out" ref={outRef}>
          {rest.map((item) => tile(item, false))}
          {!rest.length && <p>Drag a tool here to remove it from the toolbar.</p>}
        </div>
        <p className="settings-hint">
          Drag the tools into the order you want. Tools that are not in the toolbar stay in its “…” menu. To change a quick colour, press and hold it in the toolbar. Each toolbar preset has its own tools, which sync to your other devices.
        </p>
      </div>
      <div className="modal-actions">
        <button className="tb-reset" disabled={!preset.toolbar} onClick={() => save(undefined)}>
          Reset
        </button>
        <button className="primary" onClick={onClose}>
          Done
        </button>
      </div>
      {drag?.moved && (
        <div className="tb-tile tb-flying" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy }} aria-hidden="true">
          <ItemPicture item={drag.item} quick={preset.quickColors} />
          <span className="tb-label">{ITEM_LOOK[drag.item].label}</span>
        </div>
      )}
    </Modal>
  );
}

function ItemPicture({ item, quick }: { item: ToolbarItem; quick?: QuickColors }) {
  if (item === 'colors')
    return (
      <span className="tb-colors">
        {quickColorsOf(quick, 'pen').map((c, i) => (
          <i key={i} style={{ background: displayColor(c) }} />
        ))}
      </span>
    );
  if (item === 'history')
    return (
      <span className="tb-pair">
        <Icon name="undo" size={21} />
        <Icon name="redo" size={21} />
      </span>
    );
  return <Icon name={ITEM_LOOK[item].icon} size={23} />;
}
