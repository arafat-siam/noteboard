import { askConfirm, askText } from './ask';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { adoptRecordings, convertLinks, pagesWithLinks, pinsOn, removePins } from '../db/audioPins';
import { db, type StoredStroke } from '../db/db';
import { addRecording, deleteRecording, renameRecording } from '../db/library';
import { dropParts, savePart } from '../db/recordingParts';
import { saveErrorText } from '../db/unsaved';
import { makePin } from '../ink/audioPins';
import {
  AUDIO_REQUEST,
  formatDuration,
  getAudioPlacing,
  isRecording,
  audioStamp,
  onRecordingChange,
  recorderMime,
  setAudioPlacing,
  setPinsHidden,
  setPlayback,
  startRecordingSession,
  stopRecordingSession,
  type AudioRequest,
  type VoiceNote,
} from '../ink/recording';
import type { Notebook, Recording, Stroke } from '../model/types';
import { sync } from '../sync/instance';
import { Player } from './AudioPlayer';
import { Icon } from './Icon';
import { useSound } from './useSound';

/**
 * The recordings panel (opened from the "…" menu) and, while recording, a red button with the time.
 * Always mounted, so a recording keeps going when the panel is closed, and so does the player: it
 * is then a small bar at the bottom, as when listening from a pin. Also makes the voice notes.
 */
export function RecordingsButton({
  notebook,
  host,
  open,
  onOpenChange,
  isActive,
  onNotice,
  onShow,
  onChange,
}: {
  notebook: Notebook;
  /** Where the panel goes: this side of the screen (in the button row it would take the row's size). */
  host: HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** This side of the screen is the one in use. */
  isActive: () => boolean;
  onNotice: (text: string) => void;
  /** Scrolls to a spot (page units from the top of the page). */
  onShow: (pageId: string, y: number) => void;
  /** Changes a page, as a step that can be undone. */
  onChange: (pageId: string, added: Stroke[], removedIds: string[]) => void;
}) {
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const recorder = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[]; started: number; discard?: boolean } | null>(null);
  /** The spot a voice note is being made for. */
  const [note, setNote] = useState<VoiceNote | null>(null);
  const [error, setError] = useState('');
  const recordings = notebook.recordings ?? [];
  const sound = useSound(recordings);
  const { rec: playing, time, close } = sound;
  const playingId = playing?.id;
  /** The pin it was started from. */
  const [from, setFrom] = useState<string | undefined>();
  const allPins = useLiveQuery(() => pinsOn(db, notebook.pageIds), [notebook.pageIds]);
  const pinsOf = (id: string | undefined) => (allPins ?? []).filter((s) => s.pin!.rec === id).sort((a, b) => a.pin!.t - b.pin!.t);
  const pins = pinsOf(playingId);
  const placing = useSyncExternalStore(onRecordingChange, getAudioPlacing);
  const asked = !!placing && !!host && placing.host === host;

  /** The pin being played: the last one before this moment. */
  const passed = pins.filter((s) => s.pin!.t <= time * 1000 + 50).at(-1);
  const started = pins.find((s) => s.id === from);
  const current = (passed && passed.pin!.t !== started?.pin!.t ? passed : passed && started)?.id;

  // Links made before there were pins become pins.
  const old = useLiveQuery(() => pagesWithLinks(db, notebook.pageIds), [notebook.pageIds]);
  useEffect(() => {
    if (old?.length) void convertLinks(db, old).then(() => sync.syncSoon());
  }, [old]);
  // Pins that came from another notebook bring their recording.
  const unknown = [...new Set((allPins ?? []).map((s) => s.pin!.rec))].filter((id) => !recordings.some((r) => r.id === id)).join('|');
  useEffect(() => {
    if (unknown) void adoptRecordings(db, notebook.id, unknown.split('|')).then((added) => added && sync.syncSoon());
  }, [unknown, notebook.id]);

  // The pages show what was written up to this moment, and which pin is playing.
  // (Not while a place is being chosen: all of the page must be easy to see.)
  useEffect(() => {
    if (playingId) setPlayback(asked ? null : { rec: playingId, t: time * 1000, pin: current, playing: sound.playing });
  }, [playingId, time, current, asked, sound.playing]);
  useEffect(() => (playingId ? () => setPlayback(null) : undefined), [playingId]);
  // Deleted, here or on another device.
  const gone = !!playingId && !recordings.some((r) => r.id === playingId);
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  const play = (id: string, t: number, pin?: string) => {
    if (pin && pin === current && !sound.missing) {
      sound.toggle();
      return;
    }
    if (recordingSince !== null) onNotice('Please stop the recording first.');
    const rec = recordings.find((r) => r.id === id);
    if (!rec || recordingSince !== null) return;
    setFrom(pin);
    sound.open(rec, t / 1000);
  };
  const onRequest = (request: AudioRequest) => {
    if (request.kind === 'play') play(request.rec, request.t, request.pin);
    else if (request.kind === 'note') void start(request.note);
    else if (request.kind === 'noteUnpinned') onNotice('Pin deleted. The voice note is still in the Audio list.');
    else onNotice(recordingSince === null ? 'Pin placed. Drag it to move it.' : 'Pin placed. The recording goes on.');
  };
  const requestRef = useRef(onRequest);
  requestRef.current = onRequest;
  useEffect(() => {
    const listen = (e: Event) => {
      if (isActive()) requestRef.current((e as CustomEvent<AudioRequest>).detail);
    };
    window.addEventListener(AUDIO_REQUEST, listen);
    return () => window.removeEventListener(AUDIO_REQUEST, listen);
  }, [isActive]);

  const setOpen = (next: boolean) => {
    if (!next && !sound.playing) close();
    onOpenChange(next);
  };
  /** The next tap on a page puts a pin for this moment there. */
  const place = (rec: string, t: number) => {
    if (sound.playing) sound.toggle();
    onOpenChange(false);
    setAudioPlacing({ notebookId: notebook.id, host, moment: { rec, t: Math.round(t) } });
  };
  useEffect(() => {
    if (!asked) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAudioPlacing(null);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (getAudioPlacing()?.host === host) setAudioPlacing(null); // the notebook is closed
    };
  }, [asked, host]);

  useEffect(() => {
    if (recordingSince === null) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [recordingSince]);

  const stop = () => {
    if (recorder.current && recorder.current.rec.state !== 'inactive') recorder.current.rec.stop();
  };
  // Leaving the notebook ends (and saves) a recording in progress.
  useEffect(() => () => stop(), []);

  const start = async (spot?: VoiceNote) => {
    const fail = (text: string) => (spot ? onNotice(text) : setError(text));
    setError('');
    if (isRecording()) {
      fail('A recording is already running. Please stop it first.');
      return;
    }
    close();
    const mime = recorderMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      fail('Recording is not supported in this browser.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      fail('Noteboard needs microphone access. Allow it in the prompt, or in Settings > Safari > Microphone.');
      return;
    }
    const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 });
    const chunks: Blob[] = [];
    const started = Date.now();
    const id = crypto.randomUUID();
    // Saved every few seconds, so that it survives when iPadOS closes the app. Hidden notes are
    // the exception: nothing readable of them may be written to the device.
    const library = db;
    const keep = !library.inMemory;
    let saved = 0;
    let n = 0;
    const savePending = () => {
      if (!keep || saved >= chunks.length) return;
      const data = new Blob(chunks.slice(saved));
      saved = chunks.length;
      void savePart(library, { rec: id, n: n++, notebookId: notebook.id, mime: mime.split(';')[0]!, startedAt: started, at: Date.now(), ...(spot ? { note: true } : {}), data }).catch(() => undefined);
    };
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      chunks.push(e.data);
      if (chunks.length - saved >= 5) savePending();
    };
    const finished = () => (keep ? dropParts(library, id).catch(() => undefined) : undefined);
    const failed = (error: unknown) => onNotice(`The recording could not be saved yet. ${keep ? 'Noteboard tries again at the next launch.' : ''} ${saveErrorText(error)}`);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      stopRecordingSession();
      setRecordingSince(null);
      setNote(null);
      const discard = recorder.current?.discard;
      recorder.current = null;
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      if (!blob.size || discard) return void finished();
      savePending();
      if (spot) {
        const replaced = spot.replaces ? [spot.replaces] : [];
        void addRecording(library, notebook.id, blob, Date.now() - started, 'Voice note', id, true).then(() => {
          void finished();
          onChange(spot.pageId, [makePin(spot, { rec: id, t: 0 })], replaced);
          onNotice('Voice note saved. Drag the pin to move it.');
        }, failed);
        return;
      }
      const name = `Recording ${new Date(started).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
      // The ink was stamped with this session id; the saved recording gets the same id.
      void addRecording(library, notebook.id, blob, Date.now() - started, name, id).then(() => {
        void finished();
        sync.syncSoon();
      }, failed);
    };
    rec.start(1000);
    recorder.current = { rec, stream, chunks, started };
    startRecordingSession(id, notebook.id, spot);
    if (spot) {
      setPinsHidden(false);
      setNote(spot);
    }
    setRecordingSince(started);
    setNow(Date.now());
  };

  const row = (r: Recording) => {
    const mine = pinsOf(r.id);
    const active = playingId === r.id;
    return (
      <RecordingRow
        key={r.id}
        notebook={notebook}
        recording={r}
        active={active}
        about={mine.length ? (r.note ? `page ${notebook.pageIds.indexOf(mine[0]!.pageId) + 1}` : `${mine.length} ${mine.length === 1 ? 'pin' : 'pins'}`) : r.note && allPins ? 'not on a page' : ''}
        onActivate={() => {
          setFrom(undefined);
          if (active) close();
          else if (recordingSince !== null) onNotice('Please stop the recording first.');
          else sound.open(r, 0, false);
        }}
      >
        {active && (
          <>
            <Player sound={sound} pins={mine} speeds />
            <button className="link-moment" onClick={() => place(r.id, r.note ? 0 : time * 1000)}>
              <Icon name="pin" size={18} /> {r.note ? 'Place a pin' : `Place a pin at ${formatDuration(time * 1000)}`}
            </button>
            <PinList
              pins={mine}
              pageIds={notebook.pageIds}
              onPick={(s) => {
                setPinsHidden(false);
                onShow(s.pageId, s.points[1]!);
                play(r.id, s.pin!.t, s.id);
              }}
            />
          </>
        )}
      </RecordingRow>
    );
  };
  const lectures = recordings.filter((r) => !r.note).reverse();
  const notes = recordings.filter((r) => r.note).reverse();

  return (
    <>
      {recordingSince !== null && !note && (
        <div className="recording-group">
        <button className="top-pill recording-pill" aria-label="Recording (open to stop)" onClick={() => setOpen(!open)}>
          <Icon name="mic" size={20} />
          <span className="rec-time">{formatDuration(now - recordingSince)}</span>
        </button>
        <button
          className="top-pill pin-now"
          aria-label="Pin this moment on the page"
          onClick={() => {
            const stamp = audioStamp(notebook.id);
            if (stamp) place(stamp.rec, stamp.t);
          }}
        >
          <Icon name="pin" size={18} />
          Pin
        </button>
        </div>
      )}
      {open && host && createPortal(
        <div className="recordings-panel" role="dialog" aria-label="Audio recordings">
          <div className="recordings-head">
            <strong>Audio</strong>
            <button className="icon-button" aria-label="Close" onClick={() => setOpen(false)}>
              <Icon name="close" size={18} />
            </button>
          </div>
          {recordingSince !== null ? (
            <button className="record-button stop" onClick={stop}>
              <Icon name="stop" size={18} filled /> Stop · {formatDuration(now - recordingSince)}
            </button>
          ) : (
            <button className="record-button" onClick={() => void start()}>
              <span className="record-dot" /> Record
            </button>
          )}
          <p className="settings-hint">
            What you write while recording is linked to the audio. “Pin” beside the recording time marks a moment on the page. Keep Noteboard open: the iPad stops recording when you switch
            apps or lock the screen.
          </p>
          {error && <p className="form-error">{error}</p>}
          <div className="recordings-list">
            {lectures.map(row)}
            {notes.length > 0 && <div className="recordings-label">Voice notes</div>}
            {notes.map(row)}
            {!recordings.length && <p className="muted recordings-empty">No recordings in this notebook yet.</p>}
          </div>
        </div>,
        host,
      )}
      {playing && !open && !asked && !note && host && createPortal(
        <div className="audio-mini" role="group" aria-label="Player">
          <span className="audio-mini-name">{playing.name}</span>
          <Player sound={sound} pins={pins} />
          <button className="icon-button" aria-label="Close player" onClick={close}>
            <Icon name="close" size={18} />
          </button>
        </div>,
        host,
      )}
      {note && recordingSince !== null && host && createPortal(
        <div className="audio-mini making" role="group" aria-label="Voice note">
          <span className="record-dot" />
          <span className="audio-mini-text">
            Voice note <span className="player-time">{formatDuration(now - recordingSince)}</span>
          </span>
          <button
            onClick={() => {
              if (recorder.current) recorder.current.discard = true;
              stop();
            }}
          >
            Cancel
          </button>
          <button className="primary" onClick={stop}>
            Done
          </button>
        </div>,
        host,
      )}
      {asked && host && createPortal(
        <div className="audio-pick" role="status">
          <span>Tap the place for {placing.moment ? (recordings.find((r) => r.id === placing.moment!.rec)?.note ? 'the voice note' : formatDuration(placing.moment.t)) : 'the audio'}</span>
          <button onClick={() => setAudioPlacing(null)}>Cancel</button>
        </div>,
        host,
      )}
    </>
  );
}

/** The pins of a recording, in its order. */
function PinList(props: { pins: StoredStroke[]; pageIds: string[]; onPick: (pin: StoredStroke) => void }) {
  if (!props.pins.length) return null;
  return (
    <div className="moments">
      {props.pins.map((s) => (
        <button key={s.id} onClick={() => props.onPick(s)}>
          <Icon name="pin" size={17} />
          <b>{formatDuration(s.pin!.t)}</b>
          <small>Page {props.pageIds.indexOf(s.pageId) + 1}</small>
        </button>
      ))}
    </div>
  );
}

function RecordingRow(props: { notebook: Notebook; recording: Recording; active: boolean; about: string; onActivate: () => void; children?: ReactNode }) {
  const { recording: r } = props;
  return (
    <div className={`recording-row${props.active ? ' active' : ''}`}>
      <div className="recording-info" onClick={props.onActivate} role="button" tabIndex={0}>
        <span className="recording-name">{r.name}</span>
        <span className="muted">
          {formatDuration(r.durationMs)}
          {props.about && `, ${props.about}`}
        </span>
      </div>
      <div className="recording-actions">
        <button className="icon-button" aria-label={props.active ? 'Close player' : 'Play'} onClick={props.onActivate}>
          <Icon name={props.active ? 'close' : 'play'} size={18} />
        </button>
        <button
          className="icon-button"
          aria-label="Rename"
          onClick={() => {
            void askText('Recording name', r.name, 'Rename').then((name) => {
                  if (name) void renameRecording(db, props.notebook.id, r.id, name).then(() => sync.syncSoon());
                });
          }}
        >
          <Icon name="pen" size={18} />
        </button>
        <button
          className="icon-button danger-text"
          aria-label="Delete recording"
          onClick={() => {
            void askConfirm(`Delete “${r.name}”?`, { text: 'Your writing is kept. Only the audio and its pins are removed.', action: 'Delete', danger: true }).then((yes) => {
              if (!yes) return;
              void deleteRecording(db, props.notebook.id, r.id)
                .then(() => removePins(db, props.notebook.pageIds, r.id))
                .then(() => sync.syncSoon());
            });
          }}
        >
          <Icon name="trash" size={18} />
        </button>
      </div>
      {props.children}
    </div>
  );
}

