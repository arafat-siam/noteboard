import { useEffect, useRef, useState } from 'react';
import type { SavedContent, SavedInk } from '../db/collections';
import { mainDb } from '../db/db';
import { readSaved } from '../db/savedInk';
import { loadImage } from '../ink/images';
import { withInk } from '../ink/inkTheme';
import { drawPage } from '../ink/render';
import { isDarkPaper, templateStyle } from '../ink/templates';
import { getPdf, renderPdfRegion } from '../pdf/pdf';

/** A sticker or a paper, small. Its files are in the normal library, also while the hidden notes are open. */
export function SavedPicture({ entry, width, height, paper }: { entry: SavedInk; width: number; height: number; /** On its own paper (otherwise see-through). */ paper?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [content, setContent] = useState<SavedContent | null | undefined>();
  const k = Math.min(width / entry.width, height / entry.height);
  useEffect(() => {
    let open = true;
    void (async () => {
      const found = await readSaved(entry);
      const canvas = ref.current;
      if (!open || !canvas) return;
      setContent(found);
      if (!found) return;
      const px = k * Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(entry.width * px));
      canvas.height = Math.max(1, Math.round(entry.height * px));
      const ctx = canvas.getContext('2d')!;
      const region = { x: 0, y: 0, width: entry.width, height: entry.height, k: px };
      if (found.background) {
        const doc = await getPdf(mainDb, found.background.fileId);
        if (doc && open) {
          const { canvas: drawn, task } = await renderPdfRegion(doc, found.background.pageIndex, region, canvas.width, canvas.height);
          await task.promise.catch(() => undefined);
          if (open) ctx.drawImage(drawn, 0, 0);
        }
      }
      for (const s of found.strokes) if (s.image) await loadImage(s.image.fileId, mainDb);
      if (!open) return;
      const ink = document.createElement('canvas');
      ink.width = canvas.width;
      ink.height = canvas.height;
      withInk(isDarkPaper(found.paper), () => drawPage(ink.getContext('2d')!, found.strokes, region));
      ctx.drawImage(ink, 0, 0);
    })().catch(() => open && setContent(null));
    return () => void (open = false);
  }, [entry, k]);
  const look = paper && content && !content.background ? templateStyle(content.template ?? 'blank', k, false, entry, content.paper) : paper ? { background: '#fff' } : {};
  return (
    <span className="saved-picture" style={{ width: entry.width * k, height: entry.height * k, ...look }}>
      <canvas ref={ref} aria-hidden="true" />
      {content === null && <small>Not on this device yet</small>}
    </span>
  );
}
