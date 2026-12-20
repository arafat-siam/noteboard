import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { audioMarks, markSpot, type AudioMark } from '../ink/audioLinks';
import { strokeBounds } from '../ink/geometry';
import { Slider } from '../ink/Slider';
import { formatDuration, getPlayback, isRecording, onRecordingChange } from '../ink/recording';
import type { Stroke } from '../model/types';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { MenuItem } from './Menu';
import { useSound } from './useSound';

/** The recordings this notebook still has: only links to these show a mark. */
export const RecordingIds = createContext<ReadonlySet<string>>(new Set());

const HOLD_MS = 480;
/** A mark on the screen (px). */
const MARK = { width: 74, height: 30 };
/** On a page shown small (phone, half a screen). */
const SMALL_MARK = { width: 54, height: 22 };
const SMALL_BELOW = 0.6;
type MarkAction = 'play' | 'change' | 'remove';

/** The marks beside writing that is linked to a recording: a tap plays, holding one opens its menu. */
export function AudioMarks(props: {
  strokes: Stroke[];
  hidden: ReadonlySet<string>;
  scale: number;
  pageWidth: number;
  onAction: (mark: AudioMark, action: MarkAction) => void;
}) {
  const { scale } = props;
  const known = useContext(RecordingIds);
  const marks = useMemo(() => {
    const found = audioMarks(props.strokes).filter((m) => known.has(m.link.rec));
    const shown = scale < SMALL_BELOW ? SMALL_MARK : MARK;
    const size = { width: shown.width / scale, height: shown.height / scale };
    return found.map((mark) => {
      const { bounds: b } = mark;
      // Only ink close enough to be covered (a printed layout is not writing).
      const near = { x: b.x - size.width * 1.5, y: b.y - size.height * 2, right: b.x + b.width + size.width * 1.5, bottom: b.y + b.height + size.height * 2 };
      const others = props.strokes
        .filter((s) => !s.locked && s.audioLink?.id !== mark.link.id && s.points[1]! > near.y - 300 && s.points[1]! < near.bottom + 300)
        .map(strokeBounds)
        .filter((o) => o.x < near.right && o.x + o.width > near.x && o.y < near.bottom && o.y + o.height > near.y);
      return { ...mark, spot: markSpot(mark, others, size, props.pageWidth, 8 / scale) };
    });
  }, [props.strokes, props.pageWidth, known, scale]);
  const playing = useSyncExternalStore(onRecordingChange, () => getPlayback()?.link ?? null);
  const [menu, setMenu] = useState<{ mark: AudioMark; x: number; y: number } | null>(null);
  const hold = useRef({ timer: 0, x: 0, y: 0, held: false });
  const release = () => clearTimeout(hold.current.timer);
  useEffect(() => release, []);
  return (
    <>
      {marks.map((mark) => {
        if (mark.strokes.some((s) => props.hidden.has(s.id))) return null;
        const { bounds: b, link } = mark;
        const on = playing === link.id;
        return (
          <div key={link.id}>
            {on && (
              <div
                className="audio-lit"
                style={{ left: b.x * scale - 6, top: b.y * scale - 4, width: b.width * scale + 12, height: b.height * scale + 8 }}
              />
            )}
            <button
              className={`audio-mark${on ? ' on' : ''}${scale < SMALL_BELOW ? ' small' : ''}`}
              style={{ left: mark.spot.x * scale, top: mark.spot.y * scale }}
              aria-label={`Play the recording from ${formatDuration(link.t)}`}
              onPointerDown={(e) => {
                release();
                const box = e.currentTarget.getBoundingClientRect();
                const timer = window.setTimeout(() => {
                  hold.current.held = true;
                  navigator.vibrate?.(10);
                  setMenu({ mark, x: box.left, y: box.bottom + 8 });
                }, HOLD_MS);
                hold.current = { timer, x: e.clientX, y: e.clientY, held: false };
              }}
              onPointerMove={(e) => Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10 && release()}
              onPointerUp={release}
              onPointerCancel={release}
              onPointerLeave={release}
              onClick={() => {
                if (hold.current.held) hold.current.held = false; // the menu is open
                else props.onAction(mark, 'play');
              }}
            >
              <Icon name="play" size={scale < SMALL_BELOW ? 10 : 13} filled />
              {formatDuration(link.t)}
            </button>
          </div>
        );
      })}
      {menu && (
        <MarkMenu
          x={menu.x}
          y={menu.y}
          time={formatDuration(menu.mark.link.t)}
          onClose={() => setMenu(null)}
          onAction={(action) => {
            setMenu(null);
            props.onAction(menu.mark, action);
          }}
        />
      )}
    </>
  );
}

function MarkMenu(props: { x: number; y: number; time: string; onClose: () => void; onAction: (action: MarkAction) => void }) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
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
  const top = Math.max(12, Math.min(props.y, window.innerHeight - 170));
  return createPortal(
    <div ref={ref} className="dropdown audio-menu" role="menu" style={{ left, top }}>
      <MenuItem icon="play" label={`Play from ${props.time}`} onClick={() => props.onAction('play')} />
      <MenuItem icon="clock" label="Change the moment" onClick={() => props.onAction('change')} />
      <MenuItem icon="trash" label="Remove audio link" danger onClick={() => props.onAction('remove')} />
    </div>,
    document.body,
  );
}

/** Ink is finished a little after the words it belongs to were spoken. */
const LEAD_MS = 3000;

/** Chooses the recording and the moment for the writing that was selected. */
export function AudioLinkDialog(props: {
  notebookId: string;
  strokes: Stroke[];
  onSave: (moment: { rec: string; t: number } | null) => void;
  onClose: () => void;
}) {
  const notebook = useLiveQuery(() => db.items.get(props.notebookId), [props.notebookId]);
  const recordings = useMemo(() => (notebook?.kind === 'notebook' ? (notebook.recordings ?? []).slice().reverse() : []), [notebook]);
  const sound = useSound(recordings);
  const { rec, open, time, length, playing } = sound;
  const link = props.strokes.find((s) => s.audioLink && recordings.some((r) => r.id === s.audioLink!.rec))?.audioLink;
  /** When the first of it was written, in a recording that is still there. */
  const written = useMemo(
    () =>
      props.strokes
        .flatMap((s) => (s.audio && recordings.some((r) => r.id === s.audio!.rec) ? [s.audio] : []))
        .sort((a, b) => a.t - b.t)[0],
    [props.strokes, recordings],
  );
  // Opens at the moment it is linked to, or else when it was written.
  useEffect(() => {
    if (rec || !recordings.length) return;
    const at = link ?? (written && { rec: written.rec, t: Math.max(0, written.t - LEAD_MS) });
    open(recordings.find((r) => r.id === at?.rec) ?? recordings[0]!, (at?.t ?? 0) / 1000, false);
  }, [rec, recordings, link, written, open]);

  const skip = (by: number) => sound.seek(Math.max(0, Math.min(length, time + by)));
  return createPortal(
    <Modal title="Link audio" onClose={props.onClose}>
      {notebook && !recordings.length && (
        <p className="settings-hint">
          {isRecording()
            ? 'Please stop the recording first. Then this writing can be linked to it.'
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
        {link && (
          <button
            className="danger-text link"
            onClick={() => {
              props.onClose();
              props.onSave(null);
            }}
          >
            Remove link
          </button>
        )}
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
            Link at {formatDuration(time * 1000)}
          </button>
        )}
      </div>
    </Modal>,
    document.body,
  );
}
