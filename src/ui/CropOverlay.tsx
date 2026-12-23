import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CROP_HANDLES, cropCorners, dragCrop, framePoint, inFrame, WHOLE, wholeFrame, type Crop, type CropHandle } from '../ink/crop';
import type { Point } from '../ink/geometry';
import { loadImage } from '../ink/images';
import type { Stroke } from '../model/types';

/** Larger pictures are shown a little smaller here, to spare canvas memory. */
const MAX_SHOWN = 1400;
const path = (points: Point[]) => `M${points.map((p) => `${p.x} ${p.y}`).join('L')}Z`;

/** Over the page: the whole picture, with a frame around the part that stays. */
export function CropOverlay({ stroke, page, scale, scroller, onDone, onCancel }: { stroke: Stroke; page: { width: number; height: number }; scale: number; scroller: HTMLElement | null; onDone: (crop: Crop) => void; onCancel: () => void }) {
  const frame = wholeFrame(stroke);
  const [crop, setCrop] = useState<Crop>(stroke.image?.crop ?? WHOLE);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; from: Point; start: Crop; handle: CropHandle | null } | null>(null);

  useEffect(() => {
    let open = true;
    void loadImage(stroke.image!.fileId).then((bitmap) => {
      const canvas = canvasRef.current;
      if (!open || !canvas) return;
      if (!bitmap) return onCancel();
      const k = Math.min(1, MAX_SHOWN / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * k));
      canvas.height = Math.max(1, Math.round(bitmap.height * k));
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      setSize({ width: canvas.width, height: canvas.height });
    });
    return () => void (open = false);
  }, [stroke.image!.fileId]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = useRef(() => {});
  done.current = () => onDone(crop);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') done.current();
      else onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: React.PointerEvent): Point => {
    const box = svgRef.current!.getBoundingClientRect();
    return inFrame(frame, { x: ((e.clientX - box.left) / box.width) * page.width, y: ((e.clientY - box.top) / box.height) * page.height });
  };
  const start = (e: React.PointerEvent, handle: CropHandle | null) => {
    if (drag.current || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    svgRef.current!.setPointerCapture?.(e.pointerId);
    drag.current = { id: e.pointerId, from: at(e), start: crop, handle };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    const p = at(e);
    setCrop(dragCrop(d.start, d.handle, p.x - d.from.x, p.y - d.from.y));
  };
  const end = (e: React.PointerEvent) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  const corners = cropCorners(frame, crop);
  const spot = (h: CropHandle): Point =>
    framePoint(frame, crop.x + crop.w * (h.includes('w') ? 0 : h.includes('e') ? 1 : 0.5), crop.y + crop.h * (h.includes('n') ? 0 : h.includes('s') ? 1 : 0.5));
  const px = 1 / scale;
  const editor = scroller?.closest('.editor');
  const bar = (
    <div className="crop-bar" role="toolbar" aria-label="Crop the picture">
      <button onClick={onCancel}>Cancel</button>
      <button disabled={crop.w > 0.998 && crop.h > 0.998} onClick={() => setCrop(WHOLE)}>
        Whole picture
      </button>
      <button className="primary" onClick={() => onDone(crop)}>
        Done
      </button>
    </div>
  );
  return (
    <div className="crop-overlay">
      <canvas
        ref={canvasRef}
        style={size ? { transform: `matrix(${[frame.u.x / size.width, frame.u.y / size.width, frame.v.x / size.height, frame.v.y / size.height, frame.o.x, frame.o.y].map((v) => v * scale).join()})` } : { visibility: 'hidden' }}
      />
      <svg ref={svgRef} viewBox={`0 0 ${page.width} ${page.height}`} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        <path className="crop-out" fillRule="evenodd" d={path(cropCorners(frame, WHOLE)) + path(corners)} />
        <path className="crop-frame" d={path(corners)} strokeWidth={2 * px} onPointerDown={(e) => start(e, null)} />
        {CROP_HANDLES.map((h) => {
          const p = spot(h);
          return (
            <g key={h} data-crop={h} onPointerDown={(e) => start(e, h)}>
              <circle cx={p.x} cy={p.y} r={22 * px} fill="transparent" />
              <circle className="crop-handle" cx={p.x} cy={p.y} r={(h.length === 2 ? 9 : 7) * px} strokeWidth={2 * px} />
            </g>
          );
        })}
      </svg>
      {editor && createPortal(bar, editor)}
    </div>
  );
}
