/**
 * Noteboard's access server (Vercel Functions, one file). It does three things:
 * - Decides who may sign in: people ask on the home page, the owner approves them on /admin/.
 *   An e-mail address is checked before Google is involved (`check`), and again afterwards, as
 *   only Google can say who somebody is.
 * - Signs approved people in with Google and renews their one-hour Drive token.
 *
 * - Lets the "Add to Noteboard" shortcut on an iPad put a PDF into the person's Drive.
 *
 * It never sees notes: those go directly between the device and Google Drive, also the PDFs of
 * the shortcut. A person's long-lived Google key is kept only in an encrypted cookie on their own
 * device. Only for people who turn the shortcut on, a copy is in the database, locked with a
 * personal key that the server does not keep. The database (Upstash Redis) also holds the list of
 * people: name, e-mail, reason, approved or waiting.
 *
 * Settings (Vercel > Environment Variables): VITE_GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
 * ADMIN_EMAIL, and the ones the Upstash database adds by itself. See docs/HOSTING.md.
 */
declare const process: { env: Record<string, string | undefined> };

interface Person {
  email: string;
  name: string;
  reason: string;
  status: 'waiting' | 'approved';
  at: number;
}

interface Session {
  email: string;
  refreshToken: string;
}

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const PEOPLE = 'noteboard:people';
const SESSION_COOKIE = 'nb_session';
const STATE_COOKIE = 'nb_state';
/** The address somebody was let through with: filled in at Google, and used to sign in again. */
const EMAIL_COOKIE = 'nb_email';
const YEAR = 365 * 24 * 3600;
const MAX_WAITING = 500;
const REQUESTS_PER_HOUR = 5;
const CHECKS_PER_HOUR = 30;
const SHARES_PER_HOUR = 120;
/** Personal keys of the "Add to Noteboard" shortcut: key id -> ShareRow, and person -> key id. */
const SHARE_KEYS = 'noteboard:sharekeys';
const SHARE_KEY_OF = 'noteboard:sharekeyof';

const env = (name: string) => process.env[name]?.trim() ?? '';

class NotSetUp extends Error {}
const required = (...names: string[]): string => {
  for (const name of names) if (env(name)) return env(name);
  throw new NotSetUp(`${names[0]} is missing`);
};

// ---- Answers ----

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

function redirect(to: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

// ---- Cookies ----

const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return null;
}

/** Cookies are encrypted with a key made from the Google client secret, so there is no second secret to keep. */
async function cookieKey(): Promise<CryptoKey> {
  const bytes = new TextEncoder().encode(`noteboard-session:${required('GOOGLE_CLIENT_SECRET')}`);
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', bytes), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const toText = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const toBytes = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function encrypt(key: CryptoKey, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
  return toText(new Uint8Array([...iv, ...new Uint8Array(data)]));
}

/** null when it was made with another key, or changed. */
async function decrypt(key: CryptoKey, sealed: string): Promise<string | null> {
  try {
    const bytes = toBytes(sealed);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
  } catch {
    return null;
  }
}

const seal = async (session: Session) => encrypt(await cookieKey(), JSON.stringify(session));

async function readSession(request: Request): Promise<Session | null> {
  const value = readCookie(request, SESSION_COOKIE);
  if (!value) return null;
  const text = await decrypt(await cookieKey(), value);
  return text ? (JSON.parse(text) as Session) : null;
}

// ---- People ----

async function redis<T>(...command: (string | number)[]): Promise<T> {
  const res = await fetch(required('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${required('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN')}` },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Database error ${res.status}`);
  return ((await res.json()) as { result: T }).result;
}

/** One person, one key: Gmail ignores dots and anything after "+". */
export function personKey(email: string): string {
  const [name = '', domain = ''] = email.trim().toLowerCase().split('@');
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') return `${name}@${domain}`;
  return `${name.split('+')[0]!.replace(/\./g, '')}@gmail.com`;
}

const isOwner = (email: string) => personKey(email) === personKey(required('ADMIN_EMAIL'));
const validEmail = (email: string) => email.length <= 200 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email);

async function getPerson(email: string): Promise<Person | null> {
  const row = await redis<string | null>('HGET', PEOPLE, personKey(email));
  return row ? (JSON.parse(row) as Person) : null;
}

const putPerson = (person: Person) => redis('HSET', PEOPLE, personKey(person.email), JSON.stringify(person));
const everyone = async () => (await redis<string[]>('HVALS', PEOPLE)).map((row) => JSON.parse(row) as Person);
type Access = 'approved' | 'waiting' | 'unknown';
const accessOf = async (email: string): Promise<Access> => (isOwner(email) ? 'approved' : ((await getPerson(email))?.status ?? 'unknown'));
const isApproved = async (email: string) => (await accessOf(email)) === 'approved';

/** Counts what one internet address does in an hour. */
async function within(request: Request, what: string, limit: number): Promise<boolean> {
  const ip = (request.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0]!.trim();
  const key = `noteboard:${what}:${ip}`;
  const count = await redis<number>('INCR', key);
  if (count === 1) await redis('EXPIRE', key, 3600);
  return count <= limit;
}

// ---- Google ----

const googleToken = (params: Record<string, string>) =>
  fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: required('VITE_GOOGLE_CLIENT_ID'), client_secret: required('GOOGLE_CLIENT_SECRET'), ...params }),
    signal: AbortSignal.timeout(10_000),
  });

const revoke = (token: string) =>
  fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);

/** The address people see: behind Vercel's proxy, request.url may name an inner one. */
function siteOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? url.host;
  return `${/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https'}://${host}`;
}

const callbackUrl = (request: Request) => `${siteOrigin(request)}/api/callback`;

// ---- Actions ----

/** The first step of signing in: may this address come in? Nobody goes to Google for nothing. */
async function check(request: Request): Promise<Response> {
  const { email } = await readBody(request);
  if (typeof email !== 'string' || !validEmail(email.trim())) return json({ error: 'invalid' }, 400);
  // This tells whether an address is approved, so one visitor can ask only so often.
  if (!(await within(request, 'checks', CHECKS_PER_HOUR))) return json({ error: 'too-many' }, 429);
  const access = await accessOf(email);
  return json({ access }, 200, access === 'approved' ? { 'Set-Cookie': cookie(EMAIL_COOKIE, encodeURIComponent(email.trim().toLowerCase()), YEAR) } : {});
}

/** Where to go after signing in is kept next to the state: "<state>.admin" = the owner's page. */
async function login(request: Request): Promise<Response> {
  required('GOOGLE_CLIENT_SECRET');
  const admin = new URL(request.url).searchParams.get('to') === 'admin';
  const email = decodeURIComponent(readCookie(request, EMAIL_COOKIE) ?? '');
  if (!admin) {
    if (!email) return redirect('/?signin');
    const access = await accessOf(email);
    if (access !== 'approved') return redirect(`/?status=${access}`, [cookie(EMAIL_COOKIE, '', 0)]);
  }
  const state = `${crypto.randomUUID()}${admin ? '.admin' : ''}`;
  const params = new URLSearchParams({
    client_id: required('VITE_GOOGLE_CLIENT_ID'),
    redirect_uri: callbackUrl(request),
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    // "consent" makes Google hand out a long-lived key each time.
    prompt: email ? 'consent' : 'select_account consent',
    ...(email ? { login_hint: email } : {}),
    state,
  });
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`, [cookie(STATE_COOKIE, state, 600)]);
}

async function callback(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const state = readCookie(request, STATE_COOKIE);
  const clear = cookie(STATE_COOKIE, '', 0);
  const code = query.get('code');
  // "Cancel" on Google's page.
  if (query.get('error') === 'access_denied') return redirect('/?status=cancelled', [clear]);
  if (!code || !state || state !== query.get('state')) return redirect('/?status=failed', [clear]);

  const res = await googleToken({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl(request) });
  if (!res.ok) return redirect('/?status=failed', [clear]);
  const tokens = (await res.json()) as { access_token: string; refresh_token?: string; scope?: string };
  // The tick box for Google Drive was left empty: nothing would work.
  if (!tokens.refresh_token || !tokens.scope?.split(' ').includes(SCOPE)) return redirect('/?status=drive', [clear]);

  const about = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    signal: AbortSignal.timeout(10_000),
  });
  const email = about.ok ? ((await about.json()) as { user?: { emailAddress?: string } }).user?.emailAddress : undefined;
  if (!email) return redirect('/?status=failed', [clear]);

  // Somebody may have typed one address and signed in with another.
  const access = await accessOf(email);
  if (access !== 'approved') {
    await revoke(tokens.refresh_token);
    return redirect(`/?status=${access}`, [clear, cookie(SESSION_COOKIE, '', 0), cookie(EMAIL_COOKIE, '', 0)]);
  }
  const session = await seal({ email, refreshToken: tokens.refresh_token });
  return redirect(state.endsWith('.admin') ? '/admin/#signed-in' : '/app/#signed-in', [
    clear,
    cookie(SESSION_COOKIE, session, YEAR),
    cookie(EMAIL_COOKIE, encodeURIComponent(email), YEAR),
  ]);
}

/** A fresh one-hour Drive token for the app. */
const signedOut = { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) };

/** The sign-in of somebody who is still approved, or the answer to give instead. */
async function approvedSession(request: Request): Promise<Session | Response> {
  const session = await readSession(request);
  if (!session) return json({ error: 'signed-out' }, 401);
  if (await isApproved(session.email)) return session;
  // Removed from the list: this also ends the Drive token the app still holds.
  await revoke(session.refreshToken);
  return json({ error: 'not-approved' }, 403, signedOut);
}

/** "Am I still approved?": asked by the app every 15 minutes in use. One look in the database. */
async function access(request: Request): Promise<Response> {
  const session = await approvedSession(request);
  return session instanceof Response ? session : json({ ok: true });
}

async function token(request: Request): Promise<Response> {
  const session = await approvedSession(request);
  if (session instanceof Response) return session;
  const res = await googleToken({ grant_type: 'refresh_token', refresh_token: session.refreshToken });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    // Access was removed in the Google account, or ran out.
    if (error === 'invalid_grant') return json({ error: 'signed-out' }, 401, signedOut);
    return json({ error: 'google' }, 502);
  }
  const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
  const waiting = isOwner(session.email) ? (await everyone()).filter((p) => p.status === 'waiting').length : undefined;
  return json({ accessToken: access_token, expiresIn: expires_in, waiting });
}

/** "Request access" on the home page. */
async function requestAccess(request: Request): Promise<Response> {
  const body = await readBody(request);
  const text = (key: string, max: number) => (typeof body[key] === 'string' ? (body[key] as string).trim().slice(0, max) : '');
  // A field people cannot see; only programs that fill in forms put something there.
  if (text('website', 10)) return json({ ok: true });
  const [email, name, reason] = [text('email', 201), text('name', 80), text('reason', 500)];
  if (!name || !validEmail(email)) return json({ error: 'invalid' }, 400);

  if (!(await within(request, 'requests', REQUESTS_PER_HOUR))) return json({ error: 'too-many' }, 429);

  if (!isOwner(email) && !(await getPerson(email))) {
    // Approved people do not take up places in the queue.
    if ((await everyone()).filter((p) => p.status === 'waiting').length >= MAX_WAITING) return json({ error: 'full' }, 503);
    await putPerson({ email: email.toLowerCase(), name, reason, status: 'waiting', at: Date.now() });
  }
  return json({ ok: true });
}

/** The list of people, for the owner only. */
async function admin(request: Request): Promise<Response> {
  const session = await readSession(request);
  if (!session) return json({ error: 'signed-out' }, 401);
  if (!isOwner(session.email)) return json({ error: 'not-owner' }, 403);

  if (request.method === 'POST') {
    const { action, email } = await readBody(request);
    if (typeof email !== 'string' || !validEmail(email)) return json({ error: 'invalid' }, 400);
    if (action === 'approve') {
      const known = await getPerson(email);
      await putPerson({ ...(known ?? { email: email.toLowerCase(), name: '', reason: '', at: Date.now() }), status: 'approved' });
    } else if (action === 'remove') {
      await redis('HDEL', PEOPLE, personKey(email));
      await removeShareKey(email);
    }
    else return json({ error: 'invalid' }, 400);
  }
  return json({ owner: session.email, people: (await everyone()).sort((a, b) => b.at - a.at) });
}

// ---- "Add to Noteboard" in the share menu of an iPad (a shortcut of Apple's Shortcuts app) ----

interface ShareRow {
  email: string;
  /** The Google key, locked with the secret half of the personal key. */
  sealed: string;
  at: number;
  /** How the last use went, shown in Noteboard. */
  last?: { at: number; problem?: string };
}

/** A personal key is "nb_<id>_<secret>". The secret is only in the shortcut and on the device that made it. */
const parseShareKey = (key: unknown) => /^nb_([0-9a-f]{16})_([0-9a-f]{64})$/.exec(typeof key === 'string' ? key.trim() : '');
const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function shareLock(secret: string): Promise<CryptoKey> {
  const bytes = new TextEncoder().encode(`noteboard-share:${required('GOOGLE_CLIENT_SECRET')}:${secret}`);
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', bytes), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function getShareRow(id: string): Promise<ShareRow | null> {
  const row = await redis<string | null>('HGET', SHARE_KEYS, id);
  return row ? (JSON.parse(row) as ShareRow) : null;
}
const putShareRow = (id: string, row: ShareRow) => redis('HSET', SHARE_KEYS, id, JSON.stringify(row));

async function removeShareKey(email: string): Promise<void> {
  const id = await redis<string | null>('HGET', SHARE_KEY_OF, personKey(email));
  if (!id) return;
  await redis('HDEL', SHARE_KEYS, id);
  await redis('HDEL', SHARE_KEY_OF, personKey(email));
}

/** Making, looking up, renewing (after signing in again) and turning off the personal key. */
async function shareKey(request: Request): Promise<Response> {
  const session = await approvedSession(request);
  if (session instanceof Response) return session;
  const { action, key } = await readBody(request);
  const mine = await redis<string | null>('HGET', SHARE_KEY_OF, personKey(session.email));
  if (action === 'create') {
    await removeShareKey(session.email); // one key per person: the old one stops working
    const [id, secret] = [randomHex(8), randomHex(32)];
    await putShareRow(id, { email: session.email, sealed: await encrypt(await shareLock(secret), session.refreshToken), at: Date.now() });
    await redis('HSET', SHARE_KEY_OF, personKey(session.email), id);
    return json({ on: true, id, key: `nb_${id}_${secret}` });
  }
  if (action === 'remove') {
    await removeShareKey(session.email);
    return json({ on: false });
  }
  const row = mine ? await getShareRow(mine) : null;
  if (!mine || !row) return json({ on: false });
  if (action === 'renew') {
    const [, id, secret] = parseShareKey(key) ?? [];
    if (id !== mine || (await decrypt(await shareLock(secret!), row.sealed)) === null) return json({ error: 'other-key' }, 409);
    await putShareRow(mine, { ...row, sealed: await encrypt(await shareLock(secret!), session.refreshToken), last: undefined });
  } else if (action !== 'status') return json({ error: 'invalid' }, 400);
  return json({ on: true, id: mine, at: row.at, last: action === 'renew' ? undefined : row.last });
}

/** The visible "Noteboard" folder, made when it is not there yet (as DriveClient.ensureRootFolder). */
async function driveFolder(headers: Record<string, string>): Promise<string> {
  const signal = AbortSignal.timeout(10_000);
  const q = "mimeType='application/vnd.google-apps.folder' and appProperties has { key='noteboardRoot' and value='1' } and trashed=false";
  const found = await fetch(`https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q, fields: 'files(id)', spaces: 'drive' })}`, { headers, signal });
  if (!found.ok) throw new Error(`Drive error ${found.status}`);
  const first = ((await found.json()) as { files: { id: string }[] }).files[0];
  if (first) return first.id;
  const made = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Noteboard', mimeType: 'application/vnd.google-apps.folder', appProperties: { noteboardRoot: '1' } }),
    signal,
  });
  if (!made.ok) throw new Error(`Drive error ${made.status}`);
  return ((await made.json()) as { id: string }).id;
}

/**
 * Asked by the shortcut: gives it a one-time address at Google to send the PDF to. The app takes
 * the PDF in at its next sync (src/sync/inbox.ts).
 */
async function share(request: Request): Promise<Response> {
  const { key, name } = await readBody(request);
  if (!(await within(request, 'shares', SHARES_PER_HOUR))) return json({ message: 'Too many PDFs in a short time. Please try again in an hour.' }, 429);
  const [, id, secret] = parseShareKey(key) ?? [];
  const row = id ? await getShareRow(id) : null;
  const refreshToken = row && (await decrypt(await shareLock(secret!), row.sealed));
  if (!id || !row || !refreshToken) return json({ message: 'This key does not work any more. Create a new one in Noteboard.' }, 401);
  if (!(await isApproved(row.email))) {
    await revoke(refreshToken);
    await removeShareKey(row.email);
    return json({ message: 'Your access to Noteboard has been removed.' }, 403);
  }
  const failed = async (problem: string) => {
    await putShareRow(id, { ...row, last: { at: Date.now(), problem } });
    return json({ message: problem }, 502);
  };
  const res = await googleToken({ grant_type: 'refresh_token', refresh_token: refreshToken });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    return failed(error === 'invalid_grant' ? 'The Google sign-in has ended. Sign in to Noteboard again.' : 'Google did not answer. Please try again.');
  }
  const headers = { Authorization: `Bearer ${((await res.json()) as { access_token: string }).access_token}` };
  // eslint-disable-next-line no-control-regex
  const title = (typeof name === 'string' ? name : '').replace(/[\u0000-\u001f/\\]+/g, ' ').replace(/\.pdf$/i, '').trim().slice(0, 120) || 'Shared PDF';
  try {
    const start = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/pdf' },
      body: JSON.stringify({
        name: `shared_${crypto.randomUUID()}_${title}.pdf`,
        parents: [await driveFolder(headers)],
        mimeType: 'application/pdf',
        appProperties: { kind: 'shared' },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const upload = start.headers.get('location');
    if (!start.ok || !upload) throw new Error(`Drive error ${start.status}`);
    await putShareRow(id, { ...row, last: { at: Date.now() } });
    return json({ upload, message: `Sending “${title}” to Noteboard.` });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return failed('Google Drive did not accept the PDF. Please try again.');
  }
}

/** Forgets the address too, so the next sign-in can use another account. */
async function logout(): Promise<Response> {
  const res = json({ ok: true });
  for (const name of [SESSION_COOKIE, EMAIL_COOKIE]) res.headers.append('Set-Cookie', cookie(name, '', 0));
  return res;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 5_000) return {};
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  'POST check': check,
  'GET login': login,
  'GET callback': callback,
  'POST access': access,
  'POST token': token,
  'POST logout': logout,
  'POST request': requestAccess,
  'GET admin': admin,
  'POST admin': admin,
  'POST sharekey': shareKey,
  'POST share': share,
};

export async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = ROUTES[`${request.method} ${url.pathname.replace(/^\/api\//, '').replace(/\/$/, '')}`];
  if (!route) return json({ error: 'not-found' }, 404);
  // Only Noteboard's own pages may change anything. The shortcut is no page: it has its own key,
  // and `share` never looks at cookies.
  const origin = request.headers.get('origin');
  if (request.method === 'POST' && route !== share && origin !== siteOrigin(request)) return json({ error: 'forbidden' }, 403);
  try {
    return await route(request);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (request.method === 'GET' && url.pathname !== '/api/admin') return redirect('/?status=failed');
    return json({ error: error instanceof NotSetUp ? 'not-set-up' : 'server' }, 503);
  }
}

export const GET = handle;
export const POST = handle;
