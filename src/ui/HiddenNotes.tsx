import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { changeHiddenPasscode, HIDDEN_PASSCODE_MIN, hiddenSpaceExists, openHidden, startHiding, WrongHiddenPasscode } from '../hidden';
import type { LibraryItem } from '../model/types';
import { Modal } from './Dialogs';
import { runTask } from './tasks';
import { PasscodeField } from './NotebookLockDialogs';

const LOGO = `${import.meta.env.BASE_URL}icon.svg`;
/** Holding the Noteboard title this long opens the hidden notes. Nothing on screen says so. */
const HOLD_MS = 2_000;

export function Brand({ hidden }: { hidden: boolean }) {
  const [asking, setAsking] = useState(false);
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancel = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => cancel, []);
  const onPointerDown = (e: ReactPointerEvent) => {
    cancel();
    if (hidden) return;
    const timer = window.setTimeout(() => {
      hold.current = null;
      setAsking(true);
    }, HOLD_MS);
    hold.current = { timer, x: e.clientX, y: e.clientY };
  };
  return (
    <>
      <div
        className="brand"
        onPointerDown={onPointerDown}
        onPointerMove={(e) => {
          if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 14) cancel();
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <img src={LOGO} alt="" width={34} height={34} draggable={false} />
        <span>{hidden ? 'Hidden notes' : 'Noteboard'}</span>
      </div>
      {asking && <OpenHiddenDialog onClose={() => setAsking(false)} />}
    </>
  );
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Is there a hidden space already? undefined while looking. */
function useHiddenExists(): [boolean | undefined, () => void] {
  const [exists, setExists] = useState<boolean>();
  const look = () => void hiddenSpaceExists().then(setExists);
  useEffect(look, []);
  return [exists, look];
}

function SetupFields(props: { next: string; again: string; setNext: (v: string) => void; setAgain: (v: string) => void; onEnter: () => void; label?: string }) {
  return (
    <>
      <PasscodeField label={props.label ?? 'Passcode for hidden notes'} value={props.next} onChange={props.setNext} autoFocus />
      <PasscodeField label="Passcode again" value={props.again} onChange={props.setAgain} onEnter={props.onEnter} />
      <p className="lock-hint setup-hint">
        Use at least {HIDDEN_PASSCODE_MIN} characters; several words are best. <strong>If you forget this passcode, the hidden notes are lost.</strong>{' '}
        Nobody can recover them, because the passcode is not stored anywhere.
      </p>
    </>
  );
}

function checkNew(next: string, again: string): string {
  if (next.length < HIDDEN_PASSCODE_MIN) return `Use at least ${HIDDEN_PASSCODE_MIN} characters.`;
  if (next !== again) return 'The passcodes do not match.';
  return '';
}

function OpenHiddenDialog({ onClose }: { onClose: () => void }) {
  const [exists, look] = useHiddenExists();
  const [passcode, setPasscode] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (exists === undefined) return null;

  const open = async () => {
    if (busy) return;
    const problem = exists ? '' : checkNew(passcode, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    try {
      // The whole app switches to the hidden notes, which also removes this dialog.
      await openHidden(passcode, !exists);
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof WrongHiddenPasscode) setPasscode('');
      look();
    }
    setBusy(false);
  };

  return (
    <Modal title={exists ? 'Enter passcode' : 'Set up hidden notes'} onClose={onClose}>
      {exists ? (
        <PasscodeField label="Passcode" value={passcode} onChange={setPasscode} onEnter={() => void open()} autoFocus />
      ) : (
        <SetupFields next={passcode} again={again} setNext={setPasscode} setAgain={setAgain} onEnter={() => void open()} />
      )}
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !passcode} onClick={() => void open()}>
          {busy ? 'Opening' : exists ? 'Open' : 'Set up'}
        </button>
      </div>
    </Modal>
  );
}

/** Hides items: asks for the passcode (so it is certain the notes can be opened again). */
export function HideDialog({ items, localOnly, onClose, onHidden }: { items: LibraryItem[]; localOnly: boolean; onClose: () => void; onHidden: () => void }) {
  const [exists, look] = useHiddenExists();
  const [passcode, setPasscode] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (exists === undefined) return null;
  const what = items.length === 1 ? `“${items[0]!.name}”` : `${items.length} items`;

  const hide = async () => {
    if (busy) return;
    const problem = exists ? '' : checkNew(passcode, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    try {
      const run = await startHiding(items.map((i) => i.id), passcode, !exists);
      runTask('Encrypting', 'Please keep Noteboard open until this is finished.', async (onProgress, say) => {
        await run(onProgress, () => say('Finishing the encryption'));
        return 'Encryption finished.';
      });
      onHidden();
      onClose();
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof WrongHiddenPasscode) setPasscode('');
      look();
      setBusy(false);
    }
  };

  return (
    <Modal title={`Hide ${what}`} onClose={busy ? () => undefined : onClose}>
      <p className="lock-hint">
        {items.some((i) => i.kind === 'folder') ? 'Everything inside is encrypted' : 'The notes are encrypted'} and removed from the library, recents, search and Trash. This goes on in the background, and the notes stay visible until it is finished.
      </p>
      {/* Only while setting up: later it would give the secret way in away to anyone who looks here. */}
      {!exists && (
        <p className="lock-hint">
          <strong>Remember how to open them:</strong> press and hold the Noteboard title at the top of the sidebar for 2 seconds. This is not shown again.
        </p>
      )}
      {localOnly && <p className="lock-hint">This is kept on this iPad only. Once hidden, an encrypted copy is also stored in Google Drive if you are signed in.</p>}
      {exists ? (
        <PasscodeField label="Passcode for hidden notes" value={passcode} onChange={setPasscode} onEnter={() => void hide()} autoFocus />
      ) : (
        <SetupFields next={passcode} again={again} setNext={setPasscode} setAgain={setAgain} onEnter={() => void hide()} />
      )}
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button className="primary" disabled={busy || !passcode} onClick={() => void hide()}>
          {busy ? 'Checking' : 'Hide'}
        </button>
      </div>
    </Modal>
  );
}

export function ChangeHiddenPasscodeDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    const problem = checkNew(next, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    try {
      await changeHiddenPasscode(current, next);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Change passcode" onClose={onClose}>
      <PasscodeField label="Current passcode" value={current} onChange={setCurrent} />
      <SetupFields label="New passcode" next={next} again={again} setNext={setNext} setAgain={setAgain} onEnter={() => void save()} />
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !current || !next} onClick={() => void save()}>
          Change
        </button>
      </div>
    </Modal>
  );
}
