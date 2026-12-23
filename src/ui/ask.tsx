import { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Modal, PromptDialog } from './Dialogs';

/** Questions and messages in the look of the app, instead of the browser's own windows. */
type Question =
  | { kind: 'confirm'; title: string; text?: string; action: string; danger?: boolean; done: (yes: boolean) => void }
  | { kind: 'tell'; title: string; text: string; done: () => void }
  | { kind: 'prompt'; title: string; initial: string; action: string; done: (text: string | null) => void }
  | { kind: 'password'; title: string; wrong: boolean; done: (password: string | null) => void }
  | { kind: 'copy'; text: string; done: () => void };

let waiting: Question[] = [];
const listeners = new Set<() => void>();
const set = (next: Question[]) => {
  waiting = next;
  for (const l of listeners) l();
};
const add = <T,>(make: (done: (value: T) => void) => Question): Promise<T> =>
  new Promise((resolve) => {
    const question: Question = make((value) => {
      set(waiting.filter((q) => q !== question));
      resolve(value);
    });
    set([...waiting, question]);
  });

/** `text` may have several paragraphs (blank line between them). */
export const askConfirm = (title: string, options: { text?: string; action: string; danger?: boolean }): Promise<boolean> => add<boolean>((done) => ({ kind: 'confirm', title, ...options, done }));
/** The text, without spaces around it; null when cancelled or empty. */
export const askText = (title: string, initial: string, action: string): Promise<string | null> => add<string | null>((done) => ({ kind: 'prompt', title, initial, action, done: (t) => done(t?.trim() || null) }));
/** For a protected PDF (pdf.ts). The password is not kept. */
export const askPdfPassword = (fileName: string, wrong: boolean): Promise<string | null> => add<string | null>((done) => ({ kind: 'password', title: fileName, wrong, done }));
export const tell = (text: string, title = 'Noteboard'): void => void add<void>((done) => ({ kind: 'tell', title, text, done }));
/** When the browser does not let us copy: the text to copy by hand. */
export const showToCopy = (text: string): void => void add<void>((done) => ({ kind: 'copy', text, done }));

/** Shows them, one after the other, above everything else. */
export function Questions() {
  const q = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => waiting[0],
  );
  if (!q) return null;
  return createPortal(
    <div className="questions" key={q.kind + (q.kind === 'copy' ? '' : q.title)}>
      {q.kind === 'prompt' ? (
        <Asked question={q} />
      ) : q.kind === 'password' ? (
        <PdfPassword key={String(q.wrong)} question={q} />
      ) : q.kind === 'copy' ? (
        <Modal title="Copy this text" onClose={q.done}>
          <textarea className="report-what" readOnly rows={6} value={q.text} onFocus={(e) => e.currentTarget.select()} aria-label="Text to copy" />
          <div className="modal-actions">
            <button className="primary" onClick={() => q.done()}>
              Done
            </button>
          </div>
        </Modal>
      ) : (
        <Modal title={q.title} onClose={() => (q.kind === 'confirm' ? q.done(false) : q.done())} alert>
          {q.text?.split(/\n\n+/).map((p, i) => (
            <p key={i} className="dialog-text">
              {p}
            </p>
          ))}
          <div className="modal-actions">
            {q.kind === 'confirm' ? (
              <>
                <button onClick={() => q.done(false)}>Cancel</button>
                <button className={q.danger ? 'danger' : 'primary'} onClick={() => q.done(true)}>
                  {q.action}
                </button>
              </>
            ) : (
              <button className="primary" onClick={() => q.done()}>
                OK
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>,
    document.body,
  );
}

function PdfPassword({ question }: { question: Extract<Question, { kind: 'password' }> }) {
  const [password, setPassword] = useState('');
  return (
    <Modal title="This PDF has a password" onClose={() => question.done(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (password) question.done(password);
        }}
      >
        <p className="dialog-text">Enter the password of “{question.title}”.</p>
        <input
          className="text-input"
          type="password"
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          aria-label="Password of the PDF"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {question.wrong && (
          <p className="dialog-text pdf-wrong" role="alert">
            This password is not correct. Please try again.
          </p>
        )}
        <p className="settings-hint">Noteboard keeps a copy without the password, on this device and in your Google Drive when you are signed in, so that the notebook opens everywhere. The original file is not changed, and the password is not stored.</p>
        <div className="modal-actions">
          <button type="button" onClick={() => question.done(null)}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!password}>
            Open
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Asked({ question }: { question: Extract<Question, { kind: 'prompt' }> }) {
  // PromptDialog closes after it has confirmed.
  let answered = false;
  return (
    <PromptDialog
      title={question.title}
      initial={question.initial}
      confirmLabel={question.action}
      onConfirm={(text) => {
        answered = true;
        question.done(text);
      }}
      onClose={() => {
        if (!answered) question.done(null);
      }}
    />
  );
}
