/**
 * The user's own things that are not notes: favourite colours, stickers, papers and smart folders.
 * Kept in the meta table and synced inside library.json, like the toolbar presets.
 *
 * Merge: per entry the last change wins, and a removal is a change like any other. (So a colour
 * that was removed can be added again: its id is the colour itself.)
 */
import { useLiveQuery } from 'dexie-react-hooks';
import type { ID, LibraryItem, Page, PdfBackground, Stroke } from '../model/types';
import { mainDb, type NoteboardDB } from './db';
import { markLibraryChanged, type SortKey } from './library';

interface Entry {
  id: string;
  createdAt: number;
  updatedAt: number;
}

export type FavoriteColor = Entry;

/** A sticker or a paper: its ink is a small file of its own, so that library.json stays small. */
export interface SavedInk extends Entry {
  name: string;
  /** JSON file with a `SavedContent`. */
  fileId: ID;
  /** Pictures and the PDF its ink needs. */
  uses: ID[];
  width: number;
  height: number;
}
export interface SavedContent {
  strokes: Stroke[];
  background?: PdfBackground;
  paper?: string;
  template?: Page['template'];
}

/** What a smart folder shows: notebooks for which everything that is set is true. */
export interface SmartRule {
  /** Words in the name. */
  name?: string;
  /** At least one of these. */
  tags?: string[];
  favorite?: boolean;
  /** Edited in the last so many days. */
  days?: number;
}
export interface SmartFolder extends Entry {
  name: string;
  rule: SmartRule;
  /** Its own order; missing = the one chosen for the library. */
  sort?: SortKey;
}

export interface Collection<T> {
  items: T[];
  /** Removed entries and when. */
  gone: Record<string, number>;
}
export interface Collections {
  colors: Collection<FavoriteColor>;
  stickers: Collection<SavedInk>;
  papers: Collection<SavedInk>;
  smart: Collection<SmartFolder>;
}
export type Kind = keyof Collections;
type ItemOf<K extends Kind> = Collections[K]['items'][number];

export const COLLECTIONS_KEY = 'collections';
const empty = (): Collections => ({ colors: { items: [], gone: {} }, stickers: { items: [], gone: {} }, papers: { items: [], gone: {} }, smart: { items: [], gone: {} } });

export async function readCollections(db: NoteboardDB = mainDb): Promise<Collections> {
  return { ...empty(), ...(await db.getMeta<Partial<Collections>>(COLLECTIONS_KEY)) };
}

export function useCollection<K extends Kind>(kind: K): ItemOf<K>[] {
  return (useLiveQuery(async () => (await readCollections())[kind].items, [kind]) as ItemOf<K>[] | undefined) ?? [];
}

async function change<K extends Kind>(db: NoteboardDB, kind: K, edit: (c: Collection<ItemOf<K>>) => Collection<ItemOf<K>>): Promise<void> {
  await db.transaction('rw', db.meta, async () => {
    const all = await readCollections(db);
    await db.setMeta(COLLECTIONS_KEY, { ...all, [kind]: edit(all[kind] as Collection<ItemOf<K>>) });
    await markLibraryChanged(db);
  });
}

/** Adds an entry, or replaces the one with its id. */
export function putEntry<K extends Kind>(kind: K, entry: Omit<ItemOf<K>, 'updatedAt' | 'createdAt'> & { createdAt?: number }, db: NoteboardDB = mainDb): Promise<void> {
  return change(db, kind, (c) => {
    const before = c.items.find((i) => i.id === entry.id);
    // Later than a removal of the same entry, also when another device's clock is ahead.
    const updatedAt = Math.max(Date.now(), (c.gone[entry.id] ?? 0) + 1, (before?.updatedAt ?? 0) + 1);
    const next = { ...entry, createdAt: entry.createdAt ?? before?.createdAt ?? Date.now(), updatedAt } as ItemOf<K>;
    const { [entry.id]: _removed, ...gone } = c.gone;
    return { items: before ? c.items.map((i) => (i.id === entry.id ? next : i)) : [...c.items, next], gone };
  });
}

export function removeEntry(kind: Kind, id: string, db: NoteboardDB = mainDb): Promise<void> {
  return change(db, kind, (c) => ({
    items: c.items.filter((i) => i.id !== id) as typeof c.items,
    gone: { ...c.gone, [id]: Math.max(Date.now(), (c.items.find((i) => i.id === id)?.updatedAt ?? 0) + 1) },
  }));
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

function mergeOne<T extends Entry>(a: Collection<T>, b: Collection<T>): Collection<T> {
  const gone: Record<string, number> = { ...a.gone };
  for (const [id, at] of Object.entries(b.gone)) gone[id] = Math.max(gone[id] ?? 0, at);
  const byId = new Map<string, T>();
  for (const i of [...a.items, ...b.items]) {
    const other = byId.get(i.id);
    // Same time: by content, so that both devices choose the same one.
    if (!other || i.updatedAt > other.updatedAt || (i.updatedAt === other.updatedAt && canonical(i) > canonical(other))) byId.set(i.id, i);
  }
  for (const [id, i] of byId) {
    if ((gone[id] ?? 0) >= i.updatedAt) byId.delete(id);
    else delete gone[id];
  }
  return { items: [...byId.values()].sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1)), gone };
}

/** Kinds of a newer version are kept as well. */
export function mergeCollections(local: Partial<Collections>, remote: Partial<Collections>): { merged: Collections; localChanged: boolean; remoteChanged: boolean } {
  const none: Collection<Entry> = { items: [], gone: {} };
  const [l, r] = [local, remote].map((c) => c as Record<string, Collection<Entry>>) as [Record<string, Collection<Entry>>, Record<string, Collection<Entry>>];
  const merged: Record<string, Collection<Entry>> = {};
  for (const kind of new Set([...Object.keys(empty()), ...Object.keys(l), ...Object.keys(r)])) merged[kind] = mergeOne(l[kind] ?? none, r[kind] ?? none);
  const same = (c: Record<string, Collection<Entry>>) => Object.keys(merged).every((kind) => canonical(merged[kind]) === canonical(mergeOne(c[kind] ?? none, none)));
  return { merged: merged as unknown as Collections, localChanged: !same(l), remoteChanged: !same(r) };
}

/** Files that stickers and papers need (the clean-up and hiding must leave them). */
export async function collectionFiles(db: NoteboardDB): Promise<ID[]> {
  const { stickers, papers } = await readCollections(db);
  return [...stickers.items, ...papers.items].flatMap((s) => [s.fileId, ...s.uses]);
}

/** Whether a smart folder shows this item. */
export function matchesRule(item: LibraryItem, rule: SmartRule, now = Date.now()): boolean {
  if (item.kind !== 'notebook') return false;
  if (rule.favorite && !item.favorite) return false;
  if (rule.tags?.length && !item.tags.some((t) => rule.tags!.includes(t))) return false;
  if (rule.name && !item.name.toLowerCase().includes(rule.name.toLowerCase())) return false;
  // Whole days: "the last 7 days" does not lose a notebook in the middle of the day.
  if (rule.days && item.updatedAt < new Date(now).setHours(0, 0, 0, 0) - rule.days * 86_400_000) return false;
  return true;
}
