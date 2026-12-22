import { tell } from '../ui/ask';
import { useSyncExternalStore } from 'react';
import { mainDb, showDatabase } from '../db/db';
import { clearClip } from '../ink/clipboard';
import type { ID } from '../model/types';
import { lockoutMs } from '../security/pin';
import { sync } from '../sync/instance';
import { HiddenSession } from './session';
import { isWithin } from '../db/library';
import { announceHidden } from './sync';
import { checkHide, hideInto, unhideInto } from './transfer';
import { createSpace, hasHiddenSpace, rewrapKeys, unlockKeys, WrongHiddenPasscode, type OpenKeys } from './vault';

/**
 * Hidden notes, as the rest of the app sees them. While they are open the whole app shows the
 * hidden library (`db` points at it); leaving Noteboard closes them again.
 */
export const HIDDEN_PASSCODE_MIN = 6;

export { WrongHiddenPasscode };
export const hiddenSpaceExists = () => hasHiddenSpace(mainDb);

/** 'closing': no longer on screen, the last changes are being encrypted. */
type State = 'closed' | 'open' | 'closing';
let state: State = 'closed';
let session: HiddenSession | null = null;
const listeners = new Set<() => void>();

function setState(next: State): void {
  state = next;
  for (const l of listeners) l();
}

export function useHiddenState(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
  );
}

export const hiddenIsOpen = () => state !== 'closed';

// ---- Passcode, with growing waits after wrong attempts ----
const ATTEMPTS_KEY = 'noteboard.data.attempts';

function attempts(): { failures: number; until: number } {
  try {
    return { failures: 0, until: 0, ...JSON.parse(localStorage.getItem(ATTEMPTS_KEY) ?? '{}') };
  } catch {
    return { failures: 0, until: 0 };
  }
}

async function unlock(passcode: string): Promise<OpenKeys> {
  const { failures, until } = attempts();
  const wait = until - Date.now();
  if (wait > 0) throw new WrongHiddenPasscode(`Too many attempts. Try again in ${Math.ceil(wait / 1000)} s.`);
  try {
    const open = await unlockKeys(mainDb, passcode);
    localStorage.removeItem(ATTEMPTS_KEY);
    return open;
  } catch (error) {
    if (error instanceof WrongHiddenPasscode) {
      localStorage.setItem(ATTEMPTS_KEY, JSON.stringify({ failures: failures + 1, until: Date.now() + lockoutMs(failures + 1) }));
    }
    throw error;
  }
}

const keysFor = (passcode: string, create: boolean) => (create ? createSpace(mainDb, passcode) : unlock(passcode));

// ---- Opening and closing ----
/** Opens the hidden notes (`create`: sets them up with this passcode first). */
export async function openHidden(passcode: string, create = false): Promise<void> {
  if (state !== 'closed') return;
  const next = await HiddenSession.start(mainDb, await keysFor(passcode, create));
  // Noteboard was left while the passcode was being checked.
  if (document.visibilityState === 'hidden') {
    await next.end();
    return;
  }
  next.onError = (error) => tell(`A change to your hidden notes could not be saved: ${error instanceof Error ? error.message : String(error)}`);
  session = next;
  clearClip();
  showDatabase(next.db);
  setState('open');
}

export async function closeHidden(): Promise<void> {
  if (state !== 'open' || !session) return;
  const current = session;
  // Off the screen at once; then give the editor a moment to hand over its last line.
  setState('closing');
  await new Promise((r) => setTimeout(r, 60));
  try {
    await current.end();
  } catch (error) {
    // Never throw notes away that are not saved: show them again instead.
    setState('open');
    tell(`The hidden notes could not be closed because a change could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  session = null;
  clearClip();
  showDatabase(mainDb);
  setState('closed');
  sync.syncSoon(0);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void closeHidden();
  });
}

// ---- Moving notes ----
/** Items being encrypted now. */
const hiding = new Set<ID>();

/**
 * Is this notebook being encrypted, itself or in a folder? Then it must not be opened: it can
 * leave the library at any moment, and ink written after that would have no page.
 */
export async function isBeingHidden(id: ID): Promise<boolean> {
  if (!hiding.size || hiddenIsOpen()) return false;
  const items = new Map((await mainDb.items.toArray()).map((i) => [i.id, i]));
  return [...hiding].some((root) => isWithin(items, id, root));
}

/**
 * Hides items. Resolves once the passcode is known to be right; the returned `run` does the
 * work, which goes on while Noteboard is used. Until its last step the notes stay as they are.
 */
export async function startHiding(ids: ID[], passcode: string, create = false): Promise<(onProgress: (done: number, total: number) => void, onLast: () => void) => Promise<void>> {
  if (ids.some((id) => hiding.has(id))) throw new Error('This is being encrypted already.');
  const notebooks = await checkHide(mainDb, ids);
  const open = await keysFor(passcode, create);
  for (const id of ids) hiding.add(id);
  // No readable copy goes up any more.
  const release = sync.hold(notebooks.map((n) => n.id));
  return async (onProgress, onLast) => {
    try {
      const records = await hideInto(mainDb, open, ids, {
        onProgress,
        pause: sync.whenQuiet,
        alone: (work) => {
          onLast();
          return sync.afterPull(work);
        },
      });
      // Opened meanwhile: show them there too.
      announceHidden(records);
    } finally {
      release();
      for (const id of ids) hiding.delete(id);
      sync.syncSoon(0);
    }
  };
}

export async function unhideItems(ids: ID[]): Promise<void> {
  const current = session;
  if (!current) return;
  await current.flush();
  await unhideInto(current.db, mainDb, ids);
  await current.flush();
  sync.syncSoon(0);
}

/** Needs the current passcode again, so that someone who finds the notes open cannot change it. */
export async function changeHiddenPasscode(current: string, next: string): Promise<void> {
  await rewrapKeys(mainDb, await unlock(current), next);
  sync.syncSoon(0);
}
