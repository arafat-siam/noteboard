import { formatBytes } from '../sync/account';
import { closeFreeSpace, openFreeSpace, useFreeSpace } from './FreeSpaceDialog';
import { Icon } from './Icon';
import { closeTask, useTasks, type Task } from './tasks';
import { applyUpdate, updateLater, useUpdateReady } from './updates';

/** Small cards in the corner for work that goes on while Noteboard is used. */
export function BackgroundTasks() {
  const tasks = useTasks();
  const space = useFreeSpace();
  const showSpace = !space.open && space.phase !== 'closed';
  const update = useUpdateReady();
  if (!tasks.length && !showSpace && !update) return null;
  const { found } = space;
  const nothing = !found || (!found.files && !found.pages);
  return (
    <div className="bg-tasks">
      {update && <Card state="update" text="A new version of Noteboard is ready." hint="Updating takes a moment. Your notes stay as they are." action="Update" onAction={() => void applyUpdate()} onClose={updateLater} />}
      {showSpace &&
        (space.phase === 'looking' ? (
          <Card state="busy" text="Looking for space to free" />
        ) : space.phase === 'failed' ? (
          <Card state="failed" text="The search for space to free did not work." onClose={closeFreeSpace} />
        ) : (
          <Card state="done" text={nothing ? 'There is no space to free.' : `${formatBytes(found.driveBytes)} in Google Drive can be freed.`} action="Review" onAction={nothing ? undefined : openFreeSpace} onClose={closeFreeSpace} />
        ))}
      {tasks.map((t) => (
        <Card key={t.id} {...t} onClose={t.state === 'busy' ? undefined : () => closeTask(t.id)} />
      ))}
    </div>
  );
}

export function Card(props: { state: Task['state'] | 'update'; text: string; hint?: string; done?: number; total?: number; action?: string; onAction?: () => void; onClose?: () => void }) {
  const { state, done = 0, total = 0 } = props;
  return (
    <div className={`bg-task ${state}`} role={state === 'failed' ? 'alert' : 'status'}>
      <Icon name={state === 'busy' ? 'sync' : state === 'done' ? 'check' : state === 'update' ? 'download' : 'warning'} size={18} className={state === 'busy' ? 'spin' : undefined} />
      <div className="bg-task-text">
        <span>
          {props.text}
          {state === 'busy' && total > 0 && ` (${done} of ${total})`}
        </span>
        {props.hint && <small>{props.hint}</small>}
        {state === 'busy' && total > 0 && (
          <span className="bg-task-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(1, done / total) * 100}%` }} />
          </span>
        )}
      </div>
      {props.onAction && (
        <button className="secondary" onClick={props.onAction}>
          {props.action}
        </button>
      )}
      {props.onClose && (
        <button className="icon-button" aria-label="Close" onClick={props.onClose}>
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}
