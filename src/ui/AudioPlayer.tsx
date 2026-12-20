import { useEffect, useRef } from 'react';
import { db } from '../db/db';
import { audioMarks, type AudioMark } from '../ink/audioLinks';
import { onImageLoaded } from '../ink/images';
import { withInk } from '../ink/inkTheme';
import { formatDuration } from '../ink/recording';
import { drawStrokes } from '../ink/render';
import { Slider } from '../ink/Slider';
import type { Stroke } from '../model/types';
import { Icon } from './Icon';
import { useAppIsDark } from './theme';
import type { Sound } from './useSound';

const SPEEDS = [1, 1.5, 2];

/** Play, position and time; ink appears as the audio reaches the moment it was written. */
export function Player({ sound, moments, speeds }: { sound: Sound; moments: Moment[]; speeds?: boolean }) {
  const { playing, time, length, speed } = sound;
  if (sound.missing) return <p className="settings-hint">This recording is still downloading from Google Drive.</p>;
  return (
    <div className="player">
      <button className="play-button" aria-label={playing ? 'Pause' : 'Play'} onClick={sound.toggle}>
        <Icon name={playing ? 'pause' : 'play'} size={18} filled={!playing} />
      </button>
      <span className="player-time">{formatDuration(time * 1000)}</span>
      <Slider
        value={time}
        min={0}
        max={Math.max(length, 0.1)}
        step={0.1}
        label="Position"
        valueText={formatDuration(time * 1000)}
        ticks={moments.map((m) => m.mark.link.t / 1000)}
        onInput={sound.setTime}
        onCommit={sound.seek}
      />
      <span className="player-time">{formatDuration(length * 1000)}</span>
      {speeds && (
        <button
          className="speed-button"
          aria-label="Playback speed"
          onClick={() => sound.setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)}
        >
          {speed}×
        </button>
      )}
    </div>
  );
}

/** Writing linked to a recording, and the page it is on. */
export interface Moment {
  pageId: string;
  mark: AudioMark;
}

/** The writing linked to a recording, in the order of the recording. */
export async function momentsOf(rec: string, pageIds: string[]): Promise<Moment[]> {
  const byPage = new Map<string, Stroke[]>();
  for (const s of await db.strokes.where('audioLink.rec').equals(rec).toArray()) byPage.set(s.pageId, [...(byPage.get(s.pageId) ?? []), s]);
  return pageIds
    .flatMap((pageId) => audioMarks(byPage.get(pageId) ?? []).map((mark) => ({ pageId, mark })))
    .sort((a, b) => a.mark.link.t - b.mark.link.t);
}

const SHOT = { width: 180, height: 34 };

/** A small picture of the linked writing. */
export function InkShot({ mark }: { mark: AudioMark }) {
  const dark = useAppIsDark();
  const ref = useRef<HTMLCanvasElement>(null);
  const { bounds: b, strokes } = mark;
  const k = Math.min(SHOT.width / (b.width + 4), SHOT.height / (b.height + 4), 0.9);
  const width = Math.ceil((b.width + 4) * k);
  const height = Math.ceil((b.height + 4) * k);
  useEffect(() => {
    const paint = () => {
      const canvas = ref.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(k * dpr, 0, 0, k * dpr, (2 - b.x) * k * dpr, (2 - b.y) * k * dpr);
      withInk(dark, () => drawStrokes(ctx, strokes));
    };
    paint();
    return onImageLoaded(paint);
  }, [strokes, b.x, b.y, k, width, height, dark]);
  return <canvas ref={ref} style={{ width, height }} />;
}
