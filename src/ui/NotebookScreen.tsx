import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ToolKind } from '../ink/InkPage';
import { getGuide, onGuideChange, setGuide } from '../ink/guides';
import { setInkDark } from '../ink/inkTheme';
import { startDrag } from './dnd';
import { isPalmSized, PALM_GUARD_MS, penActiveWithin } from '../ink/penState';
import { isControl } from '../ink/InkPage';
import { updatePreset } from '../ink/presets';
import { toolbarOf } from '../ink/toolbar';
import { newId, type ID } from '../model/types';
import { onPencilGesture } from '../pencil/bridge';
import { sync } from '../sync/instance';
import { SideBySideDialog } from './CopyPageDialog';
import { GuideOverlay, toggleGuide } from './GuideOverlay';
import { Icon } from './Icon';
import { MenuItem, MenuSeparator } from './Menu';
import { NotebookEditor, type Side, type SideHandle, type SideState } from './NotebookEditor';
import { QuickPalette } from './QuickPalette';
import { clampShare, readShare, writePair, writeShare } from './sideBySide';
import { ToolPalette, usePaletteLayout, type PaletteLayout } from './ToolPalette';
import { useEditorTools } from './useEditorTools';

const KEY_TOOLS: Record<string, ToolKind> = { p: 'pen', h: 'highlighter', e: 'eraser', l: 'lasso', k: 'laser', t: 'text', s: 'shape', a: 'tape', g: 'hand' };

/**
 * The screen with an open notebook, or two side by side (iPad on its side) or one above the other
 * (upright). It has the one toolbar, the ruler and the hover palette; each side is a NotebookEditor
 * with its own page, zoom and undo. A side stays mounted while the other one opens, closes or
 * changes places, so nothing in it is lost.
 */
export function NotebookScreen(props: {
  notebookId: ID;
  pageId?: ID;
  /** A second notebook, open from the start. */
  beside?: ID;
  /** Two notebooks are possible here (not on phones, not in the hidden notes). */
  canSplit: boolean;
  /** Asked before another notebook is opened on this screen; false = it cannot be opened now. */
  onOpening: (id: ID) => Promise<boolean>;
  onClose: () => void;
}) {
  const { canSplit, onOpening, onClose } = props;
  const [activeKey, setActiveKey] = useState('');
  const activeRef = useRef(activeKey);
  const [states, setStates] = useState<Record<string, SideState>>({});

  const newSide = (notebookId: ID, pageId?: ID): Side => {
    const key = newId();
    const activate = () => {
      if (activeRef.current === key) return;
      activeRef.current = key;
      setActiveKey(key);
    };
    return { key, notebookId, pageId, handle: { current: null }, activate, isActive: () => activeRef.current === key, onState: (state) => setStates((all) => ({ ...all, [key]: state })) };
  };
  /** In the order they were opened; `flipped` = the second one is at the left (or top). */
  const [sides, setSides] = useState<Side[]>(() => [newSide(props.notebookId, props.pageId), ...(props.beside && canSplit ? [newSide(props.beside)] : [])]);
  const [flipped, setFlipped] = useState(false);
  /** The sides change places, gliding there. */
  const glide = useRef<Map<Element, DOMRect> | null>(null);
  const swap = () => {
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      glide.current = new Map([...(areaRef.current?.querySelectorAll(':scope > .side') ?? [])].map((el) => [el, el.getBoundingClientRect()]));
    }
    setFlipped((f) => !f);
  };
  useLayoutEffect(() => {
    for (const [el, was] of glide.current ?? []) {
      const now = el.getBoundingClientRect();
      el.animate([{ transform: `translate(${was.left - now.left}px, ${was.top - now.top}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
    glide.current = null;
  }, [flipped]);
  // What a closed side said is dropped (it holds on to its page area).
  useEffect(() => setStates((all) => Object.fromEntries(Object.entries(all).filter(([key]) => sidesRef.current.some((s) => s.key === key)))), [sides]);
  const two = sides.length === 2;
  const [first, second] = flipped && two ? [sides[1]!, sides[0]!] : [sides[0]!, sides[1]];
  // Always one of the sides on the screen.
  if (!sides.some((s) => s.key === activeRef.current)) activeRef.current = first.key;
  const active = sides.find((s) => s.key === activeRef.current)!;
  const state = states[active.key];
  const activeHandle = useRef<Side>(active);
  activeHandle.current = active;

  // The colours in the toolbar are shown as on the pages of the active side.
  setInkDark(!!state?.dark);
  useEffect(() => () => void setInkDark(false), []);

  const [upright, setUpright] = useState(() => window.matchMedia('(orientation: portrait)').matches);
  useEffect(() => {
    const turned = window.matchMedia('(orientation: portrait)');
    const onTurn = () => setUpright(turned.matches);
    turned.addEventListener('change', onTurn);
    return () => turned.removeEventListener('change', onTurn);
  }, []);

  // ---- The pair on this device ----
  const pairKey = two ? `${first.notebookId}|${second!.notebookId}` : '';
  useEffect(() => {
    if (two) writePair([first.notebookId, second!.notebookId]);
  }, [pairKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const [choosing, setChoosing] = useState<null | { replace: Side | null }>(null);
  const open = async (id: ID, replace: Side | null) => {
    if (!(await onOpening(id))) return;
    const side = newSide(id);
    setSides((all) => (replace ? all.map((s) => (s.key === replace.key ? side : s)) : [...all.slice(0, 1), side]));
    if (!replace) setFlipped(false);
    side.activate();
  };
  const openRef = useRef(open);
  openRef.current = open;
  const openLinked = useCallback((side: Side, id: ID) => void openRef.current(id, side), []);
  const beside = useCallback(() => setChoosing({ replace: null }), []);
  const closeSide = (side: Side) => {
    setSides((all) => all.filter((s) => s.key !== side.key));
    setFlipped(false);
    writePair(null);
  };
  const closeSecond = useRef(() => {});
  closeSecond.current = () => second && closeSide(second);
  const onCloseSecond = useCallback(() => closeSecond.current(), []);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const onCloseScreen = useCallback(() => closeRef.current(), []);

  // ---- Tools, shared by both sides ----
  const [palette, setPalette] = useState<{ x: number; y: number } | null>(null);
  const sidesRef = useRef(sides);
  sidesRef.current = sides;
  const openPalette = useCallback((x: number, y: number) => {
    const key = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-side]')?.dataset.side;
    sidesRef.current.find((s) => s.key === key)?.activate();
    setPalette({ x, y });
  }, []);
  const closePalette = useCallback(() => setPalette(null), []);
  const { tools, slots, preset, presetId, presetState, presetActions, customize, dialogs } = useEditorTools(openPalette);
  const { settings, selectTool, update } = tools;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const previousTool = useRef<ToolKind>('pen');
  const undo = useCallback(() => activeHandle.current.handle.current?.undo(), []);
  const redo = useCallback(() => activeHandle.current.handle.current?.redo(), []);

  const { selectSlot } = slots;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing into a text box, field or menu is not a shortcut.
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (!mod) {
        const tool = KEY_TOOLS[e.key.toLowerCase()];
        if (tool) selectTool(tool);
      }
    };
    window.addEventListener('keydown', onKey);
    // Pencil gestures forwarded by the Noteboard Shell app (web pages can't receive them).
    const offPencil = onPencilGesture(({ gesture, point }) => {
      if (gesture === 'doubleTap') {
        // Like Apple Notes: double-tap flips between the current tool and the eraser.
        const current = settingsRef.current.tool;
        if (current === 'eraser') {
          if (previousTool.current === 'lasso' || previousTool.current === 'hand') selectTool(previousTool.current);
          else selectSlot(settingsRef.current.activeSlot);
        } else {
          previousTool.current = current;
          selectTool('eraser');
        }
      } else {
        // Squeeze (Pencil Pro): open the quick palette right under the Pencil tip.
        openPalette(point?.x ?? window.innerWidth / 2, point?.y ?? window.innerHeight / 2);
      }
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      offPencil();
    };
  }, [undo, redo, selectTool, selectSlot, openPalette]);

  const [guideKind, setGuideKind] = useState(() => getGuide()?.kind ?? null);
  useEffect(() => onGuideChange(() => setGuideKind(getGuide()?.kind ?? null)), []);
  // The ruler is put away when leaving the notebook.
  useEffect(() => () => setGuide(null), []);

  // ---- Toolbar ----
  const [chosenLayout, setChosenLayout] = usePaletteLayout();
  // Two notebooks have their own buttons at the top, so a toolbar up there gets a row of its own.
  const docked = two && chosenLayout.style === 'floating' && chosenLayout.side === 'top';
  const layout: PaletteLayout = docked ? { ...chosenLayout, style: 'docked' } : chosenLayout;
  const setLayout = (next: PaletteLayout) => setChosenLayout(docked && next.side !== 'top' ? { ...next, style: 'floating' } : docked ? { ...next, style: chosenLayout.style } : next);
  const tapHides = !!layout.tapHidesBars;
  const [hiddenState, setBarsHidden] = useState(false);
  const barsHidden = tapHides && hiddenState;
  const classes = `palette-${barsHidden ? 'floating' : layout.style} palette-${layout.side}`;
  const bars = useMemo(() => ({ classes: two ? '' : classes, tapHides, hidden: barsHidden, toggle: () => setBarsHidden((h) => !h) }), [two, classes, tapHides, barsHidden]);
  const [outerBody, setOuterBody] = useState<HTMLElement | null>(null);
  const host = two ? outerBody : state?.body;
  // The Back button in the bottom left corner: the toolbar makes room for it there. A docked one
  // is below both sides, so nothing is in its way.
  const corner = upright ? second : first;
  const backShown = two ? layout.style === 'floating' && !!states[corner!.key]?.back : !!state?.back;

  // ---- Sides ----
  const [share, setShare] = useState(readShare);
  const areaRef = useRef<HTMLDivElement>(null);
  // On another screen size the sides keep their smallest width.
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!two || !area) return;
    const keep = () => setShare((s) => clampShare(s, upright ? 0 : area.clientWidth));
    keep();
    const observer = new ResizeObserver(keep);
    observer.observe(area);
    return () => observer.disconnect();
  }, [two, upright]);
  /** A notebook dragged by its name onto the other side changes places with it. */
  const dragSide = (e: React.PointerEvent<HTMLDivElement>) => {
    const name = (e.target as Element).closest('.pages-button');
    if (!name || !two || e.button > 0 || !e.isPrimary) return;
    const own = e.currentTarget;
    const { pointerId: id, clientX, clientY } = e;
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    const onMove = (m: PointerEvent) => {
      if (m.pointerId !== id || Math.hypot(m.clientX - clientX, m.clientY - clientY) < 10) return;
      stop();
      startDrag(id, { x: m.clientX, y: m.clientY }, own, {
        name: name.querySelector('.pages-button-title')?.textContent ?? '',
        over: (el) => {
          const target = el.closest<HTMLElement>('.side');
          return target && target !== own ? { target, hint: 'Swap sides', drop: swap } : null;
        },
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  const [whereFirst, whereSecond] = upright ? ['top', 'bottom'] : ['left', 'right'];

  return (
    <div className={`screen${two ? ' two' : ''}${upright ? ' upright' : ''}`}>
      <div className={two ? `editor-body ${classes}` : 'screen-body'} ref={setOuterBody}>
        <div className="sides" ref={areaRef}>
          {sides.map((side) => (
            <div
              key={side.key}
              className="side"
              data-side={side.key}
              data-place={side === first ? 'first' : 'second'}
              style={two ? { order: side === first ? 0 : 2, flexGrow: side === first ? share : 1 - share } : undefined}
              onPointerDownCapture={(e) => {
                // A hand resting on the other side does not switch to it.
                if (e.pointerType === 'touch' && !isControl(e.target) && (isPalmSized(e) || penActiveWithin(PALM_GUARD_MS))) return;
                side.activate();
                dragSide(e);
              }}
            >
              <NotebookEditor
                side={side}
                tools={tools}
                bars={bars}
                split={two ? (side === first ? 'first' : 'second') : null}
                onClose={side === first ? onCloseScreen : onCloseSecond}
                onOpenNotebook={openLinked}
                onBeside={canSplit && !two ? beside : undefined}
              />
            </div>
          ))}
          {two && (
            <Divider
              upright={upright}
              area={areaRef}
              handles={() => sides.map((s) => s.handle.current)}
              onShare={(next) => {
                setShare(next);
                writeShare(next);
              }}
              menu={(close) => {
                const then = (run: () => void) => () => {
                  close();
                  run();
                };
                return (
                  <>
                    <MenuItem icon="swap" label="Swap sides" onClick={then(swap)} />
                    <MenuSeparator />
                    <MenuItem icon="notebook" label={`Change the ${whereFirst} notebook`} onClick={then(() => setChoosing({ replace: first }))} />
                    <MenuItem icon="notebook" label={`Change the ${whereSecond} notebook`} onClick={then(() => setChoosing({ replace: second! }))} />
                    <MenuSeparator />
                    <MenuItem icon="close" label={`Close the ${whereFirst} side`} onClick={then(() => closeSide(first))} />
                    <MenuItem icon="close" label={`Close the ${whereSecond} side`} onClick={then(() => closeSide(second!))} />
                  </>
                );
              }}
            />
          )}
        </div>
      </div>

      {host &&
        createPortal(
          <ToolPalette
            settings={settings}
            update={update}
            selectTool={selectTool}
            {...slots}
            toolbar={toolbarOf(preset?.toolbar)}
            onCustomize={customize}
            quickColors={preset?.quickColors}
            onQuickColors={(quickColors) => presetId && void updatePreset(presetId, { quickColors }).then(() => sync.syncSoon())}
            history={{ undo, redo, canUndo: !!state?.canUndo, canRedo: !!state?.canRedo }}
            guide={guideKind}
            onGuide={toggleGuide}
            layout={layout}
            setLayout={setLayout}
            onSelectAll={() => active.handle.current?.selectAll()}
            barsHidden={barsHidden}
            backShown={backShown}
            presets={presetState?.presets ?? []}
            presetId={presetId}
            defaultPresetId={presetState?.defaultId ?? null}
            presetActions={presetActions}
            onShowBars={() => setBarsHidden(false)}
          />,
          host,
        )}
      {dialogs}
      <GuideOverlay scale={state?.scale ?? 1} />
      {palette && (
        <QuickPalette x={palette.x} y={palette.y} settings={settings} selectSlot={selectSlot} selectTool={selectTool} updateSlot={slots.updateSlot} undo={undo} redo={redo} onClose={closePalette} />
      )}
      {choosing && (
        <SideBySideDialog
          title={choosing.replace ? 'Choose another notebook' : 'Open side by side'}
          currentNotebookId={(choosing.replace ?? first).notebookId}
          onChoose={(id) => void open(id, choosing.replace)}
          onClose={() => setChoosing(null)}
        />
      )}
    </div>
  );
}

/** Between the two notebooks: drag it to share the screen differently, tap it for the menu. */
function Divider(props: {
  upright: boolean;
  area: React.RefObject<HTMLDivElement>;
  handles: () => (SideHandle | null)[];
  onShare: (share: number) => void;
  menu: (close: () => void) => React.ReactNode;
}) {
  const { upright } = props;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !rootRef.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button > 0 || (e.pointerType === 'touch' && (isPalmSized(e) || penActiveWithin(0)))) return;
    const area = props.area.current;
    const before = area?.querySelector<HTMLElement>('[data-place="first"]');
    const after = area?.querySelector<HTMLElement>('[data-place="second"]');
    if (!area || !before || !after) return;
    e.preventDefault();
    const id = e.pointerId;
    const at = (p: { clientX: number; clientY: number }) => (upright ? p.clientY : p.clientX);
    const start = at(e);
    const box = area.getBoundingClientRect();
    const size = upright ? box.height : box.width;
    const bar = rootRef.current!.getBoundingClientRect();
    const thickness = upright ? bar.height : bar.width;
    // Where the divider was taken hold of, so it does not jump to the finger.
    const grip = start - (upright ? bar.top - box.top : bar.left - box.left);
    let share = 0;
    let dragging = false;
    let frame = 0;
    const handles = props.handles();
    // Only the sizes of the two sides change while dragging; React and the canvases wait.
    const show = () => {
      frame = 0;
      before.style.flexGrow = String(share);
      after.style.flexGrow = String(1 - share);
      for (const h of handles) h?.resizeMove();
    };
    const onMove = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      if (!dragging) {
        if (Math.abs(at(m) - start) < 5) return;
        dragging = true;
        setOpen(false);
        for (const h of handles) h?.resizeStart();
      }
      share = clampShare((at(m) - grip) / (size - thickness), upright ? 0 : size - thickness);
      frame ||= requestAnimationFrame(show);
    };
    const onEnd = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (frame) cancelAnimationFrame(frame);
      if (!dragging) {
        if (m.type === 'pointerup') setOpen((o) => !o);
        return;
      }
      show();
      for (const h of handles) h?.resizeEnd();
      props.onShare(share);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  return (
    <div className="side-divider" ref={rootRef}>
      <div className="side-divider-bar" onPointerDown={onPointerDown}>
        <button
          className="side-divider-grip"
          aria-label="Side by side options. Drag to resize"
          title="Drag to resize, tap for options"
          aria-haspopup="menu"
          aria-expanded={open}
          // Taps are handled above; this is for the keyboard.
          onClick={(e) => e.detail === 0 && setOpen((o) => !o)}
        >
          <Icon name="more" size={18} />
        </button>
      </div>
      {open && (
        <div className="dropdown" role="menu">
          {props.menu(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
