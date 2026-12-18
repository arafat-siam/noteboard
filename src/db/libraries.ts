/**
 * One library (an IndexedDB database of its own) per Google account on this device. There is
 * only "noteboard" until somebody signs in with another account and chooses to keep the notes
 * separate. Notes are never moved between libraries: switching only changes which one is open.
 * Every library also knows its own account (meta `driveAccount`).
 */
const KEY = 'noteboard.libraries';
const FIRST = 'noteboard';

interface Libraries {
  active: string;
  /** Google account (e-mail) → database name. */
  byAccount: Record<string, string>;
}

function read(): Libraries {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Libraries | null;
    if (saved?.active) return { active: saved.active, byAccount: saved.byAccount ?? {} };
  } catch {
    /* nothing saved, or no storage (tests) */
  }
  return { active: FIRST, byAccount: {} };
}

const write = (libraries: Libraries) => localStorage.setItem(KEY, JSON.stringify(libraries));

export const activeLibrary = (): string => read().active;

/** This account's notes are on this device, but not in the library that is open. */
export function hasOwnLibrary(email: string): boolean {
  const { active, byAccount } = read();
  return !!byAccount[email] && byAccount[email] !== active;
}

/** The library of an account (a new name when it has none yet). */
export const libraryFor = (email: string): string => read().byAccount[email] ?? `${FIRST}-${crypto.randomUUID()}`;

/** Makes `name` the library of `email`, opened at the next start; `previous` keeps the one open now. */
export function setActiveLibrary(name: string, email: string, previous: string | null): void {
  const { active, byAccount } = read();
  write({ active: name, byAccount: { ...byAccount, ...(previous ? { [previous]: active } : {}), [email]: name } });
}

/** The open library now belongs to this account (its notes are being added there). */
export function claimLibrary(email: string): void {
  const { active, byAccount } = read();
  const others = Object.fromEntries(Object.entries(byAccount).filter(([, name]) => name !== active));
  write({ active, byAccount: { ...others, [email]: active } });
}

export function allLibraries(): string[] {
  const { active, byAccount } = read();
  return [...new Set([FIRST, active, ...Object.values(byAccount)])];
}
