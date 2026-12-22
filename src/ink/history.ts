import { noteProblem } from '../problems';
import { newId, type ID, type Stroke } from '../model/types';

/**
 * Undo and redo (tested in history.test.ts).
 *
 * Erased ids are tombstoned for sync, so ink that undo brings back must get a new id. Older steps
 * still name the old id; `renamed` leads from any old id to the one the item has now. Without it,
 * undoing past an erase did nothing, and redoing made copies.
 *
 * Everything runs one after the other in a queue, and a failed save never blocks what follows.
 */
export interface HistoryStore {
  apply(pageId: ID, added: Stroke[], removedIds: ID[]): Promise<void>;
  /** The items with these ids that are on the page now. */
  existing(pageId: ID, ids: ID[]): Promise<Stroke[]>;
}

/** What taking this step does: put these items on the page and take those off. */
interface Step {
  pageId: ID;
  add: Stroke[];
  remove: ID[];
  /** Steps with the same mark are one edit (moving something to another page). */
  with?: ID;
}

const MAX_STEPS = 200;

export class History {
  private past: Step[] = [];
  private future: Step[] = [];
  private renamed = new Map<ID, ID>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private store: HistoryStore,
    private onUpdate: () => void = () => undefined,
  ) {}

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }

  /** Pictures that undo or redo can bring back. */
  files(): ID[] {
    return [...this.past, ...this.future].flatMap((step) => step.add.flatMap((s) => (s.image ? [s.image.fileId] : [])));
  }

  /** Runs after everything before it. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job);
    this.queue = result.catch((error) => {
      console.error('Edit failed', error);
      noteProblem('Edit failed', error);
    });
    return result;
  }

  /** Makes a change that can be undone. */
  change(pageId: ID, added: Stroke[], removedIds: ID[], together?: ID): Promise<void> {
    return this.run(async () => {
      const removed = await this.store.existing(pageId, removedIds.map(this.current));
      await this.store.apply(pageId, added, removed.map((s) => s.id));
      this.past = [...this.past.slice(1 - MAX_STEPS), { pageId, add: removed, remove: added.map((s) => s.id), with: together }];
      this.future = [];
      this.onUpdate();
    });
  }

  /**
   * Makes a change for good: it is not a step, and steps that involve these items (and earlier
   * ones that build on them) are dropped, so undo can neither take the items off nor double them.
   */
  changeForGood(pageId: ID, added: Stroke[], removedIds: ID[]): Promise<void> {
    return this.run(async () => {
      const removed = (await this.store.existing(pageId, removedIds.map(this.current))).map((s) => s.id);
      await this.store.apply(pageId, added, removed);
      const gone = new Set(removed);
      const kept: Step[] = [];
      for (const step of [...this.past].reverse()) {
        const ids = [...step.remove, ...step.add.map((s) => s.id)].map(this.current);
        if (ids.some((id) => gone.has(id))) ids.forEach((id) => gone.add(id));
        else kept.unshift(step);
      }
      this.past = kept;
      this.future = [];
      this.onUpdate();
    });
  }

  /** The ink of these pages was replaced by something that is not a step (e.g. scaled to a new size). */
  forgetPages(pageIds: ID[]): void {
    this.past = this.past.filter((s) => !pageIds.includes(s.pageId));
    this.future = this.future.filter((s) => !pageIds.includes(s.pageId));
    this.onUpdate();
  }

  undo = () => this.step('past', 'future');
  redo = () => this.step('future', 'past');

  private step(from: 'past' | 'future', to: 'past' | 'future'): Promise<void> {
    return this.run(async () => {
      for (;;) {
        const step = this[from][this[from].length - 1];
        if (!step) break;
        const remove = await this.store.existing(step.pageId, step.remove.map(this.current));
        // What this step made is gone (erased on another device): nothing to take back, and
        // putting the older version there would bring back erased ink. Go on to the next step.
        if (step.remove.length && !remove.length) {
          this[from] = this[from].slice(0, -1);
          continue;
        }
        const add = step.add.map((s) => ({ ...s, id: newId() }));
        await this.store.apply(step.pageId, add, remove.map((s) => s.id));
        step.add.forEach((s, i) => this.renamed.set(s.id, add[i]!.id));
        this[from] = this[from].slice(0, -1);
        this[to] = [...this[to], { pageId: step.pageId, add: remove, remove: add.map((s) => s.id), with: step.with }];
        if (step.with && this[from].at(-1)?.with === step.with) continue;
        break;
      }
      this.onUpdate();
    });
  }

  private current = (id: ID): ID => {
    let now = id;
    for (let next = this.renamed.get(now); next; next = this.renamed.get(now)) now = next;
    return now;
  };
}
