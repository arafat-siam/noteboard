/**
 * What went wrong lately, for "Report a problem". Kept on this device only and never sent by
 * itself. Names of notes and e-mail addresses are taken out before anything is stored.
 */
export interface Problem {
  at: number;
  text: string;
  times: number;
}

const KEY = 'noteboard.problems';
const MAX = 20;

/** Leaves out what may be somebody's own words: quoted names, addresses, links and long ids. */
export function withoutNames(text: string): string {
  return text
    .replace(/“[^”]*”|"[^"]*"|‘[^’]*’/g, '“…”')
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, '(e-mail)')
    .replace(/\b(?:https?|blob|data):\S+?([^/\s:?#)]+\.(?:js|mjs|tsx?|css))?(?:\?[^\s:)]*)?(?=[\s:)]|$)/g, (_, file: string | undefined) => file ?? '(link)')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{20,}\b/gi, '(id)');
}

export function readProblems(): Problem[] {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Problem[];
    return Array.isArray(found) ? found : [];
  } catch {
    return [];
  }
}

export function noteProblem(where: string, error: unknown): void {
  const e = error as Error | null;
  const stack = e?.stack?.split('\n').filter((l) => /:\d+:\d+/.test(l)).slice(0, 3).map((l) => l.trim()).join(' | ');
  const text = withoutNames(`${where}: ${e?.name ?? ''} ${e?.message ?? String(error)}${stack ? ` [${stack}]` : ''}`).slice(0, 500);
  try {
    const list = readProblems();
    const last = list[list.length - 1];
    if (last?.text === text) list[list.length - 1] = { ...last, at: Date.now(), times: last.times + 1 };
    else list.push({ at: Date.now(), text, times: 1 });
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    /* no room: the report has one line less */
  }
}

export const clearProblems = () => localStorage.removeItem(KEY);

export function watchProblems(): void {
  window.addEventListener('error', (e) => noteProblem('Error', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => noteProblem('Not handled', e.reason));
}
