// Runs inside the app (development server): fills an empty library with made-up sample notes for
// the pictures on the home page. Everything is made with the app's own text boxes, pens and shapes.
async () => {
  const { mainDb: db } = await import('/src/db/db.ts');
  const { createFolder, createNotebook, setColor, setNotebookSettings, setFavorite } = await import('/src/db/library.ts');
  const { applyStrokeChange } = await import('/src/db/pages.ts');
  const { makeTextStroke } = await import('/src/ink/text.ts');
  const { makeShapeStroke } = await import('/src/ink/shapeTool.ts');

  const INK = '#1d2740', BLUE = '#2563eb', RED = '#dc3a45', GREEN = '#1c8a56', GREY = '#6b7280', YELLOW = '#ffd84d';
  let t = 1;
  const text = (x, y, content, size = 22, color = INK, more = {}) =>
    ({ ...makeTextStroke({ x, y }, { content, font: 'hand', size, width: 640, ...more }, color), createdAt: t++ });
  const shape = (kind, x1, y1, x2, y2, color = INK, size = 2, more = {}) =>
    ({ ...makeShapeStroke(kind, { x: x1, y: y1 }, { x: x2, y: y2 }, { color, size }), createdAt: t++, ...more });
  // A pen line along a function, pressed harder in the middle of each stretch, like a hand does.
  const pen = (fn, n, color = INK, size = 3, more = {}) => {
    const points = [];
    for (let i = 0; i <= n; i++) {
      const [x, y] = fn(i / n);
      points.push(x, y, 0.42 + 0.22 * Math.sin((i / n) * Math.PI) + 0.06 * Math.sin(i * 0.7));
    }
    return { id: crypto.randomUUID(), tool: 'pen', color, size, points, hasPressure: true, brush: 'fountain', createdAt: t++, ...more };
  };
  const mark = (x1, x2, y, color = YELLOW, size = 24) => ({ id: crypto.randomUUID(), tool: 'highlighter', color, size, points: [x1, y, 0.5, (x1 + x2) / 2, y + 1, 0.5, x2, y, 0.5], hasPressure: false, createdAt: t++ });
  const dashed = (x1, y1, x2, y2, color = GREY) => shape('line', x1, y1, x2, y2, color, 1.6, { dash: 'dashed' });
  const arrow = (x1, y1, x2, y2, color = INK, size = 2) => shape('line', x1, y1, x2, y2, color, size, { arrowEnd: true });
  const both = (x1, y1, x2, y2, color) => shape('line', x1, y1, x2, y2, color, 2, { arrowStart: true, arrowEnd: true });
  const blob = (cx, cy, rx, ry, wobble, k = 3) => (u) => {
    const a = u * Math.PI * 2, r = 1 + wobble * Math.sin(a * k + 1) + wobble * 0.5 * Math.sin(a * (k + 2));
    return [cx + rx * r * Math.cos(a), cy + ry * r * Math.sin(a)];
  };

  const PAGES = {
    waves: () => [
      mark(66, 366, 66, YELLOW, 30),
      text(56, 30, 'Waves and sound', 36, INK),
      text(640, 42, 'Week 6', 20, GREY, { width: 110 }),
      text(56, 98, 'A wave moves energy, not the material itself.', 22),
      arrow(96, 392, 96, 168), arrow(96, 274, 730, 274),
      pen((u) => [96 + u * 580, 274 - 78 * Math.sin(u * Math.PI * 4)], 140, BLUE, 4.2),
      dashed(96, 196, 690, 196),
      both(168, 270, 168, 200, RED), text(252, 204, 'amplitude  A', 20, RED, { width: 180 }),
      both(168, 388, 458, 388, GREEN), dashed(168, 282, 168, 384), dashed(458, 200, 458, 384),
      text(236, 392, 'wavelength  λ', 20, GREEN, { width: 200 }),
      text(716, 280, 'x', 20, GREY, { width: 40 }),
      shape('roundedRect', 64, 530, 330, 620, BLUE, 2.4, { fill: BLUE, fillOpacity: 0.08 }),
      text(92, 544, 'v  =  f · λ', 36, BLUE, { width: 230 }),
      text(362, 530, 'v  speed (m/s)\nf  frequency (Hz)\nλ  wavelength (m)', 20, INK, { width: 300 }),
      text(56, 680, 'Example', 28),
      text(56, 728, 'A guitar string sounds at 440 Hz. Sound travels\nat 343 m/s in air. How long is one wave?', 24),
      text(56, 816, 'λ = v / f = 343 / 440 = 0.78 m', 26, BLUE),
      pen((u) => [64 + u * 400, 868 + 2.5 * Math.sin(u * 9)], 40, BLUE, 2.4),
      text(56, 910, 'Next time: standing waves, harmonics', 22, GREY),
    ],
    vectors: () => [
      text(56, 52, 'Vectors', 38), mark(64, 196, 90, '#9fd0ff', 28),
      arrow(120, 620, 120, 200, GREY), arrow(120, 620, 700, 620, GREY),
      arrow(120, 620, 470, 480, BLUE, 4), arrow(470, 480, 620, 260, GREEN, 4), arrow(120, 620, 620, 260, RED, 4),
      text(290, 560, 'a', 34, BLUE, { width: 60 }), text(570, 370, 'b', 34, GREEN, { width: 60 }), text(290, 370, 'a + b', 34, RED, { width: 150 }),
      text(56, 690, 'Put the arrows tip to tail.\nThe sum goes from the first\ntail to the last tip.', 30),
    ],
    cell: () => [
      text(56, 52, 'The plant cell', 38),
      shape('roundedRect', 90, 170, 700, 700, GREEN, 6, { fill: '#8fd3a8', fillOpacity: 0.22 }),
      pen(blob(330, 430, 170, 150, 0.04), 90, '#3b82c4', 3, { fill: '#8cc4f0', fillOpacity: 0.35 }),
      pen(blob(580, 320, 72, 68, 0.02), 70, '#8a4fb3', 4, { fill: '#b98ad6', fillOpacity: 0.45 }),
      pen(blob(592, 326, 24, 22, 0.03), 50, '#8a4fb3', 3, { fill: '#8a4fb3', fillOpacity: 0.7 }),
      ...[[580, 510], [520, 620], [200, 630], [350, 640], [160, 240]].map(([x, y]) => pen(blob(x, y, 40, 22, 0.02), 50, GREEN, 3, { fill: '#2f9e63', fillOpacity: 0.6 })),
      text(258, 404, 'vacuole', 30, '#2b6298', { width: 190 }), text(536, 400, 'nucleus', 24, '#6d3a92', { width: 150 }),
      text(90, 740, 'Cell wall: gives the cell its shape\nVacuole: stores water\nNucleus: holds the DNA\nChloroplasts: make sugar from light', 30),
    ],
    plan: () => [
      text(56, 52, 'Garden plan', 38),
      shape('rectangle', 90, 160, 704, 820, INK, 4),
      shape('rectangle', 120, 190, 380, 400, GREEN, 3, { fill: '#9ad9ae', fillOpacity: 0.4 }), text(170, 270, 'tomatoes', 28, GREEN, { width: 190 }),
      shape('rectangle', 120, 430, 380, 560, '#c27a1a', 3, { fill: '#f4c27a', fillOpacity: 0.4 }), text(182, 468, 'herbs', 28, '#9a5c0c', { width: 160 }),
      shape('ellipse', 470, 230, 660, 420, BLUE, 3, { fill: '#9cc9f5', fillOpacity: 0.45 }), text(520, 300, 'pond', 28, BLUE, { width: 120 }),
      ...[0, 1, 2, 3].map((i) => shape('roundedRect', 450 + (i % 2) * 18, 480 + i * 78, 530 + (i % 2) * 18, 540 + i * 78, GREY, 2.5, { fill: '#c9ccd2', fillOpacity: 0.5 })),
      ...[[610, 520], [640, 640], [600, 740]].map(([x, y]) => pen(blob(x, y, 42, 42, 0.09, 6), 80, GREEN, 3, { fill: '#58b47c', fillOpacity: 0.45 })),
      both(90, 860, 704, 860, RED), text(350, 872, '8 m', 30, RED, { width: 120 }),
    ],
    list: () => [
      text(56, 52, 'Things to pack', 38), mark(64, 344, 90, '#ffb3c1', 28),
      ...['passport and tickets', 'rain jacket', 'camera, two batteries', 'good shoes', 'book for the train', 'sketchbook'].flatMap((line, i) => [
        shape('roundedRect', 66, 172 + i * 92, 108, 214 + i * 92, INK, 3),
        ...(i < 3 ? [pen((u) => (u < 0.35 ? [74 + u * 46, 192 + i * 92 + u * 46] : [90 + (u - 0.35) * 48, 208 + i * 92 - (u - 0.35) * 66]), 24, GREEN, 5)] : []),
        text(130, 164 + i * 92, line, 34, i < 3 ? GREY : INK),
      ]),
    ],
  };

  const physics = await createFolder(db, 'Physics', null);
  const folders = [physics, await createFolder(db, 'Mathematics', null), await createFolder(db, 'Biology', null), await createFolder(db, 'Home and garden', null), await createFolder(db, 'Meetings', null), await createFolder(db, 'Travel', null)];
  for (const [i, color] of ['#5b8def', '#ea4335', '#34a853', '#f4b400', '#607d8b', '#00a5b5'].entries()) await setColor(db, folders[i].id, color);
  const add = async (name, page, template, color, folder = null, settings) => {
    const nb = await createNotebook(db, name, folder, template, color);
    if (PAGES[page]) await applyStrokeChange(db, nb.pageIds[0], PAGES[page](), []);
    if (settings) await setNotebookSettings(db, nb.id, settings);
    return nb;
  };
  for (const [i, n] of [2, 4, 3, 1, 5, 2].entries()) for (let k = 0; k < n; k++) await add(`Notes ${k + 1}`, '', 'ruled', '#2f6fde', folders[i].id);
  await add('Reading notes', '', 'ruled', '#b4493d', null, { cover: true });
  await add('Packing list', 'list', 'blank', '#f29900');
  await add('Garden plan', 'plan', 'dotted', '#1e8e3e');
  await add('Sketchbook', '', 'blank', '#2c4a63', null, { cover: true });
  await add('Plant cell', 'cell', 'blank', '#1e8e3e');
  await add('Vectors', 'vectors', 'grid', '#2f6fde');
  const waves = await add('Waves and sound', 'waves', 'dotted', '#2f6fde');
  await setFavorite(db, waves.id, true);
  return waves.id;
}
