import { useSyncExternalStore } from 'react';

/** Work that goes on in the background while Noteboard is used (shown by BackgroundTasks). */
export interface Task {
  id: number;
  text: string;
  done: number;
  total: number;
  state: 'busy' | 'done' | 'failed';
  hint?: string;
  action?: string;
  onAction?: () => void;
}

const SHOWN_MS = 6_000;
/** Time enough to notice the mistake and reach the button. */
const UNDO_MS = 10_000;
let tasks: Task[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function set(next: Task[]): void {
  tasks = next;
  for (const l of listeners) l();
}

export function useTasks(): Task[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => tasks,
  );
}

export const closeTask = (id: number) => set(tasks.filter((t) => t.id !== id));

/** Something that happened by itself. Failures stay until closed. */
export function notify({ text, failed }: { text: string; failed: boolean }): void {
  const id = nextId++;
  set([...tasks, { id, text, done: 0, total: 0, state: failed ? 'failed' : 'done' }]);
  if (!failed) setTimeout(() => closeTask(id), SHOWN_MS);
}

let undoCard = 0;
/** "3 pages moved to the Trash", with a button that takes it back. Only the latest one is shown. */
export function offerUndo(text: string, undo: () => void): void {
  const id = nextId++;
  const onAction = () => {
    closeTask(id);
    undo();
  };
  set([...tasks.filter((t) => t.id !== undoCard), { id, text, done: 0, total: 0, state: 'done', action: 'Undo', onAction }]);
  undoCard = id;
  setTimeout(() => closeTask(id), UNDO_MS);
}

/** Runs `work` in the background. It returns the text to show at the end; an error is shown until closed. */
export function runTask(text: string, hint: string | undefined, work: (progress: (done: number, total: number) => void, say: (text: string) => void) => Promise<string>): void {
  const id = nextId++;
  const change = (part: Partial<Task>) => set(tasks.map((t) => (t.id === id ? { ...t, ...part } : t)));
  set([...tasks, { id, text, hint, done: 0, total: 0, state: 'busy' }]);
  work(
    (done, total) => change({ done, total }),
    (next) => change({ text: next, done: 0, total: 0 }),
  ).then(
    (end) => {
      change({ text: end, hint: undefined, state: 'done' });
      setTimeout(() => closeTask(id), SHOWN_MS);
    },
    (error: unknown) => change({ text: error instanceof Error ? error.message : String(error), hint: undefined, state: 'failed' }),
  );
}
