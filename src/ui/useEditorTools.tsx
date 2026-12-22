import { askConfirm } from './ask';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isBrushKind } from '../ink/brushes';
import type { ToolKind, ToolSettings } from '../ink/InkPage';
import { DEFAULT_POINTER, DEFAULT_SHAPE, DEFAULT_SLOTS, DEFAULT_TAPE, DEFAULT_TEXT, PEN_COLORS, type PenSlot } from '../ink/palette';
import { activePresetId, readPresets, setActivePresetId, updatePreset, usePresets, writePresets } from '../ink/presets';
import { newId as makeId } from '../model/types';
import { sync } from '../sync/instance';
import { CustomizeToolbar } from './CustomizeToolbar';
import { PromptDialog } from './Dialogs';

/*
 * The tools in hand and the toolbar's presets: one set for the whole screen, also with two
 * notebooks side by side.
 */

/** Puts a pen from the tray in hand: the drawing fields mirror the chosen slot. */
function withSlot(s: ToolSettings, id: string): ToolSettings {
  const slot = s.slots.find((x) => x.id === id) ?? s.slots[0];
  if (!slot) return s;
  return slot.kind === 'pen'
    ? { ...s, activeSlot: slot.id, tool: 'pen', color: slot.color, penSize: slot.size, penBrush: isBrushKind(slot.brush) ? slot.brush : 'fountain', penStyle: slot.penStyle, penDash: slot.dash }
    : { ...s, activeSlot: slot.id, tool: 'highlighter', highlighterColor: slot.color, highlighterSize: slot.size, highlighterStyle: slot.penStyle };
}

const ALL_TOOLS: ToolKind[] = ['pen', 'highlighter', 'eraser', 'lasso', 'laser', 'text', 'shape', 'tape'];
/**
 * Tools kept in hand across launches (pens are restored from their slot). Never the hand: the
 * Pencil would seem not to write.
 */
const STICKY_TOOLS: ToolKind[] = ['eraser', 'lasso', 'laser', 'text', 'shape', 'tape'];

const DEFAULT_SETTINGS: ToolSettings = withSlot(
  {
    tool: 'pen',
    color: PEN_COLORS[0]!,
    highlighterColor: '#ffe14d',
    penSize: 2.5,
    highlighterSize: 20,
    eraserSize: 18,
    penBrush: 'fountain',
    eraserMode: 'stroke',
    shapeSnap: true,
    fingerDraws: false,
    hoverPalette: true,
    slots: DEFAULT_SLOTS,
    activeSlot: DEFAULT_SLOTS[0]!.id,
    text: DEFAULT_TEXT,
    shape: DEFAULT_SHAPE,
    tape: DEFAULT_TAPE,
    pointer: DEFAULT_POINTER,
  },
  DEFAULT_SLOTS[0]!.id,
);

function loadSettings(): ToolSettings {
  try {
    const saved = JSON.parse(localStorage.getItem('noteboard.tools') ?? '{}') as Partial<ToolSettings>;
    const merged: ToolSettings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      // Settings saved by older versions lack the newer tools: fill in their defaults.
      text: { ...DEFAULT_TEXT, ...saved.text },
      shape: { ...DEFAULT_SHAPE, ...saved.shape },
      tape: { ...DEFAULT_TAPE, ...saved.tape },
      pointer: { ...DEFAULT_POINTER, ...saved.pointer },
    };
    if (!Array.isArray(saved.slots) || !saved.slots.length) merged.slots = DEFAULT_SLOTS;
    if (!ALL_TOOLS.includes(merged.tool)) merged.tool = 'pen';
    // Keep using the eraser/lasso/… if that was in hand; otherwise restore the pen in hand.
    return STICKY_TOOLS.includes(merged.tool)
      ? { ...withSlot(merged, merged.activeSlot), tool: merged.tool }
      : withSlot(merged, merged.activeSlot);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** What a notebook needs to know of the tools. The same object until one of them changes. */
export interface EditorTools {
  settings: ToolSettings;
  update: (patch: Partial<ToolSettings>) => void;
  selectTool: (tool: ToolKind) => void;
  requestSelect: () => void;
  /** The hover palette, at this point of the screen. */
  openPalette: (x: number, y: number) => void;
}

export function useEditorTools(openPalette: (x: number, y: number) => void) {
  const [settings, setSettings] = useState<ToolSettings>(loadSettings);
  useEffect(() => {
    try {
      localStorage.setItem('noteboard.tools', JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  // ---- Toolbar presets: the pens in the tray belong to the preset in hand -------------------
  const presetState = usePresets();
  const [presetId, setPresetId] = useState<string | null>(activePresetId);
  /** Slots this device last saved into the preset (so our own write isn't applied back). */
  const lastPresetWrite = useRef<string | null>(null);
  const creatingPreset = useRef(false);
  const [presetDialog, setPresetDialog] = useState<null | { kind: 'new' } | { kind: 'rename'; id: string }>(null);
  const applySlots = (slots: PenSlot[]) =>
    setSettings((s) => withSlot({ ...s, slots }, slots.some((x) => x.id === s.activeSlot) ? s.activeSlot : slots[0]!.id));
  useEffect(() => {
    if (!presetState) return;
    if (!presetState.presets.length) {
      // First run: the current tray becomes the "Default" preset (once, while the save lands).
      if (creatingPreset.current) return;
      creatingPreset.current = true;
      const id = makeId();
      const now = Date.now();
      lastPresetWrite.current = JSON.stringify(settings.slots);
      void writePresets({ ...presetState, presets: [{ id, name: 'Default', slots: settings.slots, updatedAt: now }], defaultId: id, defaultAt: now }).then(() => sync.syncSoon());
      setActivePresetId(id);
      setPresetId(id);
      return;
    }
    const current =
      presetState.presets.find((x) => x.id === presetId) ??
      presetState.presets.find((x) => x.id === presetState.defaultId) ??
      presetState.presets[0]!;
    if (current.id !== presetId) {
      setActivePresetId(current.id);
      setPresetId(current.id);
    }
    // Changed on another device (or switched): put its pens in the tray.
    const incoming = JSON.stringify(current.slots);
    if (incoming !== lastPresetWrite.current && incoming !== JSON.stringify(settings.slots) && current.slots.length) {
      lastPresetWrite.current = incoming;
      applySlots(current.slots);
    } else if (incoming === JSON.stringify(settings.slots)) lastPresetWrite.current = incoming; // known: not news when another part of the preset changes
  }, [presetState, presetId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pens edited in the tray are saved into the preset in hand.
  useEffect(() => {
    if (!presetState || !presetId) return;
    const json = JSON.stringify(settings.slots);
    const current = presetState.presets.find((x) => x.id === presetId);
    if (!current || JSON.stringify(current.slots) === json) return;
    const timer = window.setTimeout(() => {
      lastPresetWrite.current = json;
      void updatePreset(presetId, { slots: settings.slots }).then(() => sync.syncSoon());
    }, 800);
    return () => window.clearTimeout(timer);
  }, [settings.slots, presetId]); // eslint-disable-line react-hooks/exhaustive-deps
  const presetActions = {
    switchTo: (id: string) => {
      const target = presetState?.presets.find((x) => x.id === id);
      if (!target) return;
      lastPresetWrite.current = JSON.stringify(target.slots);
      setActivePresetId(id);
      setPresetId(id);
      applySlots(target.slots);
    },
    create: () => setPresetDialog({ kind: 'new' }),
    rename: (id: string) => setPresetDialog({ kind: 'rename', id }),
    setDefault: (id: string) =>
      void readPresets()
        .then((st) => writePresets({ ...st, defaultId: id, defaultAt: Date.now() }))
        .then(() => sync.syncSoon()),
    remove: async (id: string) => {
      const target = presetState?.presets.find((x) => x.id === id);
      if (!target || (presetState?.presets.length ?? 0) <= 1) return;
      if (!(await askConfirm(`Delete the preset “${target.name}”?`, { text: 'The pens in it will be removed from this toolbar preset.', action: 'Delete', danger: true }))) return;
      void readPresets()
        .then((st) => {
          const presets = st.presets.filter((x) => x.id !== id);
          return writePresets({ ...st, presets, deletedIds: [...st.deletedIds, id], defaultId: st.defaultId === id ? presets[0]!.id : st.defaultId, defaultAt: st.defaultId === id ? Date.now() : st.defaultAt });
        })
        .then(() => sync.syncSoon());
    },
  };

  const preset = presetState?.presets.find((x) => x.id === presetId);
  const [customizing, setCustomizing] = useState(false);

  const update = useCallback((patch: Partial<ToolSettings>) => setSettings((s) => ({ ...s, ...patch })), []);
  const selectTool = useCallback((tool: ToolKind) => {
    if (tool === 'pen' || tool === 'highlighter') {
      setSettings((s) => withSlot(s, s.slots.find((x) => x.kind === tool)?.id ?? s.activeSlot));
      return;
    }
    setSettings((s) => ({ ...s, tool }));
  }, []);
  const selectSlot = useCallback((id: string) => setSettings((s) => withSlot(s, id)), []);
  const updateSlot = useCallback(
    (patch: Partial<PenSlot>) =>
      setSettings((s) => withSlot({ ...s, slots: s.slots.map((x) => (x.id === s.activeSlot ? { ...x, ...patch } : x)) }, s.activeSlot)),
    [],
  );
  const addSlot = useCallback(() => {
    // A new pen starts as a copy of the one in hand, ready for a different colour or size.
    const id = makeId();
    setSettings((s) => {
      const base = s.slots.find((x) => x.id === s.activeSlot) ?? DEFAULT_SLOTS[0]!;
      const index = s.slots.findIndex((x) => x.id === base.id);
      const slots = [...s.slots];
      slots.splice(index + 1, 0, { ...base, id });
      return withSlot({ ...s, slots }, id);
    });
  }, []);
  /** Drag to reorder: the tray (and the hover palette) use this order; it's saved in the preset. */
  const moveSlot = useCallback((id: string, toIndex: number) => {
    setSettings((s) => {
      const from = s.slots.findIndex((x) => x.id === id);
      if (from < 0) return s;
      const slots = [...s.slots];
      const [moved] = slots.splice(from, 1);
      slots.splice(Math.max(0, Math.min(slots.length, toIndex)), 0, moved!);
      return { ...s, slots };
    });
  }, []);
  const removeSlot = useCallback((id: string) => {
    setSettings((s) => {
      if (s.slots.length <= 1) return s;
      const index = s.slots.findIndex((x) => x.id === id);
      const slots = s.slots.filter((x) => x.id !== id);
      const next = slots[Math.max(0, index - 1)]!;
      return withSlot({ ...s, slots }, next.id);
    });
  }, []);
  const requestSelect = useCallback(() => setSettings((s) => (s.tool === 'lasso' ? s : { ...s, tool: 'lasso' })), []);
  const tools = useMemo<EditorTools>(() => ({ settings, update, selectTool, requestSelect, openPalette }), [settings, update, selectTool, requestSelect, openPalette]);

  const dialogs: ReactNode = (
    <>
    {customizing && <CustomizeToolbar presetId={presetId} onClose={() => setCustomizing(false)} />}
    {presetDialog && (
      <PromptDialog
        title={presetDialog.kind === 'new' ? 'New toolbar preset' : 'Rename preset'}
        initial={presetDialog.kind === 'new' ? 'New preset' : presetState?.presets.find((x) => x.id === presetDialog.id)?.name ?? ''}
        confirmLabel={presetDialog.kind === 'new' ? 'Create' : 'Rename'}
        onConfirm={(name) => {
          const clean = name.trim().slice(0, 40) || 'Preset';
          if (presetDialog.kind === 'new') {
            // A new preset starts with the pens and tools now in the toolbar.
            const id = makeId();
            void readPresets()
              .then((st) => writePresets({ ...st, presets: [...st.presets, { id, name: clean, slots: settings.slots, ...(preset?.toolbar && { toolbar: preset.toolbar }), ...(preset?.quickColors && { quickColors: preset.quickColors }), updatedAt: Date.now() }] }))
              .then(() => {
                lastPresetWrite.current = JSON.stringify(settings.slots);
                setActivePresetId(id);
                setPresetId(id);
                sync.syncSoon();
              });
          } else {
            const id = presetDialog.id;
            void updatePreset(id, { name: clean }).then(() => sync.syncSoon());
          }
        }}
        onClose={() => setPresetDialog(null)}
      />
    )}
    </>
  );
  return { tools, slots: { selectSlot, updateSlot, addSlot, moveSlot, removeSlot }, preset, presetId, presetState, presetActions, customize: () => setCustomizing(true), dialogs };
}
