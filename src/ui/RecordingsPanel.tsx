import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { addRecording, deleteRecording, renameRecording } from '../db/library';
import {
  formatDuration,
  getAudioPick,
  isRecording,
  onRecordingChange,
  PLAY_RECORDING,
  recorderMime,
  setAudioPick,
  setPlayback,
  startRecordingSession,
  stopRecordingSession,
} from '../ink/recording';
import type { Notebook, Recording } from '../model/types';
import { sync } from '../sync/instance';
import { InkShot, momentsOf, Player } from './AudioPlayer';
import { Icon } from './Icon';
import { useSound } from './useSound';

/**
 * The recordings panel (opened from the "…" menu) and, while recording, a red button with the time.
 * Always mounted, so a recording keeps going when the panel is closed, and so does the player: it
 * is then a small bar at the bottom, as when listening from linked writing.
 */
export function RecordingsButton({
  notebook,
  host,
  open,
  onOpenChange,
  isActive,
  onNotice,
  onShow,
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
}) {
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const recorder = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[]; started: number } | null>(null);
  const [error, setError] = useState('');
  const recordings = notebook.recordings ?? [];
  const sound = useSound(recordings);
  const { rec: playing, time, close } = sound;
  const playingId = playing?.id;
  /** The link it was started from. */
  const [link, setLink] = useState<string | undefined>();
  const moments = useLiveQuery(() => (playingId ? momentsOf(playingId, notebook.pageIds) : []), [playingId, notebook.pageIds]) ?? [];
  const links = useLiveQuery(async () => {
    const counts = new Map<string, number>();
    if (open) for (const r of notebook.recordings ?? []) counts.set(r.id, (await momentsOf(r.id, notebook.pageIds)).length);
    return counts;
  }, [open, notebook.recordings, notebook.pageIds]);
  const pick = useSyncExternalStore(onRecordingChange, getAudioPick);
  /** The player that asked for a piece of writing to be tapped (the notebook may be open twice). */
  const [asked, setAsked] = useState(false);
  const picking = asked && pick;

  /** The linked writing being played: the last one before this moment. */
  const passed = moments.filter((m) => m.mark.link.t <= time * 1000 + 50).at(-1)?.mark.link;
  const started = moments.find((m) => m.mark.link.id === link)?.mark.link;
  const current = !moments.length ? link : passed && passed.t !== started?.t ? passed.id : started && passed ? started.id : undefined;

  // The pages show what was written up to this moment, and which link is playing.
  // (Not while writing is being chosen: all of it must be easy to see.)
  useEffect(() => {
    if (playingId) setPlayback(asked ? null : { rec: playingId, t: time * 1000, link: current });
  }, [playingId, time, current, asked]);
  useEffect(() => (playingId ? () => setPlayback(null) : undefined), [playingId]);
  // Deleted, here or on another device.
  const gone = !!playingId && !recordings.some((r) => r.id === playingId);
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  const play = (id: string, t: number, from?: string) => {
    const rec = recordings.find((r) => r.id === id);
    if (recordingSince !== null) onNotice('Please stop the recording first.');
    if (!rec || recordingSince !== null) return;
    setLink(from);
    sound.open(rec, t / 1000);
  };
  const playRef = useRef(play);
  playRef.current = play;
  useEffect(() => {
    const onPlay = (e: Event) => {
      const { rec, t, link: from } = (e as CustomEvent<{ rec: string; t: number; link?: string }>).detail;
      if (isActive()) playRef.current(rec, t, from);
    };
    window.addEventListener(PLAY_RECORDING, onPlay);
    return () => window.removeEventListener(PLAY_RECORDING, onPlay);
  }, [isActive]);

  const setOpen = (next: boolean) => {
    if (!next && !sound.playing) close();
    onOpenChange(next);
  };
  const endPick = () => {
    setAudioPick(null);
    setAsked(false);
    onOpenChange(true);
  };
  const startPick = () => {
    if (!playingId) return;
    if (sound.playing) sound.toggle();
    const t = Math.round(time * 1000);
    onOpenChange(false);
    setAsked(true);
    setAudioPick({
      notebookId: notebook.id,
      rec: playingId,
      t,
      done: () => {
        endPick();
        onNotice(`Linked at ${formatDuration(t)}`);
      },
    });
  };
  useEffect(() => {
    if (!asked) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && endPick();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      setAudioPick(null); // also when the notebook is closed
    };
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const start = async () => {
    setError('');
    if (isRecording()) {
      setError('A recording is already running on the other side. Stop it first.');
      return;
    }
    close();
    const mime = recorderMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError('Recording is not supported in this browser.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setError('Noteboard needs microphone access. Allow it in the prompt, or in Settings > Safari > Microphone.');
      return;
    }
    const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 });
    const chunks: Blob[] = [];
    const started = Date.now();
    const id = crypto.randomUUID();
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      stopRecordingSession();
      setRecordingSince(null);
      recorder.current = null;
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      if (!blob.size) return;
      const name = `Recording ${new Date(started).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
      // The ink was stamped with this session id; the saved recording gets the same id.
      void addRecording(db, notebook.id, blob, Date.now() - started, name, id).then(() => sync.syncSoon());
    };
    rec.start(1000);
    recorder.current = { rec, stream, chunks, started };
    startRecordingSession(id, notebook.id);
    setRecordingSince(started);
    setNow(Date.now());
  };

  return (
    <>
      {recordingSince !== null && (
        <button className="top-pill recording-pill" aria-label="Recording (open to stop)" onClick={() => setOpen(!open)}>
          <Icon name="mic" size={20} />
          <span className="rec-time">{formatDuration(now - recordingSince)}</span>
        </button>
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
            What you write while recording is linked to the audio. Keep Noteboard open: the iPad stops recording when you switch
            apps or lock the screen.
          </p>
          {error && <p className="form-error">{error}</p>}
          <div className="recordings-list">
            {recordings
              .slice()
              .reverse()
              .map((r) => (
                <RecordingRow
                  key={r.id}
                  notebookId={notebook.id}
                  recording={r}
                  active={playingId === r.id}
                  links={links?.get(r.id)}
                  onActivate={() => {
                    setLink(undefined);
                    if (playingId === r.id) close();
                    else if (recordingSince !== null) onNotice('Please stop the recording first.');
                    else sound.open(r, 0, false);
                  }}
                >
                  {playingId === r.id && (
                    <>
                      <Player sound={sound} moments={moments} speeds />
                      <button className="link-moment" onClick={startPick}>
                        <Icon name="link" size={18} /> Link to writing at {formatDuration(time * 1000)}
                      </button>
                      {moments.length > 0 && (
                        <div className="moments">
                          {moments.map(({ pageId, mark }) => (
                            <button
                              key={mark.link.id}
                              aria-label={`Play from ${formatDuration(mark.link.t)}, page ${notebook.pageIds.indexOf(pageId) + 1}`}
                              onClick={() => {
                                onShow(pageId, mark.bounds.y);
                                play(r.id, mark.link.t, mark.link.id);
                              }}
                            >
                              <b>{formatDuration(mark.link.t)}</b>
                              <InkShot mark={mark} />
                              <small>Page {notebook.pageIds.indexOf(pageId) + 1}</small>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </RecordingRow>
              ))}
            {!recordings.length && <p className="muted recordings-empty">No recordings in this notebook yet.</p>}
          </div>
        </div>,
        host,
      )}
      {playing && !open && !picking && host && createPortal(
        <div className="audio-mini" role="group" aria-label="Player">
          <Player sound={sound} moments={moments} />
          <button className="icon-button" aria-label="Close player" onClick={close}>
            <Icon name="close" size={18} />
          </button>
        </div>,
        host,
      )}
      {picking && host && createPortal(
        <div className="audio-pick" role="status">
          <span>Tap the writing that belongs to {formatDuration(picking.t)}</span>
          <button onClick={endPick}>Cancel</button>
        </div>,
        host,
      )}
    </>
  );
}

function RecordingRow(props: { notebookId: string; recording: Recording; active: boolean; links?: number; onActivate: () => void; children?: ReactNode }) {
  const { recording: r } = props;
  return (
    <div className={`recording-row${props.active ? ' active' : ''}`}>
      <div className="recording-info" onClick={props.onActivate} role="button" tabIndex={0}>
        <span className="recording-name">{r.name}</span>
        <span className="muted">
          {formatDuration(r.durationMs)}
          {!!props.links && `, ${props.links} ${props.links === 1 ? 'link' : 'links'}`}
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
            const name = prompt('Recording name', r.name);
            if (name) void renameRecording(db, props.notebookId, r.id, name).then(() => sync.syncSoon());
          }}
        >
          <Icon name="pen" size={18} />
        </button>
        <button
          className="icon-button danger-text"
          aria-label="Delete recording"
          onClick={() => {
            if (confirm(`Delete “${r.name}”? Your writing is kept. Only the audio and the links to it are removed.`))
              void deleteRecording(db, props.notebookId, r.id).then(() => sync.syncSoon());
          }}
        >
          <Icon name="trash" size={18} />
        </button>
      </div>
      {props.children}
    </div>
  );
}

