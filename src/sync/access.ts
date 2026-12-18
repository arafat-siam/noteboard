import { ACCESS_EVENT, ACCESS_KEY, ACCESS_SERVER, hasSession, noteAccess, refused } from './auth';

/**
 * Is this person still approved? Asked when Noteboard is opened or returned to (at most every
 * 5 minutes) and every 15 minutes in use. One small request to the access server, none to Google.
 * Only a clear "no" closes the app at once. Without an answer (offline, server down, signed out)
 * it goes on for OFFLINE_DAYS. The notes are never deleted, and can always be saved.
 */
export const OFFLINE_DAYS = 7;
const ON_RETURN_MS = 5 * 60_000;
const IN_USE_MS = 15 * 60_000;

/** 'removed': no longer approved. 'unconfirmed': no answer for too long. */
export type Access = 'ok' | 'removed' | 'unconfirmed';

function read(): { at: number; removed?: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(ACCESS_KEY) ?? 'null') as { at: number; removed?: boolean } | null;
    if (saved?.at) return saved;
  } catch {
    /* unreadable: start afresh */
  }
  // First start with this check: the days count from now, but ask soon.
  const fresh = { at: Date.now() };
  try {
    localStorage.setItem(ACCESS_KEY, JSON.stringify(fresh));
  } catch {
    /* private mode */
  }
  return fresh;
}

export function accessNow(): Access {
  if (!ACCESS_SERVER) return 'ok';
  const { at, removed } = read();
  if (removed) return 'removed';
  return Date.now() - at > OFFLINE_DAYS * 24 * 3600_000 ? 'unconfirmed' : 'ok';
}

let lastTry = 0;

export async function askAccess(): Promise<void> {
  if (!hasSession() || !navigator.onLine) return;
  lastTry = Date.now();
  try {
    const res = await fetch('/api/access', { method: 'POST', signal: AbortSignal.timeout(20_000) });
    if (res.ok) noteAccess(true);
    else if (res.status === 401 || res.status === 403) await refused(res);
  } catch {
    /* no answer: try again later */
  }
}

/** Keeps asking while Noteboard is open; `onChange` whenever the answer may have changed. */
export function watchAccess(onChange: () => void): () => void {
  if (!ACCESS_SERVER) return () => undefined;
  const ask = (every: number) => {
    onChange();
    if (document.visibilityState === 'visible' && Date.now() - Math.max(lastTry, read().at) >= every) void askAccess();
  };
  const onReturn = () => ask(ON_RETURN_MS);
  const interval = setInterval(() => ask(IN_USE_MS), 60_000);
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener(ACCESS_EVENT, onChange);
  onReturn();
  return () => {
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener(ACCESS_EVENT, onChange);
  };
}
