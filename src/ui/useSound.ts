import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type { ID, Recording } from '../model/types';

const STARTED = 'noteboard-sound-started';

/**
 * Plays the recordings of a notebook with one audio element. The files are made ready beforehand,
 * because iPad Safari only starts sound right inside a tap, not after waiting for a file.
 */
export function useSound(recordings: Recording[]) {
  const [element] = useState(() => Object.assign(new Audio(), { preload: 'metadata' }));
  const [rec, setRec] = useState<Recording | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [speed, setSpeedState] = useState(1);
  const urls = useRef(new Map<ID, string>()).current;
  /** Where to start once the sound is loaded. */
  const startAt = useRef<number | null>(null);
  /** Waiting for its file. */
  const wanted = useRef<{ rec: Recording; t: number; play: boolean } | null>(null);
  const [ready, setReady] = useState<ReadonlySet<ID>>(new Set());

  const fileIds = recordings.map((r) => r.fileId).join('|');
  const here = useLiveQuery(async () => (await db.files.where('id').anyOf(fileIds.split('|')).primaryKeys()).join('|'), [fileIds]);
  useEffect(() => {
    let gone = false;
    void (async () => {
      for (const id of (here ?? '').split('|')) {
        if (!id || urls.has(id)) continue;
        const file = await db.files.get(id);
        if (gone) return;
        if (file && !urls.has(id)) urls.set(id, URL.createObjectURL(file.data));
      }
      if (!gone) setReady(new Set(urls.keys()));
    })();
    return () => {
      gone = true;
    };
  }, [here, urls]);

  const speedRef = useRef(1);
  const setSpeed = useCallback(
    (value: number) => {
      speedRef.current = element.playbackRate = element.defaultPlaybackRate = value;
      setSpeedState(value);
    },
    [element],
  );
  const seek = useCallback(
    (t: number) => {
      setTime(t);
      if (element.readyState > 0) element.currentTime = t;
      else startAt.current = t;
    },
    [element],
  );
  const start = useCallback(() => {
    window.dispatchEvent(new CustomEvent(STARTED, { detail: element }));
    element.play().catch(() => setPlaying(false));
  }, [element]);
  /** Opens a recording at a moment (seconds), and plays it unless told otherwise. */
  const open = useCallback(
    (next: Recording, t = 0, play = true) => {
      setRec(next);
      setLength(next.durationMs / 1000);
      setTime(t);
      const url = urls.get(next.fileId);
      wanted.current = url ? null : { rec: next, t, play };
      if (!url) {
        element.pause();
        return;
      }
      if (element.src !== url) {
        element.src = url;
        element.playbackRate = speedRef.current;
        startAt.current = t;
      } else seek(t);
      if (play) start();
    },
    [element, urls, seek, start],
  );
  const toggle = useCallback(() => (element.paused ? start() : element.pause()), [element, start]);
  const close = useCallback(() => {
    wanted.current = null;
    element.pause();
    setRec(null);
  }, [element]);

  useEffect(() => {
    const w = wanted.current;
    if (w && ready.has(w.rec.fileId)) open(w.rec, w.t, w.play);
  }, [ready, open]);

  useEffect(() => {
    const on: [string, () => void][] = [
      [
        'loadedmetadata',
        () => {
          if (Number.isFinite(element.duration)) setLength(element.duration);
          if (startAt.current !== null) element.currentTime = startAt.current;
          startAt.current = null;
        },
      ],
      ['timeupdate', () => startAt.current === null && setTime(element.currentTime)],
      ['play', () => setPlaying(true)],
      ['pause', () => setPlaying(false)],
      ['ended', () => setPlaying(false)],
    ];
    for (const [name, run] of on) element.addEventListener(name, run);
    // Only one sound at a time, also with two notebooks open.
    const onStarted = (e: Event) => (e as CustomEvent<HTMLAudioElement>).detail !== element && close();
    window.addEventListener(STARTED, onStarted);
    return () => {
      for (const [name, run] of on) element.removeEventListener(name, run);
      window.removeEventListener(STARTED, onStarted);
      element.pause();
    };
  }, [element, close]);
  useEffect(
    () => () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
    [urls],
  );

  const missing = !!rec && !ready.has(rec.fileId);
  return useMemo(
    () => ({ rec, playing, time, length, speed, missing, open, toggle, seek, close, setSpeed, setTime }),
    [rec, playing, time, length, speed, missing, open, toggle, seek, close, setSpeed],
  );
}

export type Sound = ReturnType<typeof useSound>;
