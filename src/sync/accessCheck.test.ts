import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setToken } from './auth.testing';

/** The app's side of "is this person still approved?" (the server's side: access.test.ts). */
const DAY = 24 * 3600_000;
let access: typeof import('./access');
let auth: typeof import('./auth');
let answer: () => Promise<Response>;
const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  vi.useRealTimers();
  vi.resetModules();
  vi.stubEnv('VITE_ACCESS_SERVER', '1');
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', () => answer());
  setToken();
  localStorage.setItem('noteboard.google.session', '1');
  auth = await import('./auth');
  access = await import('./access');
});

describe('access check in the app', () => {
  it('removed: closes and stops syncing, until signing in again', async () => {
    expect(access.accessNow()).toBe('ok');
    answer = reply(403, { error: 'not-approved' });
    await access.askAccess();
    expect(access.accessNow()).toBe('removed');
    expect([auth.getToken(), auth.hasSession()]).toEqual([null, false]);
    // Disconnecting does not open it again.
    answer = reply(200, {});
    auth.signOut();
    expect(access.accessNow()).toBe('removed');
    vi.stubGlobal('location', { hash: '#signed-in', pathname: '/app/', search: '' });
    vi.stubGlobal('history', { replaceState: () => undefined });
    expect(auth.handleRedirect()).toBe('signed-in');
    expect(access.accessNow()).toBe('ok');
  });

  it('also closes when the refusal comes while renewing the Drive token', async () => {
    localStorage.removeItem('noteboard.google.token');
    answer = reply(403, { error: 'not-approved' });
    expect(await auth.ensureToken()).toBeNull();
    expect(access.accessNow()).toBe('removed');
  });

  it('no answer, a server error or being signed out is not a refusal; after 7 days it must be confirmed', async () => {
    expect(access.accessNow()).toBe('ok');
    const start = Date.now();
    vi.useFakeTimers({ now: start + 6 * DAY, toFake: ['Date'] });
    for (const a of [async () => Promise.reject(new TypeError('offline')), reply(503, { error: 'server' }), reply(403, { error: 'forbidden' }), reply(401, { error: 'signed-out' })]) {
      answer = a;
      await access.askAccess();
      expect(access.accessNow()).toBe('ok');
    }
    vi.setSystemTime(start + 8 * DAY);
    expect(access.accessNow()).toBe('unconfirmed');
    localStorage.setItem('noteboard.google.session', '1');
    answer = reply(200, { ok: true });
    await access.askAccess();
    expect(access.accessNow()).toBe('ok');
  });
});
