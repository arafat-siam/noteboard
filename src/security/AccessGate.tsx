import { useEffect, useState, type ReactNode } from 'react';
import { closeHidden } from '../hidden';
import { penActiveWithin } from '../ink/penState';
import { accessNow, askAccess, OFFLINE_DAYS, watchAccess, type Access } from '../sync/access';
import { hasSession, signIn } from '../sync/auth';
import { Icon } from '../ui/Icon';
import { SaveCopy } from '../ui/SaveCopy';

/** Shows the app only to people who are approved (Vercel only). The notes stay on the device. */
export function AccessGate({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<Access>(accessNow);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const next = accessNow();
      // Never take the page away in the middle of a line.
      if (next !== 'ok' && penActiveWithin(3_000)) timer = setTimeout(update, 1_000);
      else setAccess(next);
    };
    const stop = watchAccess(update);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);

  useEffect(() => {
    if (access !== 'ok') void closeHidden();
  }, [access]);

  return access === 'ok' ? <>{children}</> : <AccessEnded removed={access === 'removed'} />;
}

function AccessEnded({ removed }: { removed: boolean }) {
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    await askAccess();
    setAsking(false);
  };
  useEffect(() => {
    if (!removed) void ask();
  }, [removed]);

  return (
    <div className="lock-screen">
      <div className="lock-card access-ended">
        <div className="lock-icon">
          <Icon name="lock" size={34} />
        </div>
        <h1>{removed ? 'Your access has been removed' : 'Please confirm your access'}</h1>
        <p className="lock-hint">
          {removed
            ? 'You can no longer use Noteboard with this account. Your notes have not been deleted. If you are approved again, sign in and they will be here.'
            : `Noteboard has not been able to confirm your access for ${OFFLINE_DAYS} days. Connect to the internet${hasSession() ? ' and try again' : ' and sign in'}. Your notes are still on this iPad.`}
        </p>
        {!removed && hasSession() ? (
          <button className="primary" disabled={asking} onClick={() => void ask()}>
            {asking ? 'Checking…' : 'Try again'}
          </button>
        ) : (
          <button className="primary" onClick={() => signIn()}>
            Sign in
          </button>
        )}
        <div className="access-save">
          <p>Save a copy of your notes</p>
          <SaveCopy kind="pdf" />
          <SaveCopy kind="backup" />
        </div>
      </div>
    </div>
  );
}
