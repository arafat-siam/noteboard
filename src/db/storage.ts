/** The browser's storage: asks it to keep the notes for good, and notices when space runs low. */
export interface StorageState {
  /** The browser will not clear the notes by itself. null = it does not say. */
  kept: boolean | null;
  used: number | null;
  free: number | null;
}

const LOW_BYTES = 300 * 1024 * 1024;

export async function storageState(): Promise<StorageState> {
  const s = typeof navigator === 'undefined' ? undefined : navigator.storage;
  const kept = (await s?.persisted?.().catch(() => null)) ?? null;
  const estimate = await s?.estimate?.().catch(() => null);
  const used = estimate?.usage ?? null;
  const quota = estimate?.quota ?? null;
  return { kept, used, free: quota !== null && used !== null ? Math.max(0, quota - used) : null };
}

/** Safari and Chrome decide without asking the user. Safe to call at every launch. */
export async function keepStorage(): Promise<boolean> {
  const s = navigator.storage;
  if (!s?.persist) return false;
  try {
    return (await s.persisted()) || (await s.persist());
  } catch {
    return false;
  }
}

export const isLow = (state: StorageState): boolean => state.free !== null && state.free < LOW_BYTES;
