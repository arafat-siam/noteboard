import { useState } from 'react';
import { Icon, type IconName } from '../ui/Icon';
import { useDialog } from '../ui/useDialog';

const STEPS: { icon: IconName; title: string; text: string; points: [IconName, string][] }[] = [
  {
    icon: 'pen',
    title: 'Welcome to Noteboard',
    text: 'Handwritten notes with Apple Pencil, in notebooks and folders.',
    points: [
      ['pen', 'Write with the Pencil. Fingers scroll and zoom, and your palm is ignored.'],
      ['fileImport', 'Import PDFs and write on them, or start from a template.'],
      ['undo', 'Tap with two fingers to undo, and with three to redo.'],
    ],
  },
  {
    icon: 'cloud',
    title: 'Your notes belong to you',
    text: 'They are kept on this device, and in your own Google Drive when you connect it.',
    points: [
      ['cloudCheck', 'With Google Drive your notes are backed up and appear on your other devices.'],
      ['tablet', 'Without it they are only here. Noteboard reminds you to make a backup.'],
      ['info', 'Help and all settings are under your account, at the bottom of the sidebar.'],
    ],
  },
];

/** First launch: what Noteboard is, where the notes are, and last, if wanted, a passcode. */
export function Welcome({ onPasscode, onDone }: { onPasscode: () => void; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const ref = useDialog();
  const last = step === STEPS.length;
  const s = STEPS[step];
  return (
    <div className="lock-screen">
      <div className="welcome" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={s?.title ?? 'Passcode'}>
        <span className="welcome-icon">
          <Icon name={s?.icon ?? 'lock'} size={34} />
        </span>
        <h1>{s?.title ?? 'Protect your notes with a passcode?'}</h1>
        <p>{s?.text ?? 'Noteboard can ask for a passcode when it is opened. You can also set one later, in Settings.'}</p>
        {s && (
          <ul>
            {s.points.map(([icon, text]) => (
              <li key={text}>
                <Icon name={icon} size={22} /> <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="welcome-actions">
          {last ? (
            <>
              <button className="primary" onClick={onDone}>
                Start without a passcode
              </button>
              <button className="secondary" onClick={onPasscode}>
                Set a passcode
              </button>
            </>
          ) : (
            <button className="primary" onClick={() => setStep(step + 1)}>
              Continue
            </button>
          )}
          {step > 0 && (
            <button className="link" onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
        </div>
        <span className="welcome-steps" aria-label={`Step ${step + 1} of ${STEPS.length + 1}`}>
          {Array.from({ length: STEPS.length + 1 }, (_, i) => (
            <i key={i} className={i === step ? 'on' : ''} />
          ))}
        </span>
      </div>
    </div>
  );
}
