import { useEffect, useRef, useState } from 'react';
import { MAX_NAMES, pageCount } from '../ink/formNotebooks';
import { FORM_GROUPS, formById, type Form, type FormId, type LinkedFormId } from '../ink/forms';
import { setInkDark } from '../ink/inkTheme';
import { drawPage } from '../ink/render';
import { templateStyle } from '../ink/templates';
import { PAGE_HEIGHT, PAGE_WIDTH, type Stroke } from '../model/types';
import { Modal } from './Dialogs';
import type { SavedInk } from '../db/collections';
import { Icon } from './Icon';
import { MyPapers } from './MyPapers';
import { db } from '../db/db';
import { bringClassFiles, readClassDesign } from '../db/videoClass';
import { CLASS_PAGES, type ClassDesign, type ClassPageType } from '../ink/videoClass';
import { TypeChoice } from './VideoClassDialog';

const PICTURE = 148;
const drawn = new Map<FormId, Stroke[]>();

/** The printed page, small. Always on white paper, like a sample sheet. */
function FormPicture({ form, width = PICTURE }: { form: Form; width?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const k = width / PAGE_WIDTH;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const strokes = drawn.get(form.id) ?? form.draw();
    drawn.set(form.id, strokes);
    const px = k * Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(PAGE_WIDTH * px);
    canvas.height = Math.round(PAGE_HEIGHT * px);
    const before = setInkDark(false);
    drawPage(canvas.getContext('2d')!, strokes, { x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, k: px });
    setInkDark(before);
  }, [form, k]);
  return (
    <span className="form-picture" style={templateStyle(form.paper, k, false, { width: PAGE_WIDTH, height: PAGE_HEIGHT })}>
      <canvas ref={ref} aria-hidden="true" />
    </span>
  );
}

/** The pages of a video class, in the look of the user's design. */
function ClassPages({ busy, onChoose }: { busy: boolean; onChoose: (type: ClassPageType, design: ClassDesign) => void }) {
  const [design, setDesign] = useState<ClassDesign | null>(null);
  useEffect(() => {
    let open = true;
    void readClassDesign().then(async (found) => {
      await bringClassFiles(found.design, db);
      if (open) setDesign(found.design);
    });
    return () => void (open = false);
  }, []);
  if (!design) return null;
  return (
    <section>
      <h3>Video class pages</h3>
      <div className="class-types">
        {CLASS_PAGES.map((t) => (
          <TypeChoice key={t.type} type={t} design={design} lesson={{ number: '1', topic: '' }} disabled={busy} onClick={() => onChoose(t.type, design)} />
        ))}
      </div>
    </section>
  );
}

export interface LinkedOptions {
  name: string;
  names: string[];
  problems: number;
}

/** What the lines in the second step are. */
const NAMES: Record<LinkedFormId, { label: string; example: string; later: string }> = {
  bank: { label: 'Types of problems, one on each line', example: 'Integration by parts\nPartial fractions\nLimits', later: 'You can add more types and problems later on the pages themselves.' },
  formulas: { label: 'Topics, one on each line', example: 'Derivatives\nIntegrals\nTrigonometry', later: 'You can add more topics later on the index page.' },
  course: { label: 'Chapters, one on each line', example: 'Functions\nLimits\nDerivatives', later: 'You can add more chapters later on the contents page.' },
  exam: { label: 'Topics of the syllabus, one on each line', example: 'Functions\nLimits\nDerivatives', later: 'Rows without a name stay empty, so that you can write in them.' },
};

/**
 * New from template. Single pages are made at once; linked notebooks first ask for their name and
 * topics. Without `onLinked` (adding a page to an open notebook) only single pages are shown.
 */
export function TemplateDialog(props: {
  title: string;
  hint: string;
  onPage: (id: FormId) => Promise<unknown>;
  onLinked?: (id: LinkedFormId, options: LinkedOptions) => Promise<unknown>;
  /** One of the user's own papers. */
  onPaper: (paper: SavedInk) => Promise<unknown>;
  /** A page of a video class (only for a notebook that is open). */
  onClassPage?: (type: ClassPageType, design: ClassDesign) => Promise<unknown>;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<LinkedFormId | null>(null);
  const [busy, setBusy] = useState(false);
  const close = busy ? () => undefined : props.onClose;
  const run = (work: Promise<unknown>) => {
    setBusy(true);
    void work.finally(props.onClose);
  };

  if (chosen) return <LinkedStep id={chosen} busy={busy} onBack={() => setChosen(null)} onClose={close} onCreate={(options) => run(props.onLinked!(chosen, options))} />;
  return (
    <Modal title={props.title} onClose={close}>
      <div className="form-picker" aria-busy={busy}>
        <p className="settings-hint">{props.hint}</p>
        <MyPapers busy={busy} onChoose={(p) => run(props.onPaper(p))} />
        {FORM_GROUPS.filter((g) => props.onLinked || !g.forms[0]!.linked).map((group) => (
          <section key={group.name}>
            <h3>{group.name}</h3>
            <div className="form-grid">
              {group.forms.map((form) => (
                <button key={form.id} disabled={busy} onClick={() => (form.linked ? setChosen(form.id as LinkedFormId) : run(props.onPage(form.id)))}>
                  <FormPicture form={form} />
                  <b>{form.name}</b>
                  <small>{form.about}</small>
                </button>
              ))}
            </div>
          </section>
        ))}
        {props.onClassPage && <ClassPages busy={busy} onChoose={(type, design) => run(props.onClassPage!(type, design))} />}
      </div>
      <div className="modal-actions">
        <button onClick={close} disabled={busy}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function LinkedStep(props: { id: LinkedFormId; busy: boolean; onBack: () => void; onClose: () => void; onCreate: (options: LinkedOptions) => void }) {
  const form = formById(props.id);
  const words = NAMES[props.id];
  const [name, setName] = useState(form.name);
  const [lines, setLines] = useState('');
  const [problems, setProblems] = useState(6);
  const names = lines.split('\n').filter((l) => l.trim());
  const most = MAX_NAMES[props.id];
  const pages = pageCount(props.id, names, problems);
  return (
    <Modal title={form.name} onClose={props.onClose}>
      <div className="form-setup">
        <label>
          <span>Name</span>
          <input className="text-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span>{words.label}</span>
          <textarea className="text-input" rows={6} value={lines} placeholder={words.example} onChange={(e) => setLines(e.target.value)} />
        </label>
        {props.id === 'bank' && (
          <div className="form-count">
            <span>Problems in each type</span>
            <button aria-label="Fewer problems" disabled={problems <= 1} onClick={() => setProblems(problems - 1)}>
              <Icon name="minus" size={18} />
            </button>
            <b aria-live="polite">{problems}</b>
            <button aria-label="More problems" disabled={problems >= 12} onClick={() => setProblems(problems + 1)}>
              <Icon name="plus" size={18} />
            </button>
          </div>
        )}
      </div>
      <p className="settings-hint">
        {names.length > most
          ? `There is room for ${most}. Only the first ${most} will be used.`
          : `This makes ${pages} pages. ${!names.length && props.id !== 'exam' ? 'Without names, they are numbered and you can write the names by hand. ' : ''}${words.later}`}
      </p>
      <div className="modal-actions">
        <button onClick={props.onBack} disabled={props.busy}>
          Back
        </button>
        <button className="primary" disabled={props.busy} onClick={() => props.onCreate({ name, names, problems })}>
          {props.busy ? 'Creating…' : 'Create notebook'}
        </button>
      </div>
    </Modal>
  );
}
