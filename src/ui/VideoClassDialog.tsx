import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { db } from '../db/db';
import { bringClassFiles, nextClass, readClassDesign, saveClassDesign } from '../db/videoClass';
import { hiddenIsOpen } from '../hidden';
import {
  CLASS_ACCENTS,
  CLASS_BACKS,
  CLASS_HEIGHT,
  CLASS_PAGES,
  CLASS_WIDTH,
  classGuides,
  classPageName,
  classPrint,
  FIRST_PAGES,
  hasSample,
  MAX_TITLE,
  newClassPage,
  roleOf,
  standardDesign,
  type ClassBack,
  type ClassDesign,
  type ClassLesson,
  type ClassPageDef,
  type ClassStep,
} from '../ink/videoClass';
import { strokeBounds } from '../ink/geometry';
import { tell } from './ask';
import { storeClassPicture } from './classPicture';
import { ClassSheet } from './ClassSheet';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { useDialog } from './useDialog';
import { act } from './useLibrary';

interface Draft {
  design: ClassDesign;
  lesson: ClassLesson;
  at: number;
}
type Field = 'title' | 'topic' | 'number' | 'channel' | 'course' | 'extra';
const FIELDS: Record<Field, { label: string; max: number }> = {
  title: { label: 'Page title', max: MAX_TITLE },
  topic: { label: 'Topic of this class', max: 60 },
  number: { label: 'Class number', max: 4 },
  channel: { label: 'Channel name', max: 40 },
  course: { label: 'Course', max: 40 },
  extra: { label: 'Your name', max: 50 },
};
/** The text on the page that opens each field. */
const FIELD_OF: Record<string, Field | 'photo' | 'logo'> = { title: 'title', topic: 'topic', head: 'topic', number: 'number', channel: 'channel', course: 'course', extra: 'extra', photo: 'photo', logo: 'logo' };
const digits = (v: string) => v.replace(/\D/g, '');

/**
 * New video class: the pages of the class on one side, a few choices on the other. Things are
 * changed where they are seen: a text by tapping it, the order by dragging. The design keeps
 * itself, so the next class needs only a topic.
 */
export function VideoClassDialog({ onCreate, onClose }: { onCreate: (design: ClassDesign, lesson: ClassLesson) => Promise<unknown>; onClose: () => void }) {
  const [start, setStart] = useState<Draft | null>(null);
  useEffect(() => {
    let open = true;
    void (async () => {
      const { design, number } = await readClassDesign();
      await bringClassFiles(design, db);
      if (open) setStart({ design, lesson: { number, topic: '' }, at: 0 });
    })().catch(() => open && setStart({ design: standardDesign(), lesson: { number: '1', topic: '' }, at: 0 }));
    return () => void (open = false);
  }, []);
  return start && <ClassEditor start={start} onCreate={onCreate} onClose={onClose} />;
}

function ClassEditor({ start, onCreate, onClose }: { start: Draft; onCreate: (design: ClassDesign, lesson: ClassLesson) => Promise<unknown>; onClose: () => void }) {
  const [now, setNow] = useState(start);
  const [past, setPast] = useState<Draft[]>([]);
  const latest = useRef(now);
  const typing = useRef('');
  const [step, setStep] = useState<ClassStep>(2);
  const [bubble, setBubble] = useState<{ what: Field | 'back'; near: DOMRect } | null>(null);
  const [adding, setAdding] = useState(false);
  const [watching, setWatching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<string | null>(null);
  const topicRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const wanted = useRef<{ what: 'back' | 'photo' | 'logo'; page?: string }>({ what: 'back' });

  const { design, lesson } = now;
  const at = Math.min(now.at, design.pages.length - 1);
  const page = design.pages[at]!;
  const name = classPageName(page, design.pages);
  const isFirst = page.type === 'title';

  const show = (next: Draft) => {
    latest.current = next;
    setNow(next);
  };
  /** Every change goes through here. Typing in one field (the same `key`) is one step to undo. */
  const change = (edit: (d: Draft) => Partial<Draft>, key = '') => {
    const before = latest.current;
    if (!key || key !== typing.current) setPast((p) => [...p.slice(-59), before]);
    typing.current = key;
    setRemoved(null);
    show({ ...before, ...edit(before) });
  };
  const setDesign = (patch: Partial<ClassDesign>, key?: string) => change((d) => ({ design: { ...d.design, ...patch } }), key);
  const setPage = (id: string, patch: Partial<ClassPageDef>, key?: string) => change((d) => ({ design: { ...d.design, pages: d.design.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) } }), key);
  const undo = () => {
    const before = past[past.length - 1];
    if (!before) return;
    setPast(past.slice(0, -1));
    typing.current = '';
    setBubble(null);
    setRemoved(null);
    show(before);
  };
  const select = (i: number) => {
    typing.current = '';
    setBubble(null);
    show({ ...latest.current, at: i });
  };

  // The design keeps itself: when the window closes, and when the app is left. (What is saved is
  // synced readable, so nothing is while the hidden notes are open.)
  const keptRef = useRef(start.design);
  const keep = (number = start.lesson.number) => {
    const d = latest.current.design;
    if (hiddenIsOpen() || (d === keptRef.current && number === start.lesson.number)) return;
    keptRef.current = d;
    void act(() => saveClassDesign(d, number));
  };
  const keepRef = useRef(keep);
  keepRef.current = keep;
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && keepRef.current();
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);
  const close = () => {
    if (busy) return;
    keep();
    onClose();
  };
  // Escape closes the small panel first.
  const dialog = useDialog(() => (bubble ? setBubble(null) : close()));

  const create = () => {
    if (!lesson.topic.trim()) {
      setBubble(null);
      topicRef.current?.focus();
      topicRef.current?.scrollIntoView({ block: 'nearest' });
      return;
    }
    setBusy(true);
    keep(nextClass(lesson.number || '1'));
    void onCreate(design, { number: lesson.number || '1', topic: lesson.topic.trim() }).finally(onClose);
  };

  // ---- Words ----
  const read = (f: Field): string => (f === 'title' ? name : f === 'topic' || f === 'number' ? lesson[f] : design[f]);
  const write = (f: Field, value: string) => {
    if (f === 'title') setPage(page.id, { title: value.trim() ? value : undefined }, `title ${page.id}`);
    else if (f === 'topic' || f === 'number') change((d) => ({ lesson: { ...d.lesson, [f]: f === 'number' ? digits(value) : value } }), f);
    else setDesign({ [f]: value }, f);
  };
  const field = (f: Field, extra?: ReactNode, props?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="class-field">
      <span>{FIELDS[f].label}</span>
      <input ref={f === 'topic' ? topicRef : undefined} className="text-input" value={read(f)} maxLength={FIELDS[f].max} inputMode={f === 'number' ? 'numeric' : undefined} onChange={(e) => write(f, e.target.value)} onBlur={() => (typing.current = '')} {...props} />
      {extra}
    </label>
  );

  // ---- Pictures ----
  const choose = (what: 'back' | 'photo' | 'logo', forPage?: string) => {
    wanted.current = { what, page: forPage };
    fileRef.current?.click();
  };
  const addPicture = async (file: File) => {
    const { what, page: forPage } = wanted.current;
    setBusy(true);
    try {
      const stored = await storeClassPicture(file, what, db);
      const { dark, ...picture } = stored;
      if (what === 'logo') setDesign({ logo: picture });
      else if (what === 'photo') setDesign({ photo: picture, first: 'photo' });
      else
        change((d) => ({
          design: { ...d.design, picture: { ...picture, dark }, ...(forPage ? { pages: d.design.pages.map((p) => (p.id === forPage ? { ...p, back: 'picture' } : p)) } : { back: 'picture' }) },
        }));
    } catch {
      tell('This picture could not be opened. Please choose a JPEG or PNG picture.');
    } finally {
      setBusy(false);
    }
  };
  const chooseBack = (value: ClassBack, forPage?: ClassPageDef) => {
    const current = forPage ? forPage.back : design.back;
    // My picture: asks for one the first time, and again when it is chosen already.
    if (value === 'picture' && (!design.picture || current === 'picture')) choose('back', forPage?.id);
    else if (forPage) setPage(forPage.id, { back: value });
    else setDesign({ back: value });
  };

  // ---- Pages ----
  const insert = (p: ClassPageDef, i: number) => change((d) => ({ design: { ...d.design, pages: [...d.design.pages.slice(0, i), p, ...d.design.pages.slice(i)] }, at: i }));
  const remove = () => {
    if (design.pages.length < 2) return;
    setBubble(null);
    change((d) => ({ design: { ...d.design, pages: d.design.pages.filter((p) => p.id !== page.id) }, at: Math.min(at, design.pages.length - 2) }));
    setRemoved(name);
  };
  const move = (from: number, to: number) =>
    change((d) => {
      const pages = [...d.design.pages];
      const [p] = pages.splice(from, 1);
      pages.splice(to, 0, p!);
      return { design: { ...d.design, pages }, at: to };
    });

  const openField = (role: string, el: Element) => {
    const f = FIELD_OF[role];
    if (!f) return;
    if (f === 'photo' || f === 'logo') choose(f);
    else setBubble({ what: f, near: el.getBoundingClientRect() });
  };
  /** Texts that can be tapped, as parts of the page. */
  const spots = [...classGuides(page, design), ...classPrint(page, design, lesson)].flatMap((s) => {
    const role = roleOf(s);
    return role && FIELD_OF[role] ? [{ role, box: strokeBounds(s) }] : [];
  });
  const cover = design.pages.find((p) => p.type === 'title');

  return (
    <div className="class-window" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="New video class" aria-busy={busy}>
      <header className="class-bar">
        <button className="header-icon" aria-label="Close" onClick={close}>
          <Icon name="close" size={22} />
        </button>
        <h2>New video class</h2>
        <button className="class-button" disabled={!past.length} aria-label="Undo" onClick={undo}>
          <Icon name="undo" size={20} />
          <span>Undo</span>
        </button>
        <button className="class-button soft" aria-label="Watch how it works" onClick={() => { setBubble(null); setWatching(true); }}>
          <Icon name="play" size={18} />
          <span>Watch how it works</span>
        </button>
        <button className="primary" disabled={busy} onClick={create}>
          {busy ? 'Please wait…' : 'Create class'}
        </button>
      </header>

      <div className="class-body">
        <div className="class-stage" ref={stageRef}>
          <div className="class-fit">
            <div className="class-tools">
              <span className="class-where" aria-live="polite">
                <b>{name}</b> · {at + 1} of {design.pages.length}
              </span>
              {!isFirst && (
                <button className="class-button" aria-label="Rename page" onClick={() => openField('title', stageRef.current!.querySelector('[data-role="title"]')!)}>
                  <Icon name="edit" size={18} />
                  <span>Rename</span>
                </button>
              )}
              <button className="class-button" aria-label="Background of this page" aria-expanded={bubble?.what === 'back'} onClick={(e) => setBubble(bubble?.what === 'back' ? null : { what: 'back', near: e.currentTarget.getBoundingClientRect() })}>
                <Icon name="image" size={18} />
                <span>Background</span>
              </button>
              {!isFirst && (
                <button className="class-button" aria-label="Copy page" onClick={() => { setBubble(null); insert({ ...page, id: crypto.randomUUID() }, at + 1); }}>
                  <Icon name="copy" size={18} />
                  <span>Copy</span>
                </button>
              )}
              <button className="class-button" aria-label="Remove page" disabled={design.pages.length < 2} onClick={remove}>
                <Icon name="trash" size={18} />
                <span>Remove</span>
              </button>
            </div>
            <div className="class-page">
              <ClassSheet page={page} design={design} lesson={lesson} step={step} />
              {spots.map(({ role, box }) => (
                <button
                  key={role}
                  data-role={role}
                  className={`class-spot${bubble?.what === FIELD_OF[role] ? ' on' : ''}`}
                  aria-label={`Change: ${FIELD_OF[role] === 'photo' ? 'photo' : FIELD_OF[role] === 'logo' ? 'logo' : FIELDS[FIELD_OF[role] as Field].label}`}
                  style={{ left: `${(box.x / CLASS_WIDTH) * 100}%`, top: `${(box.y / CLASS_HEIGHT) * 100}%`, width: `${(box.width / CLASS_WIDTH) * 100}%`, height: `${(box.height / CLASS_HEIGHT) * 100}%` }}
                  onClick={(e) => openField(role, e.currentTarget)}
                />
              ))}
            </div>
            <div className="class-below">
              <span>Tap a title or name on the page to change it.</span>
              <Switch label="Sample writing" on={step === 2} onChange={(on) => setStep(on ? 2 : 0)} />
            </div>
          </div>
          <div className="class-film">
            <PageStrip pages={design.pages} at={at} draw={(p) => <ClassSheet page={p} design={design} lesson={lesson} step={step} />} onSelect={select} onMove={move} onRemove={remove} />
            <button className="class-add" onClick={() => { setBubble(null); setAdding(true); }}>
              <i>
                <Icon name="plus" size={22} />
              </i>
              Add page
            </button>
          </div>
          {bubble && (
            <Bubble key={bubble.what} near={bubble.near} stage={stageRef} onClose={() => { typing.current = ''; setBubble(null); }}>
              {bubble.what === 'back' ? (
                <>
                  <b>Only on this page</b>
                  <Backs design={design} value={page.back ?? design.back} onChange={(v) => { setBubble(null); chooseBack(v, page); }} />
                  {page.back !== undefined && (
                    <button className="secondary" onClick={() => { setBubble(null); setPage(page.id, { back: undefined }); }}>
                      Same as the other pages
                    </button>
                  )}
                </>
              ) : (
                <>
                  <BubbleField label={FIELDS[bubble.what].label} max={FIELDS[bubble.what].max} number={bubble.what === 'number'} start={read(bubble.what)} onChange={(v) => write(bubble.what as Field, v)} />
                  <button className="primary" onClick={() => { typing.current = ''; setBubble(null); }}>
                    Done
                  </button>
                </>
              )}
            </Bubble>
          )}
        </div>

        <aside className="class-side">
          <section className="class-when">
            {field('topic', undefined, { placeholder: 'For example, Limits', onKeyDown: (e) => e.key === 'Enter' && create() })}
            {field('number')}
          </section>
          <section>
            <h3>Background</h3>
            <Backs design={design} value={design.back} onChange={(v) => chooseBack(v)} />
          </section>
          {cover && (
            <section>
              <h3>First page</h3>
              <div className="class-choices" role="group" aria-label="Design of the first page">
                {FIRST_PAGES.map((f) => (
                  <FirstChoice key={f.id} name={f.name} on={design.first === f.id} cover={cover} design={design} first={f.id} lesson={lesson} onClick={() => { setDesign({ first: f.id }); select(design.pages.indexOf(cover)); }} />
                ))}
              </div>
            </section>
          )}
          <details className="class-more">
            <summary>
              My channel
              <Icon name="chevronDown" size={18} />
            </summary>
            <div>
              {field('channel')}
              {field('course', undefined, { placeholder: 'For example, Calculus' })}
              {field('extra', undefined, { placeholder: 'Optional' })}
              <div className="class-pair">
                <button className="secondary" onClick={() => (design.logo ? setDesign({ logo: undefined }) : choose('logo'))}>
                  {design.logo ? 'Remove logo' : 'Add logo'}
                </button>
                <button className="secondary" onClick={() => (design.photo ? setDesign({ photo: undefined }) : choose('photo'))}>
                  {design.photo ? 'Remove photo' : 'Add photo'}
                </button>
              </div>
              <div className="class-field">
                <span>Colour</span>
                <div className="class-colors" role="group" aria-label="Channel colour">
                  {CLASS_ACCENTS.map((c) => (
                    <button key={c.value} aria-label={c.name} title={c.name} aria-pressed={design.accent === c.value} style={{ background: c.value }} onClick={() => setDesign({ accent: c.value })} />
                  ))}
                </div>
              </div>
              <Switch label="Leave room for my face" on={design.camera} onChange={(camera) => setDesign({ camera })} />
              <button className="secondary" onClick={() => change(() => ({ design: standardDesign(), at: 0 }))}>
                Back to the standard design
              </button>
            </div>
          </details>
        </aside>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void addPicture(file);
        }}
      />
      {removed && (
        <div className="class-toast" role="status">
          “{removed}” was removed.
          <button onClick={undo}>Undo</button>
        </div>
      )}
      {adding && (
        <Modal title="Add a page" onClose={() => setAdding(false)}>
          <div className="class-types">
            {CLASS_PAGES.filter((t) => t.type !== 'title' || !cover)
              .sort((a, b) => Number(b.type === 'example') - Number(a.type === 'example'))
              .map((t) => (
                <TypeChoice key={t.type} type={t} design={design} lesson={lesson} onClick={() => { setAdding(false); insert(newClassPage(t.type), t.type === 'title' ? 0 : at + 1); }} />
              ))}
          </div>
          <div className="modal-actions">
            <button onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </Modal>
      )}
      {watching && <Watch design={design} lesson={lesson} onClose={() => setWatching(false)} />}
    </div>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className="class-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      {label}
      <span className={`switch ${on ? 'on' : ''}`} />
    </button>
  );
}

/** The backgrounds, each with its name. */
function Backs({ design, value, onChange }: { design: ClassDesign; value: ClassBack; onChange: (v: ClassBack) => void }) {
  return (
    <div className="class-backs">
      {CLASS_BACKS.map((b) => (
        <button key={b.value} aria-pressed={value === b.value} onClick={() => onChange(b.value)}>
          <i style={{ background: b.value }} />
          {b.name}
        </button>
      ))}
      <button aria-pressed={value === 'picture'} onClick={() => onChange('picture')}>
        <i>{design.picture ? <ClassSheet page={BLANK} design={{ ...design, back: 'picture', camera: false, channel: '' }} lesson={NOTHING} step={0} /> : <Icon name="plus" size={20} />}</i>
        My picture
      </button>
    </div>
  );
}
const BLANK: ClassPageDef = { id: 'blank', type: 'empty', title: ' ' };
const NOTHING: ClassLesson = { number: '1', topic: ' ' };

function FirstChoice({ name, on, cover, design, first, lesson, onClick }: { name: string; on: boolean; cover: ClassPageDef; design: ClassDesign; first: ClassDesign['first']; lesson: ClassLesson; onClick: () => void }) {
  return (
    <button aria-pressed={on} onClick={onClick}>
      <ClassSheet page={cover} design={{ ...design, first }} lesson={lesson} step={0} />
      {name}
    </button>
  );
}

export function TypeChoice({ type, design, lesson, disabled, onClick }: { type: (typeof CLASS_PAGES)[number]; design: ClassDesign; lesson: ClassLesson; disabled?: boolean; onClick: () => void }) {
  // As the first of its kind, so that every picture has its sample writing.
  const [page] = useState(() => newClassPage(type.type));
  const shown = { ...design, camera: false, pages: [page, ...design.pages.filter((p) => p.type === 'example' && type.type !== 'example')] };
  return (
    <button disabled={disabled} onClick={onClick}>
      <ClassSheet page={type.type === 'example' ? { ...page, title: 'Example' } : page} design={shown} lesson={lesson} step={2} />
      <b>{type.name}</b>
      <small>{type.about}</small>
    </button>
  );
}

/** A small panel under what was tapped. */
function Bubble({ near, stage, onClose, children }: { near: DOMRect; stage: React.RefObject<HTMLElement>; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ opacity: 0, left: 0, top: 0 }) // not hidden: that would refuse the focus;
  useLayoutEffect(() => {
    const s = stage.current!.getBoundingClientRect();
    const width = ref.current!.offsetWidth;
    setPlace({ left: Math.max(0, Math.min(s.width - width, near.left - s.left)), top: near.bottom - s.top + 8 });
  }, [near, stage]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      // Another text or its own button: they say themselves what happens.
      if (!(e.target as Element).closest('.class-bubble, .class-spot, .class-tools')) closeRef.current();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, []);
  return (
    <div
      ref={ref}
      className="class-bubble"
      style={place}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' && !(e.key === 'Enter' && e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        e.stopPropagation(); // Escape closes this panel, not the window
        onClose();
      }}
    >
      {children}
    </div>
  );
}
/** Keeps what is typed as it is (an empty title is the standard one on the page, but stays empty here). */
function BubbleField({ label, max, number, start, onChange }: { label: string; max: number; number: boolean; start: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(start);
  // Before the next paint, still inside the tap: otherwise the iPad does not open its keyboard.
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  return (
    <label className="class-field">
      <b>{label}</b>
      <input
        ref={ref}
        className="text-input"
        value={value}
        maxLength={max}
        inputMode={number ? 'numeric' : undefined}
        onChange={(e) => {
          const v = number ? digits(e.target.value) : e.target.value;
          setValue(v);
          onChange(v);
        }}
      />
    </label>
  );
}

const GAP = 12;
/** The pages in a row. A mouse drags at once; a finger or the Pencil holds a moment first (moving earlier scrolls). */
function PageStrip({ pages, at, draw, onSelect, onMove, onRemove }: { pages: ClassPageDef[]; at: number; draw: (p: ClassPageDef) => ReactNode; onSelect: (i: number) => void; onMove: (from: number, to: number) => void; onRemove: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const moveRef = useRef(onMove);
  moveRef.current = onMove;
  const dragged = useRef(false);

  useLayoutEffect(() => {
    const strip = ref.current!;
    const el = strip.children[at] as HTMLElement | undefined;
    if (!el) return;
    const [left, right] = [el.offsetLeft, el.offsetLeft + el.offsetWidth];
    if (left < strip.scrollLeft) strip.scrollLeft = left - 20;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 20;
  }, [at, pages.length]);

  useEffect(() => {
    const strip = ref.current!;
    let drag: { el: HTMLElement; from: number; to: number; x0: number; x: number; scroll: number; width: number; mouse: boolean; on: boolean; wait: number; id: number } | null = null;
    const items = () => [...strip.children] as HTMLElement[];
    const follow = () => {
      if (!drag) return;
      const { el, from, width } = drag;
      const dx = drag.x - drag.x0 + strip.scrollLeft - drag.scroll;
      const to = Math.max(0, Math.min(items().length - 1, from + Math.round(dx / width)));
      drag.to = to;
      el.style.transform = `translateX(${dx}px)`;
      items().forEach((t, i) => {
        if (i !== from) t.style.transform = i > from && i <= to ? `translateX(${-width}px)` : i < from && i >= to ? `translateX(${width}px)` : '';
      });
    };
    const frame = () => {
      if (!drag?.on) return;
      const r = strip.getBoundingClientRect();
      if (drag.x > r.right - 40) strip.scrollLeft += 7;
      else if (drag.x < r.left + 40) strip.scrollLeft -= 7;
      follow();
      requestAnimationFrame(frame);
    };
    const lift = () => {
      if (!drag) return;
      drag.on = true;
      strip.classList.add('sorting');
      drag.el.classList.add('lift');
      requestAnimationFrame(frame);
    };
    const down = (e: PointerEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('.class-thumb');
      if (!el || e.button || drag) return;
      dragged.current = false;
      const from = items().indexOf(el);
      drag = { el, from, to: from, x0: e.clientX, x: e.clientX, scroll: strip.scrollLeft, width: el.offsetWidth + GAP, mouse: e.pointerType === 'mouse', on: false, wait: 0, id: e.pointerId };
      if (!drag.mouse) drag.wait = window.setTimeout(lift, 220);
    };
    const over = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.x = e.clientX;
      if (!drag.on && Math.abs(drag.x - drag.x0) > 6) {
        if (drag.mouse) lift();
        else {
          clearTimeout(drag.wait);
          drag = null;
        }
      }
      if (drag?.on) follow();
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { on, from, to, el, wait } = drag;
      clearTimeout(wait);
      drag = null;
      if (!on) return;
      dragged.current = true;
      window.setTimeout(() => (dragged.current = false), 50);
      strip.classList.remove('sorting');
      el.classList.remove('lift');
      for (const t of items()) t.style.transform = '';
      if (e.type === 'pointerup' && to !== from) moveRef.current(from, to);
    };
    const touch = (e: TouchEvent) => {
      if (drag?.on) e.preventDefault();
    };
    // The mouse wheel moves the row sideways, as it shows no scrollbar.
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const before = strip.scrollLeft;
      strip.scrollLeft += e.deltaMode ? e.deltaY * 30 : e.deltaY;
      if (strip.scrollLeft !== before) e.preventDefault();
    };
    strip.addEventListener('wheel', wheel, { passive: false });
    strip.addEventListener('pointerdown', down);
    strip.addEventListener('touchmove', touch, { passive: false });
    window.addEventListener('pointermove', over);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      if (drag) clearTimeout(drag.wait);
      drag = null;
      strip.removeEventListener('wheel', wheel);
      strip.removeEventListener('pointerdown', down);
      strip.removeEventListener('touchmove', touch);
      window.removeEventListener('pointermove', over);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  return (
    <div
      ref={ref}
      className="class-strip"
      role="group"
      aria-label="Pages. Drag a page to move it, or press Shift and an arrow key."
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const to = at + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
        if (e.key === 'Delete' || e.key === 'Backspace') onRemove();
        else if (to !== at && to >= 0 && to < pages.length) {
          e.preventDefault();
          if (e.shiftKey) onMove(at, to);
          else {
            onSelect(to);
            (ref.current!.children[to] as HTMLElement).focus({ preventScroll: true });
          }
        }
      }}
    >
      {pages.map((p, i) => (
        <button key={p.id} className="class-thumb" aria-current={i === at} onClick={() => !dragged.current && onSelect(i)}>
          {draw(p)}
          <span>{classPageName(p, pages)}</span>
        </button>
      ))}
    </div>
  );
}

interface Frame {
  page: ClassPageDef;
  step: ClassStep;
  text: string;
  tape?: boolean;
}
/** The class step by step: what is written before it, and what while teaching. */
function framesOf(pages: ClassPageDef[]): Frame[] {
  return pages.flatMap((page): Frame[] => {
    const one = (step: ClassStep, text: string, tape = true): Frame => ({ page, step, text, tape });
    if (page.type === 'title') return [one(0, 'Start recording. Say hello and name the topic.')];
    if (!hasSample(page, pages)) return [one(0, 'Free space: write or draw here while you talk.')];
    switch (page.type) {
      case 'goals':
        return [one(1, 'Before the class, you write the goals.'), one(2, 'While teaching, you tick them off.')];
      case 'concept':
        return [one(1, 'Before the class, you draw the diagram.'), one(2, 'While teaching, you explain it in writing.')];
      case 'turn':
        return [one(1, 'Before the class, you cover the answer with tape. Viewers pause the video and try it.'), one(2, 'Then you tap the tape to show the answer.', false)];
      case 'homework':
        return [one(1, 'Read out the questions to do at home.')];
      case 'summary':
        return [one(1, 'The end of the class.'), one(2, 'Write the main points once more, then stop recording.')];
      default:
        return [one(1, 'Before the class, you write only the question.'), one(2, 'While teaching, you write the solution.')];
    }
  });
}
function Watch({ design, lesson, onClose }: { design: ClassDesign; lesson: ClassLesson; onClose: () => void }) {
  const [frames] = useState(() => framesOf(design.pages));
  const [i, setI] = useState(0);
  const dialog = useDialog(onClose);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus({ preventScroll: true }), []);
  const f = frames[i]!;
  const last = i === frames.length - 1;
  const go = (d: number) => (last && d > 0 ? onClose() : setI(Math.max(0, i + d)));
  return (
    <div
      className="class-watch"
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="How a class works"
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') go(1);
        else if (e.key === 'ArrowLeft') go(-1);
      }}
    >
      <div className="class-watch-head">
        <span>
          {classPageName(f.page, design.pages)} · {design.pages.indexOf(f.page) + 1} of {design.pages.length}
        </span>
        <button onClick={onClose}>Close</button>
      </div>
      <div className="class-watch-page" onClick={() => go(1)}>
        <ClassSheet page={f.page} design={design} lesson={lesson} step={f.step} tape={f.tape} />
      </div>
      <div className="class-watch-foot">
        <button disabled={!i} onClick={() => go(-1)}>
          Back
        </button>
        <p aria-live="polite">{f.text}</p>
        <button ref={next} className="class-next" onClick={() => go(1)}>
          {last ? 'Finish' : 'Next'}
        </button>
      </div>
    </div>
  );
}
