import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../db/db';
import { preloadImages } from '../ink/images';
import { withInk } from '../ink/inkTheme';
import { drawPage } from '../ink/render';
import { isDarkPaper } from '../ink/templates';
import { CLASS_HEIGHT, CLASS_WIDTH, classGuides, classPaper, classPrint, classSample, type ClassDesign, type ClassLesson, type ClassPageDef, type ClassStep } from '../ink/videoClass';

/** One page of a video class as it will look, as wide as its place. Drawn like a real page. */
export const ClassSheet = memo(function ClassSheet(props: { page: ClassPageDef; design: ClassDesign; lesson: ClassLesson; step: ClassStep; /** The answer is still covered. */ tape?: boolean }) {
  const { page, design, lesson, step, tape = true } = props;
  const holder = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = holder.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { paper, strokes } = useMemo(() => {
    const under = classPaper(page, design);
    return { paper: under.paper, strokes: [...under.strokes, ...classGuides(page, design), ...classPrint(page, design, lesson), ...classSample(page, design, step, tape)] };
  }, [page, design, lesson, step, tape]);
  useEffect(() => {
    if (!width) return;
    let open = true;
    const draw = () => {
      const c = canvas.current;
      if (!open || !c) return;
      const k = (width / CLASS_WIDTH) * Math.min(2, window.devicePixelRatio || 1);
      c.width = Math.round(CLASS_WIDTH * k);
      c.height = Math.round(CLASS_HEIGHT * k);
      // In the order they were made: the ink engine expects its strokes sorted like this.
      const order = [...strokes].sort((a, b) => a.createdAt - b.createdAt);
      withInk(isDarkPaper(paper), () => drawPage(c.getContext('2d')!, order, { x: 0, y: 0, width: CLASS_WIDTH, height: CLASS_HEIGHT, k }));
    };
    draw();
    // Pictures come a moment later the first time.
    if (strokes.some((s) => s.image)) void preloadImages(strokes, db).then(draw);
    return () => void (open = false);
  }, [strokes, paper, width]);
  return (
    <span ref={holder} className="class-sheet" style={{ background: paper }}>
      <canvas ref={canvas} aria-hidden="true" />
    </span>
  );
});
