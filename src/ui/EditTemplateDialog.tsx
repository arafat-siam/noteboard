import { useState } from 'react';
import { canAddHeadings, canName, hasGaps, headingKind, listOf, readHeadings, rowsOf, type FormRow, type WantedHeading } from '../ink/formEdit';
import type { FormAction } from '../ink/links';
import { isClassPage } from '../ink/videoClass';
import type { Page } from '../model/types';
import { Modal } from './Dialogs';
import { Icon } from './Icon';

const LISTS = { type: 'Types', problem: 'Problems', topic: 'Topics', chapter: 'Chapters', exam: 'Topics' } as const;

interface Entry extends WantedHeading {
  key: string;
  on: boolean;
  /** Printed by the template: switched off and on; the user's own headings are removed. */
  standard: boolean;
}

const near = (a: { x?: number; y?: number }, b: { x: number; y: number }) => Math.abs((a.x ?? -99) - b.x) <= 2 && Math.abs((a.y ?? -99) - b.y) <= 2;

/** Whether "Edit template" has anything to offer for this page. */
export const isEditableTemplate = (page: Page) => isClassPage(page.strokes) || !!listOf(page.strokes) || !!headingKind(page.strokes);

/** Changes a template page: its headings, and the rows of its list. */
export function EditTemplateDialog(props: {
  page: Page;
  onSave: (headings: WantedHeading[], everywhere: boolean) => void;
  onRow: (action: FormAction) => void;
  /** Close the empty places between the rows. */
  onCloseGaps: () => void;
  onClose: () => void;
}) {
  const { page, onClose } = props;
  const [kind] = useState(() => headingKind(page.strokes));
  const [entries, setEntries] = useState<Entry[]>(() => {
    if (!kind) return [];
    const now = readHeadings(page.strokes);
    const standard = readHeadings(kind.design);
    return [
      ...standard.map(({ text, x, y }) => {
        const there = now.find((h) => near(h, { x, y }));
        return { key: `${x}|${y}`, text: there?.text ?? text, x, y, on: !!there, standard: true };
      }),
      ...now.filter((h) => !standard.some((s) => near(h, s))).map(({ text, x, y }) => ({ key: `${x}|${y}`, text, x, y, on: true, standard: false })),
    ].sort((a, b) => a.y - b.y || a.x - b.x);
  });
  const [everywhere, setEverywhere] = useState(false);
  const change = (key: string, patch: Partial<Entry>) => setEntries((all) => all.map((e) => (e.key === key ? { ...e, ...patch } : e)));

  const list = listOf(page.strokes);
  const all = rowsOf(page.strokes);
  const rows = list?.kind === 'exam' ? all.filter((r) => r.name) : all;
  const emptyRow = list?.kind === 'exam' ? all.find((r) => canName(r) && !r.name) : undefined;
  const act = (action: FormAction['action'], row: FormRow) => {
    onClose();
    props.onRow({ action, pageId: page.id, index: row.index });
  };

  return (
    <Modal title="Edit template" onClose={onClose}>
      <div className="form-edit">
        {list && (
          <section>
            <h3>{LISTS[list.kind]}</h3>
            <p className="settings-hint">You can also press and hold a row on the page.</p>
            {rows.map((row) => (
              <div key={row.index} className="form-edit-row">
                <span className="form-edit-name">{list.kind === 'exam' ? row.name : row.name ? `${row.index + 1}. ${row.name}` : row.title}</span>
                {canName(row) && (
                  <button className="icon-button" aria-label={`Rename ${row.name || row.title}`} onClick={() => act('rename', row)}>
                    <Icon name="edit" size={18} />
                  </button>
                )}
                <button className="icon-button danger-text" aria-label={`Delete ${row.name || row.title}`} onClick={() => act('delete', row)}>
                  <Icon name="trash" size={18} />
                </button>
              </div>
            ))}
            {hasGaps(page.strokes) && (
              <button
                className="form-edit-add"
                onClick={() => {
                  onClose();
                  props.onCloseGaps();
                }}
              >
                <Icon name="list" size={18} /> {list.kind === 'exam' ? 'Close the empty spaces' : 'Close the empty spaces and renumber'}
              </button>
            )}
            {emptyRow && (
              <button className="form-edit-add" onClick={() => act('rename', emptyRow)}>
                <Icon name="plus" size={18} /> Add topic
              </button>
            )}
          </section>
        )}
        {kind && (
          <section>
            <h3>Headings</h3>
            <p className="settings-hint">Tap a name to change it. Your writing stays where it is.</p>
            {entries.map((e) => (
              <div key={e.key} className={`form-edit-row${e.on ? '' : ' off'}`}>
                <input className="text-input" value={e.text} maxLength={36} disabled={!e.on} placeholder="Name of the heading" aria-label="Heading" onChange={(ev) => change(e.key, { text: ev.target.value })} />
                {e.standard ? (
                  <button className="form-edit-switch" role="switch" aria-checked={e.on} aria-label={`Show ${e.text}`} onClick={() => change(e.key, { on: !e.on })}>
                    <span className={`switch ${e.on ? 'on' : ''}`} />
                  </button>
                ) : (
                  <button className="icon-button danger-text" aria-label={`Remove ${e.text || 'heading'}`} onClick={() => setEntries((all) => all.filter((o) => o.key !== e.key))}>
                    <Icon name="trash" size={18} />
                  </button>
                )}
              </div>
            ))}
            {canAddHeadings(kind) && (
              <button className="form-edit-add" onClick={() => setEntries((all) => [...all, { key: crypto.randomUUID(), text: '', on: true, standard: false }])}>
                <Icon name="plus" size={18} /> Add heading
              </button>
            )}
            {kind.all && (
              <div className="segmented" style={{ gridTemplateColumns: '1fr 1fr' }} role="radiogroup" aria-label="Where to change the headings">
                {[false, true].map((v) => (
                  <button key={String(v)} role="radio" aria-checked={everywhere === v} className={everywhere === v ? 'on' : ''} onClick={() => setEverywhere(v)}>
                    {v ? kind.all : 'This page only'}
                  </button>
                ))}
              </div>
            )}
            {everywhere && <p className="settings-hint">This also applies to pages that you add later.</p>}
          </section>
        )}
      </div>
      <div className="modal-actions">
        <button onClick={onClose}>{kind ? 'Cancel' : 'Done'}</button>
        {kind && (
          <button
            className="primary"
            onClick={() => {
              onClose();
              props.onSave(entries.filter((e) => e.on && e.text.trim()).map(({ text, x, y }) => ({ text, x, y })), everywhere);
            }}
          >
            Save
          </button>
        )}
      </div>
    </Modal>
  );
}
