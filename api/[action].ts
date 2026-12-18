/**
 * Noteboard's access server (Vercel Functions, one file). It does two things:
 * - Decides who may sign in: people ask on the home page, the owner approves them on /admin/.
 *   An e-mail address is checked before Google is involved (`check`), and again afterwards, as
 *   only Google can say who somebody is.
 * - Signs approved people in with Google and renews their one-hour Drive token.
 *
 * It never sees notes: those go directly between the device and Google Drive. A person's
 * long-lived Google key is kept only in an encrypted cookie on their own device. The database
 * (Upstash Redis) holds the list of people: name, e-mail, reason, approved or waiting.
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

async function seal(session: Session): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cookieKey(), new TextEncoder().encode(JSON.stringify(session)));
  return toText(new Uint8Array([...iv, ...new Uint8Array(data)]));
}

async function readSession(request: Request): Promise<Session | null> {
  const value = readCookie(request, SESSION_COOKIE);
  if (!value) return null;
  const key = await cookieKey();
  try {
    const bytes = toBytes(value);
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(data)) as Session;
  } catch {
    return null;
  }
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
    if ((await redis<number>('HLEN', PEOPLE)) >= MAX_WAITING) return json({ error: 'full' }, 503);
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
    } else if (action === 'remove') await redis('HDEL', PEOPLE, personKey(email));
    else return json({ error: 'invalid' }, 400);
  }
  return json({ owner: session.email, people: (await everyone()).sort((a, b) => b.at - a.at) });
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
};

export async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = ROUTES[`${request.method} ${url.pathname.replace(/^\/api\//, '').replace(/\/$/, '')}`];
  if (!route) return json({ error: 'not-found' }, 404);
  // Only Noteboard's own pages may change anything.
  const origin = request.headers.get('origin');
  if (request.method === 'POST' && origin !== siteOrigin(request)) return json({ error: 'forbidden' }, 403);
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
