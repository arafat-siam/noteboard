import { clipFiles } from '../ink/clipboard';

/** Files in use outside the notes: on the clipboard, or in the undo steps of an open notebook. */
const keepers = new Set<() => Iterable<string>>([clipFiles]);

export function addKeeper(files: () => Iterable<string>): () => void {
  keepers.add(files);
  return () => void keepers.delete(files);
}

export const keptFiles = (): string[] => [...keepers].flatMap((k) => [...k()]);
