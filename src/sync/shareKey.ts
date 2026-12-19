import { hasSession } from './auth';

/**
 * The personal key of the "Add to Noteboard" shortcut (iPad share menu). It is made by the access
 * server (api/[action].ts) and kept on the device that made it, so that it can be shown again and
 * renewed after signing in again. It can only add PDFs to the person's Noteboard folder.
 */
const KEY = 'noteboard.shareKey';

export interface ShareKeyStatus {
  on: boolean;
  id?: string;
  last?: { at: number; problem?: string };
}

export function savedShareKey(): string | null {
  return localStorage.getItem(KEY);
}

async function ask(body: Record<string, string>): Promise<Response> {
  return fetch('/api/sharekey', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
}

async function answer(body: Record<string, string>): Promise<ShareKeyStatus & { key?: string }> {
  const res = await ask(body);
  if (!res.ok) throw new Error(res.status === 401 ? 'Please sign in to Google Drive again.' : 'The server did not answer. Check the internet connection and try again.');
  return (await res.json()) as ShareKeyStatus & { key?: string };
}

/** `key` is missing when it was created on another device. */
export async function shareKeyStatus(): Promise<{ status: ShareKeyStatus; key: string | null }> {
  const status = await answer({ action: 'status' });
  const key = savedShareKey();
  if (key && (!status.on || !key.startsWith(`nb_${status.id}_`))) {
    localStorage.removeItem(KEY);
    return { status, key: null };
  }
  return { status, key };
}

export async function createShareKey(): Promise<{ status: ShareKeyStatus; key: string }> {
  const { key, ...status } = await answer({ action: 'create' });
  localStorage.setItem(KEY, key!);
  return { status, key: key! };
}

export async function removeShareKey(): Promise<void> {
  await answer({ action: 'remove' });
  localStorage.removeItem(KEY);
}

/** After signing in again: the shortcut goes on with the new sign-in, without a new key. */
export async function renewShareKey(): Promise<void> {
  const key = savedShareKey();
  if (!key || !hasSession()) return;
  const res = await ask({ action: 'renew', key });
  // Replaced, or of another Google account.
  if (res.status === 409 || (res.ok && !((await res.json()) as ShareKeyStatus).on)) localStorage.removeItem(KEY);
}
