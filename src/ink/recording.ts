import type { ID } from '../model/types';

/**
 * Audio recording and playback state shared by the editor and its pages (like Notability):
 * ink written while recording remembers its moment in the recording; during playback, ink
 * written later than the current moment is shown faded, and tapping ink jumps to it.
 */
let recording: { rec: ID; notebookId: ID; startedAt: number } | null = null;
let playback: Playback | null = null;
/** `link`: the link it was started from (ink/audioLinks.ts). */
interface Playback {
  rec: ID;
  t: number;
  link?: ID;
}
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function startRecordingSession(rec: ID, notebookId: ID): void {
  recording = { rec, notebookId, startedAt: performance.now() };
  notify();
}

export function stopRecordingSession(): void {
  recording = null;
  notify();
}

export function isRecording(): boolean {
  return !!recording;
}

/** The audio stamp for ink finished right now (undefined when this notebook is not being recorded). */
export function audioStamp(notebookId: ID): { rec: ID; t: number } | undefined {
  return recording?.notebookId === notebookId ? { rec: recording.rec, t: Math.round(performance.now() - recording.startedAt) } : undefined;
}

/** Which recording is playing and where (ms), or null. */
export function getPlayback(): Playback | null {
  return playback;
}

export function setPlayback(value: Playback | null): void {
  playback = value;
  notify();
}

export function onRecordingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Ask the player of the side in use to play from a moment (tap on linked ink, or on ink written during the recording). */
export const PLAY_RECORDING = 'noteboard-play-recording';
export function playRecording(rec: ID, t: number, link?: ID): void {
  window.dispatchEvent(new CustomEvent<Playback>(PLAY_RECORDING, { detail: { rec, t, link } }));
}

/** "Link to writing" was chosen in the player: the next writing tapped in this notebook gets this moment. */
export interface AudioPick {
  notebookId: ID;
  rec: ID;
  t: number;
  done: () => void;
}
let pick: AudioPick | null = null;

export function getAudioPick(): AudioPick | null {
  return pick;
}

export function setAudioPick(value: AudioPick | null): void {
  pick = value;
  notify();
}

/** Audio formats Safari (audio/mp4) and other browsers (webm) can record. */
export function recorderMime(): string {
  const candidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  if (typeof MediaRecorder === 'undefined') return '';
  return candidates.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
