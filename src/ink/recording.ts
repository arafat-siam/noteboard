import type { ID } from '../model/types';

/**
 * Audio recording and playback state shared by the editor and its pages (like Notability):
 * ink written while recording remembers its moment in the recording; during playback, ink
 * written later than the current moment is shown faded, and tapping ink jumps to it.
 */
let recording: { rec: ID; notebookId: ID; startedAt: number; note?: VoiceNote } | null = null;
let playback: Playback | null = null;
interface Playback {
  rec: ID;
  t: number;
  /** The audio pin it has reached (ink/audioPins.ts). */
  pin?: ID;
  playing?: boolean;
}

/** A voice note being made for a spot of a page. `replaces`: the pin it takes the place of. */
export interface VoiceNote {
  notebookId: ID;
  pageId: ID;
  x: number;
  y: number;
  replaces?: ID;
}
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function startRecordingSession(rec: ID, notebookId: ID, note?: VoiceNote): void {
  recording = { rec, notebookId, startedAt: performance.now(), note };
  notify();
}

export function stopRecordingSession(): void {
  recording = null;
  notify();
}

export function isRecording(): boolean {
  return !!recording;
}

/** The voice note being made now. */
export function getVoiceNote(): VoiceNote | null {
  return recording?.note ?? null;
}

/** The recording being made now: its pins are shown although it is not saved yet. */
export function recordingNow(): ID | null {
  return recording && !recording.note ? recording.rec : null;
}

/** The audio stamp for ink finished right now (undefined when this notebook is not being recorded). */
export function audioStamp(notebookId: ID): { rec: ID; t: number } | undefined {
  return recording?.notebookId === notebookId && !recording.note ? { rec: recording.rec, t: Math.round(performance.now() - recording.startedAt) } : undefined;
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

/**
 * What pages ask of the player and recorder of the side in use (RecordingsButton): play from a
 * moment (a tap on a pin, or on ink written during the recording), make a voice note, or tell
 * that a pin was placed or that the pin of a voice note was deleted.
 */
export type AudioRequest = { kind: 'play'; rec: ID; t: number; pin?: ID } | { kind: 'note'; note: VoiceNote } | { kind: 'placed' } | { kind: 'noteUnpinned' };
export const AUDIO_REQUEST = 'noteboard-audio-request';
export function askAudio(request: AudioRequest): void {
  window.dispatchEvent(new CustomEvent<AudioRequest>(AUDIO_REQUEST, { detail: request }));
}

/** The next tap on a page of this notebook says where the audio goes. */
export interface AudioPlacing {
  notebookId: ID;
  /** The side that asked (it shows the message). */
  host: Element | null;
  /** Missing: the place is chosen first, then what to put there. */
  moment?: { rec: ID; t: number };
}
let placing: AudioPlacing | null = null;

export function getAudioPlacing(): AudioPlacing | null {
  return placing;
}

export function setAudioPlacing(value: AudioPlacing | null): void {
  placing = value;
  notify();
}

/** Pins can be switched off on this device (they stay where they are). */
const PINS_HIDDEN_KEY = 'noteboard.audioPins.hidden';
let pinsHidden = (() => {
  try {
    return localStorage.getItem(PINS_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
})();

export function arePinsHidden(): boolean {
  return pinsHidden;
}

export function setPinsHidden(value: boolean): void {
  if (pinsHidden === value) return;
  pinsHidden = value;
  try {
    if (value) localStorage.setItem(PINS_HIDDEN_KEY, '1');
    else localStorage.removeItem(PINS_HIDDEN_KEY);
  } catch {
    /* private mode */
  }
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
