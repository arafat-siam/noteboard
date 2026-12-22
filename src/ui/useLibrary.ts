import { tell } from './ask';
import { useLiveQuery } from 'dexie-react-hooks';
import { listShares } from '../share/share';
import { useMemo } from 'react';
import { db } from '../db/db';
import { isVisible } from '../db/library';
import { trashedPages, type TrashEntry } from '../db/pageTrash';
import { saveErrorText } from '../db/unsaved';
import type { Folder, ID, LibraryItem } from '../model/types';
import { sync } from '../sync/instance';
import { expandLocalOnly } from '../sync/localOnly';

export interface LibraryState {
  all: LibraryItem[];
  byId: Map<ID, LibraryItem>;
  visible: LibraryItem[];
  folders: Folder[];
  tags: string[];
  trashed: LibraryItem[];
  /** Deleted pages that can be put back. */
  trashedPages: TrashEntry[];
  /** Items kept on this iPad only (marked ones and everything inside them). */
  localOnly: Set<ID>;
  /** The items the user marked themselves. */
  localOnlyRoots: Set<ID>;
  /** Items with a share link. */
  shared: Set<ID>;
}

export function useLibrary(): LibraryState | undefined {
  const items = useLiveQuery(() => db.items.toArray(), []);
  const roots = useLiveQuery(async () => new Set((await db.getMeta<ID[]>('localOnlyIds')) ?? []), []);
  const links = useLiveQuery(() => listShares(db), []);
  return useMemo(() => {
    if (!items) return undefined;
    const byId = new Map(items.map((i) => [i.id, i]));
    const visible = items.filter((i) => isVisible(byId, i.id));
    const folders = visible.filter((i): i is Folder => i.kind === 'folder');
    const tags = [...new Set(visible.flatMap((i) => (i.kind === 'notebook' ? i.tags : [])))].sort((a, b) =>
      a.localeCompare(b),
    );
    // Trash shows what the user trashed, not every item inside a trashed folder.
    const trashed = items
      .filter((i) => !i.deleted && i.trashedAt)
      .sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
    const localOnlyRoots = roots ?? new Set<ID>();
    const localOnly = expandLocalOnly(items, localOnlyRoots);
    return { all: items, byId, visible, folders, tags, trashed, trashedPages: trashedPages(byId), localOnly, localOnlyRoots, shared: new Set((links ?? []).map((s) => s.itemId)) };
  }, [items, roots, links]);
}

/** Runs a library action, reports failures, and schedules a Drive sync. */
export async function act(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
    sync.syncSoon();
  } catch (error) {
    tell(saveErrorText(error));
  }
}

export function pathOf(byId: Map<ID, LibraryItem>, item: LibraryItem): string {
  const names: string[] = [];
  let current = item.parentId;
  const seen = new Set<ID>();
  while (current && !seen.has(current)) {
    const parent = byId.get(current);
    if (!parent) break;
    names.unshift(parent.name);
    seen.add(current);
    current = parent.parentId;
  }
  return ['Library', ...names].join(' › ');
}
