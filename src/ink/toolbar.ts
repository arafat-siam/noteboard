/**
 * What the toolbar holds and in which order (Customize toolbar). Saved in each toolbar preset, so
 * it syncs with the pens. Every tool that is not in the toolbar is in its "…" menu.
 */
export type ToolbarItem =
  | 'pens'
  | 'hand'
  | 'eraser'
  | 'lasso'
  | 'text'
  | 'shape'
  | 'tape'
  | 'laser'
  | 'ruler'
  | 'protractor'
  | 'history'
  | 'colors';

/** Everything there is, in the order the "…" menu lists it. */
export const TOOLBAR_ITEMS: ToolbarItem[] = ['pens', 'hand', 'eraser', 'lasso', 'text', 'shape', 'tape', 'laser', 'ruler', 'protractor', 'history', 'colors'];
export const DEFAULT_TOOLBAR: ToolbarItem[] = ['pens', 'hand', 'eraser', 'lasso', 'text', 'shape', 'colors'];

/**
 * A saved toolbar, made safe to show: no repeats, nothing this version does not know (a newer
 * version may have saved it), and always with the pens.
 */
export function toolbarOf(saved: readonly string[] | undefined): ToolbarItem[] {
  if (!saved) return DEFAULT_TOOLBAR;
  const items = [...new Set(saved)].filter((x): x is ToolbarItem => (TOOLBAR_ITEMS as string[]).includes(x));
  return items.includes('pens') ? items : ['pens', ...items];
}

/** The toolbar with `item` at `index` (counted without it), or taken out (null). Pens always stay. */
export function placeItem(items: ToolbarItem[], item: ToolbarItem, index: number | null): ToolbarItem[] {
  if (index === null && item === 'pens') return items;
  const rest = items.filter((x) => x !== item);
  if (index !== null) rest.splice(Math.max(0, Math.min(rest.length, index)), 0, item);
  return rest;
}

/** Where a tool goes when it is added: after the others, but before colours at the end. */
export const endOf = (items: ToolbarItem[]) => (items[items.length - 1] === 'colors' ? items.length - 1 : items.length);

/**
 * What is shown when `folded` items do not fit: the last ones move under "…", except the pens and
 * the tool in hand, which is always in sight (also when it is not in the toolbar at all).
 */
export function shownItems(items: ToolbarItem[], folded: number, inHand: ToolbarItem | null): ToolbarItem[] {
  let out = items.slice();
  for (let i = out.length - 1; i >= 0 && folded > 0; i--) {
    if (out[i] === 'pens' || out[i] === inHand) continue;
    out.splice(i, 1);
    folded--;
  }
  if (inHand && !out.includes(inHand)) out = placeItem(out, inHand, endOf(out));
  return out;
}
