import { useSyncExternalStore } from 'react';
import { registerSW } from 'virtual:pwa-register';

/**
 * A new version is downloaded in the background and waits. The version in use, with every file it
 * may still have to load, stays until the user taps "Update", or until Noteboard is closed.
 */
const CHECK_MS = 60 * 60_000;
let ready = false;
let later = false;
let apply: (() => Promise<void>) | null = null;
let registration: ServiceWorkerRegistration | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** `atOnce`: for the shared page, where nothing can be lost by loading it again. */
export function watchForUpdates(atOnce = false): void {
  apply = registerSW({
    immediate: true,
    onNeedRefresh() {
      if (atOnce) return void applyUpdate();
      ready = true;
      later = false;
      changed();
    },
    onRegisteredSW(_url, found) {
      registration = found;
    },
  });
  let last = Date.now();
  const look = () => {
    if (document.visibilityState !== 'visible' || !navigator.onLine || Date.now() - last < CHECK_MS) return;
    last = Date.now();
    void registration?.update().catch(() => undefined);
  };
  setInterval(look, CHECK_MS / 4);
  document.addEventListener('visibilitychange', look);
}

export async function applyUpdate(): Promise<void> {
  await apply?.();
  // The new version loads the page again when it has taken over; if it does not, do it here.
  setTimeout(() => location.reload(), 3_000);
}

/** Looks now. "current": there is nothing newer. */
export async function checkForUpdate(): Promise<'ready' | 'current' | 'unknown'> {
  if (ready) return 'ready';
  if (!registration || !navigator.onLine) return 'unknown';
  try {
    const found = registration;
    await found.update();
    if (found.waiting) return 'ready';
    const coming = found.installing;
    if (!coming) return 'current';
    await new Promise<void>((done) => {
      coming.addEventListener('statechange', () => coming.state !== 'installing' && done());
      setTimeout(done, 60_000);
    });
    return ready || found.waiting ? 'ready' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const updateLater = () => {
  later = true;
  changed();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** A new version waits, and the user has not put it off. */
export const useUpdateReady = (): boolean => useSyncExternalStore(subscribe, () => ready && !later);
