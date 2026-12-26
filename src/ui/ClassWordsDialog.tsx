import { useState } from 'react';
import { readWords, type PageWords } from '../db/videoClass';
import { MAX_TITLE, type ClassTexts } from '../ink/videoClass';
import type { Page } from '../model/types';
import { Modal } from './Dialogs';

const ALL: { key: keyof ClassTexts; label: string; max: number }[] = [
  { key: 'number', label: 'Class number', max: 4 },
  { key: 'topic', label: 'Topic', max: 60 },
  { key: 'channel', label: 'Channel name', max: 40 },
  { key: 'course', label: 'Course (first page)', max: 40 },
  { key: 'extra', label: 'Your name (first page)', max: 50 },
];

/** “Edit template” of a page of a video class: its printed words, and those that all pages share. */
export function ClassWordsDialog(props: { page: Page; texts: ClassTexts; onSave: (texts: ClassTexts, words: PageWords) => void; onClose: () => void }) {
  const [words, setWords] = useState(() => readWords(props.page.strokes));
  const [texts, setTexts] = useState(props.texts);
  const row = (key: string, label: string, value: string, max: number, onChange: (v: string) => void) => (
    <label key={key} className="class-field">
      <span>{label}</span>
      <input className="text-input" value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
  return (
    <Modal title="Edit template" onClose={props.onClose}>
      <div className="form-edit class-words">
        {(words.title !== null || words.labels.length > 0) && (
          <section>
            <h3>This page</h3>
            {words.title !== null && row('title', 'Page title', words.title, MAX_TITLE, (title) => setWords({ ...words, title }))}
            {words.labels.map((l, i) => row(l.role, `Small text ${words.labels.length > 1 ? i + 1 : ''}`.trim(), l.text, 60, (text) => setWords({ ...words, labels: words.labels.map((o) => (o.role === l.role ? { ...o, text } : o)) })))}
          </section>
        )}
        <section>
          <h3>All pages of this class</h3>
          {ALL.map((f) => row(f.key, f.label, texts[f.key], f.max, (v) => setTexts({ ...texts, [f.key]: v })))}
        </section>
        <p className="settings-hint">Your writing stays as it is.</p>
      </div>
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
        <button
          className="primary"
          onClick={() => {
            props.onClose();
            props.onSave(texts, words);
          }}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}
