import type { LibraryItem, Page, TrashedPage } from '../model/types';

/**
 * Merges two copies of a page without losing ink from either device.
 * Strokes are immutable and identified by id, so the merge is a set union minus
 * erased ids (tombstones). Page settings use last-writer-wins.
 */
export function mergePage(local: Page, remote: Page): Page {
  const tombstones = new Set([...local.deletedStrokeIds, ...remote.deletedStrokeIds]);
  const byId = new Map<string, Page['strokes'][number]>();
  for (const s of remote.strokes) if (!tombstones.has(s.id)) byId.set(s.id, s);
  for (const s of local.strokes) if (!tombstones.has(s.id)) byId.set(s.id, s);
  const strokes = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const newer = local.updatedAt >= remote.updatedAt ? local : remote;
  // A whiteboard page grown on both devices keeps the larger size, so no ink ends up off the page.
  const grown = newer.grows ? { width: Math.max(local.width, remote.width), height: Math.max(local.height, remote.height) } : {};
  return {
    ...newer,
    ...grown,
    strokes,
    deletedStrokeIds: [...tombstones].sort(),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
  };
}

/** Same ink, tombstones and settings (ignores sync bookkeeping). */
export function samePageContent(a: Page, b: Page): boolean {
  if (a.template !== b.template || a.strokes.length !== b.strokes.length) return false;
  if (a.width !== b.width || a.height !== b.height || (a.paper ?? '') !== (b.paper ?? '') || !!a.grows !== !!b.grows) return false;
  if (a.deletedStrokeIds.length !== b.deletedStrokeIds.length) return false;
  const ids = new Set(a.strokes.map((s) => s.id));
  if (!b.strokes.every((s) => ids.has(s.id))) return false;
  const tomb = new Set(a.deletedStrokeIds);
  return b.deletedStrokeIds.every((id) => tomb.has(id));
}

export interface LibraryMergeResult {
  merged: LibraryItem[];
  /** Remote had newer data; local database must be updated. */
  localChanged: boolean;
  /** Local had newer data; library.json must be uploaded. */
  remoteChanged: boolean;
}

/** Per-item last-writer-wins. Permanent deletion is sticky so purged items never come back. */
export function mergeLibrary(local: LibraryItem[], remote: LibraryItem[]): LibraryMergeResult {
  const localById = new Map(local.map((i) => [i.id, i]));
  const remoteById = new Map(remote.map((i) => [i.id, i]));
  const merged: LibraryItem[] = [];
  let localChanged = false;
  let remoteChanged = false;

  for (const id of new Set([...localById.keys(), ...remoteById.keys()])) {
    const l = localById.get(id);
    const r = remoteById.get(id);
    if (!r) {
      merged.push(l!);
      remoteChanged = true;
      continue;
    }
    if (!l) {
      merged.push(r);
      localChanged = true;
      continue;
    }
    // Same time on both: pick by content, so that both devices choose the same copy. (When each
    // kept its own, they uploaded the library to each other without end.)
    let winner: LibraryItem = l.updatedAt === r.updatedAt ? (canonical(l) >= canonical(r) ? l : r) : l.updatedAt > r.updatedAt ? l : r;
    if (winner.kind === 'notebook' && l.kind === 'notebook' && r.kind === 'notebook') {
      const loser = winner === l ? r : l;
      // Pages added on either device are kept; pages deleted on either device stay deleted.
      const deletedPageIds = [...new Set([...l.deletedPageIds, ...r.deletedPageIds])].sort();
      const removed = new Set(deletedPageIds);
      const pageIds = [...new Set([...winner.pageIds, ...loser.pageIds])].filter((id) => !removed.has(id));
      // lastOpenedAt is a local convenience; keep this device's value.
      winner = { ...winner, pageIds, deletedPageIds, lastOpenedAt: l.lastOpenedAt };
      if (l.trashedPages || r.trashedPages) winner = { ...winner, trashedPages: mergeTrashedPages(l.trashedPages ?? [], r.trashedPages ?? []) };
      // Bookmarks made on either device are kept (newer title wins); removed ones stay removed.
      if (l.bookmarks || r.bookmarks || l.deletedBookmarkIds || r.deletedBookmarkIds) {
        const removedMarks = new Set([...(l.deletedBookmarkIds ?? []), ...(r.deletedBookmarkIds ?? [])]);
        const marks = new Map<string, NonNullable<typeof l.bookmarks>[number]>();
        for (const b of [...(loser.bookmarks ?? []), ...(winner.bookmarks ?? [])]) if (!removedMarks.has(b.id)) marks.set(b.id, b);
        winner = {
          ...winner,
          bookmarks: [...marks.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
          deletedBookmarkIds: [...removedMarks].sort(),
        };
      }
      // Recordings made on either device are kept (newer name wins); deleted ones stay deleted.
      if (l.recordings || r.recordings || l.deletedRecordingIds || r.deletedRecordingIds) {
        const gone = new Set([...(l.deletedRecordingIds ?? []), ...(r.deletedRecordingIds ?? [])]);
        const byId = new Map<string, NonNullable<typeof l.recordings>[number]>();
        for (const rec of [...(loser.recordings ?? []), ...(winner.recordings ?? [])]) if (!gone.has(rec.id)) byId.set(rec.id, rec);
        winner = {
          ...winner,
          recordings: [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
          deletedRecordingIds: [...gone].sort(),
        };
      }
    }
    // The place in "My order" has its own time.
    const placed = [l.order, r.order].filter((o) => !!o).sort((a, b) => b.at - a.at || b.n - a.n)[0];
    if (placed) winner = { ...winner, order: placed };
    // Hidden notes leave a nameless marker: it always wins, so their name does not come back.
    const hidden = [l, r].find((i) => i.deleted && i.name === '');
    if (hidden) winner = { ...hidden, updatedAt: Math.max(l.updatedAt, r.updatedAt) };
    else if ((l.deleted || r.deleted) && !winner.deleted) {
      winner = { ...winner, deleted: true, updatedAt: Math.max(l.updatedAt, r.updatedAt) };
    }
    if (!sameItem(winner, l)) localChanged = true;
    if (!sameItem(winner, r)) remoteChanged = true;
    merged.push(winner);
  }
  return { merged, localChanged, remoteChanged };
}

/** Every deleted page of either device; put back or deleted for good on one device counts for both. */
function mergeTrashedPages(a: TrashedPage[], b: TrashedPage[]): TrashedPage[] {
  const byId = new Map<string, TrashedPage>();
  for (const t of [...a, ...b]) {
    const other = byId.get(t.id);
    if (!other) byId.set(t.id, t);
    else {
      const latest = other.at > t.at || (other.at === t.at && other.index >= t.index) ? other : t;
      byId.set(t.id, { id: t.id, at: latest.at, index: latest.index, ...(other.gone || t.gone ? { gone: true as const } : {}) });
    }
  }
  return [...byId.values()].sort((x, y) => x.at - y.at || x.id.localeCompare(y.id));
}

function sameItem(a: LibraryItem, b: LibraryItem): boolean {
  return canonical(a) === canonical(b);
}

/** The item as text, whatever order its fields were written in; without what is kept per device. */
function canonical(item: LibraryItem): string {
  return JSON.stringify(item.kind === 'notebook' ? { ...item, lastOpenedAt: null } : item, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}
