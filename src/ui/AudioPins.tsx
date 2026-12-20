import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { isPin, makePin, onPage, PIN_SIZE } from '../ink/audioPins';
import { translateStroke, type Point } from '../ink/geometry';
import { Slider } from '../ink/Slider';
import { arePinsHidden, askAudio, formatDuration, getPlayback, getVoiceNote, isRecording, onRecordingChange, recordingNow, setPinsHidden } from '../ink/recording';
import { newId, type Page, type Recording, type Stroke } from '../model/types';
import { Modal } from './Dialogs';
import { Icon, type IconName } from './Icon';
import { MenuItem } from './Menu';
import { useSound } from './useSound';

/** The recordings this notebook has: only their pins are shown. */
export const Recordings = createContext<ReadonlyMap<string, Recording>>(new Map());

type Change = (pageId: string, added: Stroke[], removedIds: string[], together?: string) => void;
type Pin = Stroke & { pin: NonNullable<Stroke['pin']> };

const HOLD_MS = 480;
const DRAG_PX = 7;

/** The pins of a page. A tap plays, dragging moves the pin (also to another page), holding opens its menu. */
export function AudioPins({ page, hidden, scale, onChange }: { page: Page; hidden: ReadonlySet<string>; scale: number; onChange: Change }) {
  const known = useContext(Recordings);
  const pins = useMemo(() => page.strokes.filter(isPin), [page.strokes]);
  const playback = useSyncExternalStore(onRecordingChange, getPlayback);
  const making = useSyncExternalStore(onRecordingChange, recordingNow);
  const note = useSyncExternalStore(onRecordingChange, getVoiceNote);
  const off = useSyncExternalStore(onRecordingChange, arePinsHidden);
  const [menu, setMenu] = useState<{ pin: Pin; x: number; y: number } | null>(null);
  const [changing, setChanging] = useState<Pin | null>(null);
  /** The pin under the finger, on the screen. */
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const press = useRef({ timer: 0, id: -1, x: 0, y: 0, dx: 0, dy: 0, moved: false, used: false });
  const release = () => clearTimeout(press.current.timer);
  useEffect(() => release, []);
  // Easy to hit when the page is small, never larger than a finger needs.
  const size = Math.min(36, Math.max(22, PIN_SIZE * scale));
  const look = { width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2 };

  const drop = (pin: Pin, from: HTMLElement, x: number, y: number) => {
    const editor = from.closest('.editor');
    const target = document.elementsFromPoint(x, y).find((el) => el.classList.contains('ink-page') && editor?.contains(el)) as HTMLElement | undefined;
    const pageId = target?.closest<HTMLElement>('.page-slot')?.dataset.pageId;
    if (!target || !pageId) return; // let go beside the pages: it stays where it was
    const box = target.getBoundingClientRect();
    const k = box.width / Number(target.dataset.pageWidth);
    const at = onPage({ x: (x - box.left) / k, y: (y - box.top) / k }, { width: box.width / k, height: box.height / k });
    const moved = translateStroke(pin, at.x - pin.points[0]!, at.y - pin.points[1]!, newId());
    if (pageId === page.id) onChange(page.id, [moved], [pin.id]);
    else {
      const together = newId();
      onChange(pageId, [moved], [], together);
      onChange(page.id, [], [pin.id], together);
    }
  };

  const shown = off ? [] : pins.filter((s) => !hidden.has(s.id) && (known.has(s.pin.rec) || s.pin.rec === making));
  return (
    <>
      {shown.map((s) => {
        const on = playback?.pin === s.id;
        const length = known.get(s.pin.rec)?.durationMs ?? 0;
        return (
          <button
            key={s.id}
            className={`audio-pin${on ? ' on' : ''}${drag?.id === s.id ? ' away' : ''}`}
            style={{ ...look, left: s.points[0]! * scale, top: s.points[1]! * scale, ...(on && { '--played': `${Math.min(100, ((playback?.t ?? 0) / Math.max(1, length)) * 100)}%` }) }}
            aria-label={`${known.get(s.pin.rec)?.name ?? 'Recording'}, ${known.get(s.pin.rec)?.note ? formatDuration(length) : `from ${formatDuration(s.pin.t)}`}`}
            onPointerDown={(e) => {
              release();
              const b = e.currentTarget.getBoundingClientRect();
              const at = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
              const timer = window.setTimeout(() => {
                press.current.used = true;
                navigator.vibrate?.(10);
                setMenu({ pin: s, x: b.left - 10, y: b.bottom + 10 });
              }, HOLD_MS);
              press.current = { timer, id: e.pointerId, x: e.clientX, y: e.clientY, dx: at.x - e.clientX, dy: at.y - e.clientY, moved: false, used: e.button !== 0 };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* already lifted */
              }
            }}
            onPointerMove={(e) => {
              const p = press.current;
              if (p.id !== e.pointerId || (p.used && !p.moved)) return;
              if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_PX) return;
              release();
              p.used = true;
              if (s.locked) return;
              p.moved = true;
              setDrag({ id: s.id, x: e.clientX + p.dx, y: e.clientY + p.dy });
            }}
            onPointerUp={(e) => {
              const p = press.current;
              release();
              if (p.id === e.pointerId && p.moved) drop(s, e.currentTarget, e.clientX + p.dx, e.clientY + p.dy);
              p.id = -1;
              setDrag(null);
            }}
            onPointerCancel={() => {
              release();
              press.current.id = -1;
              setDrag(null);
            }}
            onClick={() => {
              if (press.current.used) press.current.used = false; // it was moved, or its menu is open
              else askAudio({ kind: 'play', rec: s.pin.rec, t: s.pin.t, pin: s.id });
            }}
          >
            <Icon name={on && playback?.playing ? 'pause' : 'play'} size={size * 0.5} filled={!(on && playback?.playing)} />
          </button>
        );
      })}
      {note?.pageId === page.id && (
        <div className="audio-pin making" style={{ ...look, left: note.x * scale, top: note.y * scale }}>
          <Icon name="mic" size={size * 0.55} />
        </div>
      )}
      {drag &&
        createPortal(
          <div className="audio-pin held" style={{ ...look, left: drag.x, top: drag.y }}>
            <Icon name="play" size={size * 0.5} filled />
          </div>,
          document.body,
        )}
      {menu && (
        <FloatingMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ['play', known.get(menu.pin.pin.rec)?.note ? 'Play from the start' : `Play from ${formatDuration(menu.pin.pin.t)}`, () => askAudio({ kind: 'play', rec: menu.pin.pin.rec, t: menu.pin.pin.t })],
            known.get(menu.pin.pin.rec)?.note
              ? ['mic', 'Record again', () => askAudio({ kind: 'note', note: { notebookId: page.notebookId, pageId: page.id, x: menu.pin.points[0]!, y: menu.pin.points[1]!, replaces: menu.pin.id } })]
              : ['clock', 'Change the moment', () => setChanging(menu.pin)],
            [
              'trash',
              'Delete pin',
              () => {
                onChange(page.id, [], [menu.pin.id]);
                if (known.get(menu.pin.pin.rec)?.note) askAudio({ kind: 'noteUnpinned' });
              },
            ],
          ]}
        />
      )}
      {changing && (
        <MomentDialog
          notebookId={page.notebookId}
          current={changing.pin}
          onSave={(moment) => onChange(page.id, [{ ...changing, id: newId(), pin: { rec: moment.rec, t: Math.round(moment.t) } }], [changing.id])}
          onClose={() => setChanging(null)}
        />
      )}
    </>
  );
}

/** What to put on a spot: opened by holding the page, from “+”, and for selected writing. */
export interface AudioSpot {
  at: Point;
  /** Where the menu opens (px on the screen). */
  x: number;
  y: number;
  /** The selected writing: it may know when it was written. */
  writing?: Stroke[];
}

export function AudioPlacer({ page, spot, scale, onChange, onClose }: { page: Page; spot: AudioSpot; scale: number; onChange: Change; onClose: () => void }) {
  const [choosing, setChoosing] = useState(false);
  const at = onPage(spot.at, page);
  if (choosing)
    return (
      <MomentDialog
        notebookId={page.notebookId}
        writing={spot.writing}
        onSave={(moment) => {
          setPinsHidden(false);
          onChange(page.id, [makePin(at, moment)], []);
          askAudio({ kind: 'placed' });
        }}
        onClose={onClose}
      />
    );
  return (
    <>
      <i className="audio-spot" style={{ left: at.x * scale, top: at.y * scale }} />
      <FloatingMenu
        x={spot.x}
        y={spot.y}
        onClose={onClose}
        items={[
          ['mic', 'Record a voice note', () => askAudio({ kind: 'note', note: { notebookId: page.notebookId, pageId: page.id, ...at } })],
          ['clock', 'From a recording', () => setChoosing(true), true],
        ]}
      />
    </>
  );
}

/** A menu at a point of the screen. An item marked true leaves closing to its action. */
function FloatingMenu(props: { x: number; y: number; items: [IconName, string, () => void, boolean?][]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && closeRef.current();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  const left = Math.max(12, Math.min(props.x, window.innerWidth - 262));
  const top = Math.max(12, Math.min(props.y, window.innerHeight - props.items.length * 46 - 30));
  return createPortal(
    <div ref={ref} className="dropdown audio-menu" role="menu" style={{ left, top }}>
      {props.items.map(([icon, label, run, stays]) => (
        <MenuItem
          key={label}
          icon={icon}
          label={label}
          danger={icon === 'trash'}
          onClick={() => {
            if (!stays) props.onClose();
            run();
          }}
        />
      ))}
    </div>,
    document.body,
  );
}

/** Ink is finished a little after the words it belongs to were spoken. */
const LEAD_MS = 3000;

/** Chooses a recording and a moment of it. */
function MomentDialog(props: {
  notebookId: string;
  current?: { rec: string; t: number };
  writing?: Stroke[];
  onSave: (moment: { rec: string; t: number }) => void;
  onClose: () => void;
}) {
  const notebook = useLiveQuery(() => db.items.get(props.notebookId), [props.notebookId]);
  const recordings = useMemo(() => (notebook?.kind === 'notebook' ? (notebook.recordings ?? []).filter((r) => !r.note).reverse() : []), [notebook]);
  const sound = useSound(recordings);
  const { rec, open, time, length, playing } = sound;
  const { current, writing } = props;
  /** When the first of the writing was written, in a recording that is still there. */
  const written = useMemo(
    () =>
      (writing ?? [])
        .flatMap((s) => (s.audio && recordings.some((r) => r.id === s.audio!.rec) ? [s.audio] : []))
        .sort((a, b) => a.t - b.t)[0],
    [writing, recordings],
  );
  // Opens at the moment it has now, or else when the writing was written.
  useEffect(() => {
    if (rec || !recordings.length) return;
    const at = current ?? (written && { rec: written.rec, t: Math.max(0, written.t - LEAD_MS) });
    open(recordings.find((r) => r.id === at?.rec) ?? recordings[0]!, (at?.t ?? 0) / 1000, false);
  }, [rec, recordings, current, written, open]);

  const skip = (by: number) => sound.seek(Math.max(0, Math.min(length, time + by)));
  return createPortal(
    <Modal title="Choose the moment" onClose={props.onClose}>
      {notebook && !recordings.length && (
        <p className="settings-hint">
          {isRecording()
            ? 'Please stop the recording first. To mark a moment while recording, use “Pin” beside the recording time.'
            : 'There are no recordings in this notebook yet. Open “Audio recordings” in the “…” menu to make one.'}
        </p>
      )}
      {recordings.length > 0 && (
        <div className="audio-choices" role="radiogroup" aria-label="Recording">
          {recordings.map((r) => (
            <button
              key={r.id}
              role="radio"
              aria-checked={rec?.id === r.id}
              className={rec?.id === r.id ? 'on' : ''}
              onClick={() => rec?.id !== r.id && open(r, written?.rec === r.id ? Math.max(0, written.t - LEAD_MS) / 1000 : 0, false)}
            >
              <span>{r.name}</span>
              <small>{formatDuration(r.durationMs)}</small>
            </button>
          ))}
        </div>
      )}
      {rec && sound.missing && <p className="settings-hint">This recording is still downloading from Google Drive.</p>}
      {rec && (
        <>
          <div className="audio-time">{formatDuration(time * 1000)}</div>
          <Slider
            value={time}
            min={0}
            max={Math.max(length, 0.1)}
            step={0.1}
            label="Position"
            valueText={formatDuration(time * 1000)}
            onInput={sound.setTime}
            onCommit={sound.seek}
          />
          <div className="audio-controls">
            <button onClick={() => skip(-5)} aria-label="Back 5 seconds">
              −5 s
            </button>
            <button className="play-button" aria-label={playing ? 'Pause' : 'Play'} disabled={sound.missing} onClick={sound.toggle}>
              <Icon name={playing ? 'pause' : 'play'} size={22} filled={!playing} />
            </button>
            <button onClick={() => skip(5)} aria-label="Forward 5 seconds">
              +5 s
            </button>
          </div>
          {written?.rec === rec.id && (
            <button className="audio-written" onClick={() => sound.seek(written.t / 1000)}>
              <Icon name="pen" size={17} /> Use the time it was written, {formatDuration(written.t)}
            </button>
          )}
        </>
      )}
      <div className="modal-actions">
        <span className="spacer" />
        <button onClick={props.onClose}>Cancel</button>
        {rec && (
          <button
            className="primary"
            onClick={() => {
              props.onClose();
              props.onSave({ rec: rec.id, t: time * 1000 });
            }}
          >
            {current ? 'Change to' : 'Place it at'} {formatDuration(time * 1000)}
          </button>
        )}
      </div>
    </Modal>,
    document.body,
  );
}
