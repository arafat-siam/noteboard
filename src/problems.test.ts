import { beforeEach, expect, it, vi } from 'vitest';
import { noteProblem, readProblems, withoutNames } from './problems';

const store = new Map<string, string>();
beforeEach(() => store.clear());
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });

it('takes names, addresses, links and ids out of what is reported', () => {
  expect(withoutNames('“My diary” has an active link')).toBe('“…” has an active link');
  expect(withoutNames('signed in as someone@example.com now')).toBe('signed in as (e-mail) now');
  expect(withoutNames('Failed https://www.googleapis.com/drive/v3/files/abc?alt=media end')).toBe('Failed (link) end');
  expect(withoutNames('at f (https://x.example/app/assets/index-abc.js:10:20)')).toBe('at f (index-abc.js:10:20)');
  expect(withoutNames('page 718eba6d-8239-4e21-bbea-26f72b4e1483 missing')).toBe('page (id) missing');
});

it('keeps the last 20 problems and counts one that repeats', () => {
  for (let i = 0; i < 30; i++) noteProblem('Test', new Error(`n${i}`));
  noteProblem('Test', new Error('same').message);
  noteProblem('Test', new Error('same').message);
  const list = readProblems();
  expect(list).toHaveLength(20);
  expect(list.at(-1)!.times).toBe(2);
});
