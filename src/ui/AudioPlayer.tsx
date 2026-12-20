import { Slider } from '../ink/Slider';
import { formatDuration } from '../ink/recording';
import type { StoredStroke } from '../db/db';
import { Icon } from './Icon';
import type { Sound } from './useSound';

const SPEEDS = [1, 1.5, 2];

/** Play, position and time; ink appears as the audio reaches the moment it was written. */
export function Player({ sound, pins, speeds }: { sound: Sound; pins: StoredStroke[]; speeds?: boolean }) {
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
        ticks={pins.flatMap((s) => (s.pin?.t ? [s.pin.t / 1000] : []))}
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

