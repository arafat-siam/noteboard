import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handle, personKey } from '../../api/[action]';

/** The access server against a stand-in Google and database. */
const SITE = 'https://notes.example';
const OWNER = 'owner@gmail.com';
let people: Map<string, string>;
let hashes: Map<string, Map<string, string>>;
let driveCalls: { path: string; body: string }[];
let counters: Map<string, number>;
let revoked: string[];
let googleUser: string;
let googleFails = false;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input);
  if (url.host === 'db.example') {
    const [command, key, field, value] = JSON.parse(String(init.body)) as string[];
    if (key?.startsWith('noteboard:sharekey')) {
      const hash = hashes.get(key) ?? new Map<string, string>();
      hashes.set(key, hash);
      if (command === 'HGET') return answer({ result: hash.get(field!) ?? null });
      if (command === 'HSET') hash.set(field!, value!);
      if (command === 'HDEL') hash.delete(field!);
      return answer({ result: 1 });
    }
    switch (command) {
      case 'HGET': return answer({ result: people.get(field!) ?? null });
      case 'HSET': people.set(field!, value!); return answer({ result: 1 });
      case 'HDEL': people.delete(field!); return answer({ result: 1 });
      case 'HVALS': return answer({ result: [...people.values()] });
      case 'HLEN': return answer({ result: people.size });
      case 'INCR': counters.set(key!, (counters.get(key!) ?? 0) + 1); return answer({ result: counters.get(key!) });
      case 'EXPIRE': return answer({ result: 1 });
    }
  }
  if (url.pathname === '/token') {
    if (googleFails) return answer({ error: 'invalid_grant' }, 400);
    return answer({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.file' });
  }
  if (url.pathname === '/revoke') {
    revoked.push(String(init.body));
    return answer({});
  }
  if (url.pathname === '/drive/v3/about') return answer({ user: { emailAddress: googleUser } });
  if (url.pathname.includes('/drive/v3/files')) {
    driveCalls.push({ path: url.pathname, body: String(init.body ?? '') });
    if (url.pathname.startsWith('/upload')) return new Response(null, { headers: { location: 'https://google.example/upload-once' } });
    return answer(init.method === 'POST' ? { id: 'root' } : { files: [] });
  }
  throw new Error(`unexpected ${input}`);
}

const call = (method: string, path: string, { cookie = '', body, origin = SITE }: { cookie?: string; body?: unknown; origin?: string | null } = {}) =>
  handle(
    new Request(`${SITE}/api/${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(origin && method === 'POST' ? { origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';

/** The whole way through Google; returns where it ends and the session cookie. */
async function signIn(email: string, as = OWNER, to = '') {
  googleUser = email;
  const checked = await call('POST', 'check', { body: { email: as } });
  const start = await call('GET', `login${to}`, { cookie: cookieOf(checked, 'nb_email') });
  const state = new URL(start.headers.get('location')!).searchParams.get('state');
  const end = await call('GET', `callback?code=c&state=${state}`, { cookie: cookieOf(start, 'nb_state') });
  return { to: end.headers.get('location'), cookie: cookieOf(end, 'nb_session') };
}

beforeEach(() => {
  people = new Map();
  hashes = new Map();
  driveCalls = [];
  counters = new Map();
  revoked = [];
  googleFails = false;
  vi.stubGlobal('fetch', fakeFetch);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const [k, v] of Object.entries({ VITE_GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'test-only', ADMIN_EMAIL: OWNER, KV_REST_API_URL: 'https://db.example', KV_REST_API_TOKEN: 'test-only' })) vi.stubEnv(k, v);
});

describe('access server', () => {
  it('checks the address before Google, and fills it in there', async () => {
    const ask = async (email: string) => call('POST', 'check', { body: { email } });
    const unknown = await ask('ann@x.com');
    expect(await unknown.json()).toEqual({ access: 'unknown' });
    expect(cookieOf(unknown, 'nb_email')).toBe('');
    await call('POST', 'request', { body: { name: 'Ann', email: 'ann@x.com' } });
    expect(await (await ask('ann@x.com')).json()).toEqual({ access: 'waiting' });

    people.set('ann@x.com', JSON.stringify({ email: 'ann@x.com', status: 'approved' }));
    const approved = await ask('Ann@x.com');
    expect(await approved.json()).toEqual({ access: 'approved' });
    const hint = { cookie: cookieOf(approved, 'nb_email') };
    const google = new URL((await call('GET', 'login', hint)).headers.get('location')!);
    expect([google.host, google.searchParams.get('login_hint')]).toEqual(['accounts.google.com', 'ann@x.com']);

    // Without a checked address, or one that was removed since: back to the home page.
    expect((await call('GET', 'login')).headers.get('location')).toBe('/?signin');
    people.clear();
    expect((await call('GET', 'login', hint)).headers.get('location')).toBe('/?status=unknown');
    for (let i = 0; i < 30; i++) await ask('a@x.com');
    expect((await ask('a@x.com')).status).toBe(429);
  });

  it('only waiting people count towards the limit of requests', async () => {
    for (let i = 0; i < 600; i++) people.set(`p${i}`, JSON.stringify({ email: `p${i}@x.com`, name: 'P', reason: '', status: 'approved', at: 1 }));
    const ask = (email: string) => call('POST', 'request', { body: { name: 'Ann', email } });
    expect((await ask('ann@x.com')).status).toBe(200);
    for (let i = 0; i < 499; i++) people.set(`w${i}`, JSON.stringify({ email: `w${i}@x.com`, name: 'W', reason: '', status: 'waiting', at: 1 }));
    expect((await ask('late@x.com')).status).toBe(503);
  });

  it('the owner signing in on the admin page comes back to it', async () => {
    expect((await signIn(OWNER, OWNER, '?to=admin')).to).toBe('/admin/#signed-in');
    expect((await signIn('stranger@x.com', OWNER, '?to=admin')).to).toBe('/?status=unknown');
  });

  it('request, approval, sign-in, renewal, removal', async () => {
    const person = { name: 'Ann', email: 'Ann.Lee@gmail.com', reason: 'Lectures' };
    expect((await signIn('annlee@gmail.com')).to).toBe('/?status=unknown');
    expect((await call('POST', 'request', { body: person })).status).toBe(200);
    expect(await signIn('annlee@gmail.com')).toMatchObject({ to: '/?status=waiting', cookie: 'nb_session=' });
    expect(revoked).toHaveLength(2);

    const owner = await signIn(OWNER);
    expect(owner.to).toBe('/app/#signed-in');
    expect(await (await call('POST', 'token', { cookie: owner.cookie })).json()).toEqual({ accessToken: 'access', expiresIn: 3600, waiting: 1 });
    const list = await (await call('POST', 'admin', { cookie: owner.cookie, body: { action: 'approve', email: person.email } })).json();
    expect(list.people).toMatchObject([{ name: 'Ann', status: 'approved' }]);

    const ann = await signIn('annlee@gmail.com');
    expect(ann.to).toBe('/app/#signed-in');
    expect(await (await call('POST', 'token', { cookie: ann.cookie })).json()).toEqual({ accessToken: 'access', expiresIn: 3600 });
    expect((await call('GET', 'admin', { cookie: ann.cookie })).status).toBe(403);

    await call('POST', 'admin', { cookie: owner.cookie, body: { action: 'remove', email: person.email } });
    for (const path of ['access', 'token']) {
      revoked = [];
      const refused = await call('POST', path, { cookie: ann.cookie });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'not-approved' });
      expect(cookieOf(refused, 'nb_session')).toBe('nb_session=');
      expect(revoked).toHaveLength(1); // the Drive token in the app stops working at once
    }
    expect((await call('POST', 'access', { cookie: owner.cookie })).status).toBe(200);
    expect((await call('POST', 'access')).status).toBe(401);
  });

  describe('the "Add to Noteboard" shortcut', () => {
    const post = async (cookie: string, body: object) => (await call('POST', 'sharekey', { cookie, body })).json();
    const use = (key: unknown, name = 'Lecture 1') => call('POST', 'share', { body: { key, name }, origin: null });

    it('gets an address to send a PDF to, with nothing but the key', async () => {
      const { cookie } = await signIn(OWNER);
      expect(await post(cookie, { action: 'status' })).toEqual({ on: false });
      const { key } = await post(cookie, { action: 'create' });
      const res = await use(` ${key}\n`, 'a/b\n\u0997\u09a3\u09bf\u09a4.pdf');
      expect(await res.json()).toMatchObject({ upload: 'https://google.example/upload-once' });
      const sent = JSON.parse(driveCalls.at(-1)!.body);
      expect(sent.name).toMatch(/^shared_[0-9a-f-]{36}_a b \u0997\u09a3\u09bf\u09a4\.pdf$/);
      expect(sent.parents).toEqual(['root']);
      expect(await post(cookie, { action: 'status' })).toMatchObject({ on: true, last: { at: expect.any(Number) } });
    });

    it('the database holds neither the key nor a readable Google key', async () => {
      const { cookie } = await signIn(OWNER);
      const { key } = await post(cookie, { action: 'create' });
      const stored = JSON.stringify([...hashes.values()].map((h) => [...h]));
      expect(stored).not.toContain('refresh');
      expect(stored).not.toContain(key.split('_')[2]);
    });

    it('refuses wrong, replaced and turned off keys', async () => {
      const { cookie } = await signIn(OWNER);
      const { key } = await post(cookie, { action: 'create' });
      for (const bad of [undefined, 'x', key.slice(0, -1) + (key.endsWith('0') ? '1' : '0')]) expect((await use(bad)).status).toBe(401);
      const second = await post(cookie, { action: 'create' });
      expect((await use(key)).status).toBe(401);
      expect((await use(second.key)).status).toBe(200);
      await post(cookie, { action: 'remove' });
      expect((await use(second.key)).status).toBe(401);
      expect((await call('POST', 'sharekey', { body: { action: 'create' } })).status).toBe(401);
      expect((await call('POST', 'sharekey', { cookie, body: { action: 'create' }, origin: 'https://evil.example' })).status).toBe(403);
    });

    it('stops for somebody who was removed, and says when Google ended the sign-in', async () => {
      const owner = await signIn(OWNER);
      await call('POST', 'admin', { cookie: owner.cookie, body: { action: 'approve', email: 'ann@x.com' } });
      const ann = await signIn('ann@x.com');
      const { key } = await post(ann.cookie, { action: 'create' });
      googleFails = true;
      expect((await use(key)).status).toBe(502);
      expect((await post(ann.cookie, { action: 'status' })).last.problem).toMatch(/Sign in/);
      googleFails = false;
      // Signing in again carries the key over.
      expect(await post(ann.cookie, { action: 'renew', key })).toMatchObject({ on: true });
      expect((await call('POST', 'sharekey', { cookie: ann.cookie, body: { action: 'renew', key: key.slice(0, -4) + '0000' } })).status).toBe(409);
      expect((await use(key)).status).toBe(200);
      await call('POST', 'admin', { cookie: owner.cookie, body: { action: 'remove', email: 'ann@x.com' } });
      expect((await use(key)).status).toBe(401);
      expect(driveCalls.filter((c) => c.path.startsWith('/upload'))).toHaveLength(1);
    });
  });

  it('the Google key in the cookie cannot be read or forged', async () => {
    const { cookie } = await signIn(OWNER);
    expect(cookie).not.toContain('refresh');
    expect(atob(cookie.split('=')[1]!.replace(/-/g, '+').replace(/_/g, '/'))).not.toContain('refresh');
    const forged = cookie.slice(0, -3) + (cookie.endsWith('AAA') ? 'BBB' : 'AAA');
    expect((await call('GET', 'admin', { cookie: forged })).status).toBe(401);
    expect((await call('GET', 'admin')).status).toBe(401);
  });

  it('refuses a sign-in answer it did not ask for, and other websites', async () => {
    googleUser = OWNER;
    expect((await call('GET', 'callback?code=c&state=x', { cookie: 'nb_state=y' })).headers.get('location')).toBe('/?status=failed');
    expect((await call('GET', 'callback?code=c&state=')).headers.get('location')).toBe('/?status=failed');
    const { cookie } = await signIn(OWNER);
    for (const origin of ['https://evil.example', null]) expect((await call('POST', 'token', { cookie, origin })).status).toBe(403);
  });

  it('signs out when Google no longer accepts the key, but not when the database is down', async () => {
    const { cookie } = await signIn(OWNER);
    googleFails = true;
    expect((await call('POST', 'token', { cookie })).status).toBe(401);
    googleFails = false;
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    const down = await call('POST', 'token', { cookie });
    expect(down.status).toBeGreaterThanOrEqual(500);
    expect(cookieOf(down, 'nb_session')).toBe('');
  });

  it('checks requests and limits how many one address can send', async () => {
    expect((await call('POST', 'request', { body: { name: 'X', email: 'no' } })).status).toBe(400);
    await call('POST', 'request', { body: { name: 'Bot', email: 'bot@x.com', website: 'spam' } });
    expect(people.size).toBe(0);
    for (let i = 0; i < 8; i++) await call('POST', 'request', { body: { name: 'X', email: `p${i}@x.com` } });
    expect(people.size).toBe(5);
    // Asking again does not undo an approval.
    people.set('p0@x.com', JSON.stringify({ email: 'p0@x.com', status: 'approved' }));
    counters.clear();
    await call('POST', 'request', { body: { name: 'X', email: 'p0@x.com' } });
    expect(people.get('p0@x.com')).toContain('approved');
  });

  it('says so when it is not set up yet', async () => {
    vi.stubEnv('KV_REST_API_URL', '');
    expect(await (await call('POST', 'request', { body: { name: 'X', email: 'x@x.com' } })).json()).toEqual({ error: 'not-set-up' });
  });

  it('knows one Gmail address in all its spellings', () => {
    expect(personKey('John.Doe+notes@GoogleMail.com')).toBe('johndoe@gmail.com');
    expect(personKey('john.doe@work.com')).toBe('john.doe@work.com');
  });
});
