import { GOOGLE_CLIENT_ID } from '../config';

/**
 * Google sign-in with a full-page redirect (rather than a popup), which works reliably inside an
 * installed iPad home-screen app. Two ways, chosen when the site is built:
 * - With the access server (Vercel, api/[action].ts): only approved people get in, and the
 *   server renews the one-hour Drive token from an encrypted cookie, without leaving the app.
 * - Without it (GitHub Pages, development): OAuth 2.0 token flow, straight from the browser.
 *
 * Scope `drive.file` only lets Noteboard see files it created itself — never the rest of
 * the user's Drive.
 */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_KEY = 'noteboard.google.token';
const STATE_KEY = 'noteboard.google.state';
const CONNECTED_KEY = 'noteboard.google.connected';
/** '1' while the access server holds a sign-in for this device. */
const SESSION_KEY = 'noteboard.google.session';
const ADMIN_KEY = 'noteboard.accessRequests';
const ACCOUNT_KEY = 'noteboard.account';

export const ACCESS_SERVER = import.meta.env.VITE_ACCESS_SERVER === '1';

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

function redirectUri(): string {
  return `${location.origin}${import.meta.env.BASE_URL}`;
}

export function isConfigured(): boolean {
  return ACCESS_SERVER || GOOGLE_CLIENT_ID.length > 0;
}

/** The user connected Google Drive on this device at some point (and hasn't disconnected). */
export function wasConnected(): boolean {
  return localStorage.getItem(CONNECTED_KEY) === '1';
}

export function getToken(): string | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const token = JSON.parse(raw) as StoredToken;
    // Treat tokens as expired a minute early so uploads never start with a dying token.
    return token.expiresAt - 60_000 > Date.now() ? token.accessToken : null;
  } catch {
    return null;
  }
}

/** The access server can renew the token without the user (see ensureToken). */
export function hasSession(): boolean {
  return ACCESS_SERVER && localStorage.getItem(SESSION_KEY) === '1';
}

/** How many people wait for access; null unless the owner is signed in. */
export function accessRequests(): number | null {
  const value = ACCESS_SERVER ? localStorage.getItem(ADMIN_KEY) : null;
  return value === null ? null : Number(value);
}

/**
 * Whether this person may use Noteboard: `at` = when the access server last said yes, `removed`
 * = it said no. Looked after by access.ts. Signing in again starts afresh.
 */
export const ACCESS_KEY = 'noteboard.access';
export const ACCESS_EVENT = 'noteboard-access';

export function noteAccess(approved: boolean): void {
  localStorage.setItem(ACCESS_KEY, JSON.stringify({ at: Date.now(), removed: !approved }));
  if (!approved) for (const key of [SESSION_KEY, TOKEN_KEY, ADMIN_KEY]) localStorage.removeItem(key);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACCESS_EVENT));
}

/** Reads a refusal of the access server. */
export async function refused(res: Response): Promise<void> {
  const { error } = (await res.json().catch(() => ({}))) as { error?: string };
  if (error === 'not-approved') noteAccess(false);
  // Signed out. The notes on this device stay usable for a while (access.ts).
  else if (error === 'signed-out') for (const key of [SESSION_KEY, TOKEN_KEY, ADMIN_KEY]) localStorage.removeItem(key);
}

/** Renewed this long before it runs out, so a long sync does not lose its token halfway. */
const RENEW_BEFORE_MS = 10 * 60_000;
let renewing: Promise<string | null> | null = null;

/**
 * The Drive token, renewed through the access server when needed. null = the user has to sign in.
 * Throws when the server cannot be reached (try again later).
 */
async function renew(): Promise<string | null> {
  const res = await fetch('/api/token', { method: 'POST', signal: AbortSignal.timeout(20_000) });
  if (res.status === 401 || res.status === 403) {
    await refused(res);
    return null;
  }
  if (!res.ok) throw new Error('The sign-in service did not answer. Noteboard will try again.');
  const body = (await res.json()) as { accessToken: string; expiresIn: number; waiting?: number };
  // Signed out meanwhile.
  if (!hasSession()) return null;
  noteAccess(true);
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ accessToken: body.accessToken, expiresAt: Date.now() + body.expiresIn * 1000 } satisfies StoredToken));
  if (body.waiting === undefined) localStorage.removeItem(ADMIN_KEY);
  else localStorage.setItem(ADMIN_KEY, String(body.waiting));
  return body.accessToken;
}

export async function ensureToken(): Promise<string | null> {
  const current = getToken();
  if (!hasSession() || !navigator.onLine) return current;
  if (current) {
    const { expiresAt } = JSON.parse(localStorage.getItem(TOKEN_KEY)!) as StoredToken;
    if (expiresAt - RENEW_BEFORE_MS > Date.now()) return current;
  }
  renewing ??= renew().finally(() => (renewing = null));
  // A token that still works is good enough when the server cannot be reached.
  return renewing.catch((error: unknown) => {
    if (current) return current;
    throw error;
  });
}

/**
 * Sends the browser to Google. `silent` skips the consent screen when the user already
 * agreed before (Google still shows the account picker if it can't tell who is signed in).
 */
export function signIn(silent = false): void {
  if (ACCESS_SERVER) {
    location.assign('/api/login');
    return;
  }
  // Inside the Noteboard Shell app, Google runs in the system sign-in sheet; the "shell." prefix
  // tells the page that opens there to hand the result back to the app (bounceToShellApp).
  const state = (window.noteboardShell ? SHELL_STATE_PREFIX : '') + crypto.randomUUID();
  sessionStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  if (silent) params.set('prompt', 'none');
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

const SHELL_STATE_PREFIX = 'shell.';
const SHELL_CALLBACK = 'noteboardshell://auth';

/**
 * Runs in the system sign-in sheet opened by the Noteboard Shell app: Google redirected here,
 * but the token belongs to the app, so pass it on through the shell's callback URL.
 * Returns true when it bounced (the page should render nothing).
 */
export function bounceToShellApp(): boolean {
  if (window.noteboardShell || !location.hash) return false;
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.get('state')?.startsWith(SHELL_STATE_PREFIX)) return false;
  location.replace(`${SHELL_CALLBACK}?${location.hash.slice(1)}`);
  return true;
}

export function signOut(): void {
  const token = getToken();
  for (const key of [TOKEN_KEY, CONNECTED_KEY, SESSION_KEY, ADMIN_KEY, ACCOUNT_KEY]) localStorage.removeItem(key);
  if (ACCESS_SERVER) {
    localStorage.removeItem('noteboard.email'); // filled in on the home page
    // The shortcut's key was made on this device: it ends with this sign-in (the cookie is still needed for that).
    const shareKey = localStorage.getItem('noteboard.shareKey');
    localStorage.removeItem('noteboard.shareKey');
    const ended = shareKey ? fetch('/api/sharekey', { method: 'POST', keepalive: true, body: JSON.stringify({ action: 'remove' }) }).catch(() => undefined) : Promise.resolve();
    // Only this device: cancelling the sign-in at Google would sign out the other devices too.
    void ended.then(() => fetch('/api/logout', { method: 'POST', keepalive: true })).catch(() => undefined);
  } else if (token) {
    void fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(
      () => undefined,
    );
  }
}

export function forgetToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export type RedirectResult = 'none' | 'signed-in' | 'needs-interaction' | 'error';

/** Call once at startup: picks up the token Google appended to the URL after sign-in. */
export function handleRedirect(): RedirectResult {
  if (ACCESS_SERVER && location.hash === '#signed-in') {
    history.replaceState(null, '', location.pathname + location.search);
    for (const key of [TOKEN_KEY, ADMIN_KEY, ACCOUNT_KEY]) localStorage.removeItem(key);
    noteAccess(true);
    localStorage.setItem(SESSION_KEY, '1');
    localStorage.setItem(CONNECTED_KEY, '1');
    return 'signed-in';
  }
  if (!location.hash.includes('access_token') && !location.hash.includes('error=')) return 'none';
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);

  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  if (!expected || params.get('state') !== expected) return 'error';

  const error = params.get('error');
  if (error) {
    return error === 'interaction_required' || error === 'login_required' || error === 'consent_required'
      ? 'needs-interaction'
      : 'error';
  }
  const accessToken = params.get('access_token');
  const expiresIn = Number(params.get('expires_in') ?? '3600');
  if (!accessToken) return 'error';
  const token: StoredToken = { accessToken, expiresAt: Date.now() + expiresIn * 1000 };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  localStorage.setItem(CONNECTED_KEY, '1');
  return 'signed-in';
}
