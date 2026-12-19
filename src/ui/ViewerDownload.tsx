import { useRef, useState } from 'react';
import { safeFilename, saveFile, shareOrDownload } from '../export/exporters';
import { Card } from './BackgroundTasks';

type Job =
  | { state: 'busy'; text: string; done: number; total: number }
  | { state: 'done'; text: string; hint?: string; file: { blob: Blob; name: string } }
  | { state: 'failed'; text: string };

/** Downloads from a shared link, one at a time, with a card that shows how far it is. */
export function useDownload() {
  const [job, setJob] = useState<Job | null>(null);
  const running = useRef(false);
  const start = async (text: string, name: string, make: (progress: (done: number, total: number) => void) => Promise<{ blob: Blob; hint?: string }>) => {
    if (running.current) return;
    running.current = true;
    setJob({ state: 'busy', text, done: 0, total: 0 });
    try {
      const { blob, hint } = await make((done, total) => setJob({ state: 'busy', text, done, total }));
      const file = { blob, name: safeFilename(name) + (blob.type === 'application/zip' ? '.zip' : '.pdf') };
      // Phones and tablets only let a page save a file right after a tap, hence the Save button.
      const touch = window.matchMedia('(pointer: coarse)').matches;
      if (!touch) saveFile(file.blob, file.name);
      setJob({ state: 'done', text: touch ? `“${file.name}” is ready.` : `“${file.name}” was downloaded.`, hint, file });
    } catch (error) {
      setJob({ state: 'failed', text: error instanceof Error ? error.message : 'The download did not work. Please try again.' });
    } finally {
      running.current = false;
    }
  };
  const card = job && (
    <div className="bg-tasks viewer-download">
      {job.state === 'done' ? (
        <Card state="done" text={job.text} hint={job.hint} action="Save" onAction={() => void shareOrDownload(job.file.blob, job.file.name)} onClose={() => setJob(null)} />
      ) : (
        <Card {...job} onClose={job.state === 'busy' ? undefined : () => setJob(null)} />
      )}
    </div>
  );
  return { start, busy: job?.state === 'busy', card };
}
