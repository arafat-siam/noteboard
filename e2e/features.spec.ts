import type { Page } from '@playwright/test';
import { back, expect, newNotebook, openLibrary, storedInk, test, write } from './app';

/** Pictures of the steps, only when SHOTS names a folder. */
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** A picture: red at the left, blue at the right. */
const redBlue = (page: Page): Promise<Buffer> =>
  page
    .evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 300;
      const x = c.getContext('2d')!;
      x.fillStyle = '#e02020';
      x.fillRect(0, 0, 200, 300);
      x.fillStyle = '#2040e0';
      x.fillRect(200, 0, 200, 300);
      return c.toDataURL('image/png').split(',')[1]!;
    })
    .then((b64) => Buffer.from(b64, 'base64'));

test('a picture is cropped, saved as a sticker and placed again', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Pictures');
  await page.waitForTimeout(300);
  await page.locator('.editor input[type=file][accept*=image]').first().setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: await redBlue(page) });
  await page.getByRole('button', { name: 'Crop', exact: true }).click();
  const handle = page.locator('.crop-handle').first();
  await expect(handle).toBeVisible();
  await shot(page, 'crop-1');
  // The left edge goes to the middle: only blue stays.
  const box = (await page.locator('.crop-frame').boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2);
  await page.mouse.up();
  await shot(page, 'crop-2');
  await page.locator('.crop-bar').getByRole('button', { name: 'Done' }).click();
  await shot(page, 'crop-3');
  const after = await page.evaluate(
    () =>
      new Promise<{ points: number[]; image: { crop?: { x: number; w: number } } }[]>((done) => {
        const open = indexedDB.open('noteboard');
        open.onsuccess = () => {
          const all = open.result.transaction('strokes').objectStore('strokes').getAll();
          all.onsuccess = () => done(all.result);
        };
      }),
  );
  expect(after).toHaveLength(1);
  expect(after[0]!.image.crop!.x).toBeGreaterThan(0.45);
  expect(after[0]!.points[3]! - after[0]!.points[0]!).toBeLessThan(box.width);

  await page.getByRole('button', { name: 'Arrange' }).click();
  await shot(page, 'arrange');
  await page.getByRole('button', { name: 'Save as sticker' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Blue');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await shot(page, 'add-menu');
  await page.getByRole('menuitem', { name: 'Sticker' }).click();
  // Its small picture shows the part that was kept.
  const small = page.locator('.sticker canvas');
  const middle = () => small.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data]);
  await expect.poll(middle).toEqual([32, 64, 224, 255]);
  await page.getByRole('button', { name: 'Place Blue' }).click();
  await expect.poll(() => storedInk(page)).toBe(2);
  await shot(page, 'stickers');
});

test('own paper: a page is saved and the next pages have it', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Design');
  await write(page);
  await expect.poll(() => storedInk(page)).toBe(1);
  await page.getByRole('button', { name: 'Page options' }).first().click();
  await shot(page, 'page-options');
  await page.getByRole('menuitem', { name: 'Save as my paper' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Wave');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Page from template' }).click();
  await expect(page.getByRole('heading', { name: 'My papers' })).toBeVisible();
  await page.waitForTimeout(500);
  await shot(page, 'papers');
  await page.getByRole('button', { name: 'Wave', exact: true }).click();
  await expect.poll(() => storedInk(page)).toBe(2);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Blank page at the end' }).click();
  await expect.poll(() => storedInk(page)).toBe(3);
  await back(page);
  await page.getByRole('button', { name: 'Create or import' }).click();
  await page.getByRole('menuitem', { name: 'New notebook' }).click();
  await page.getByRole('dialog').locator('select').first().selectOption({ label: 'Wave' });
  await page.waitForTimeout(500);
  await shot(page, 'new-notebook');
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(() => storedInk(page)).toBe(4);
});

test('filter buttons, own order and undo in the library', async ({ page }) => {
  await openLibrary(page);
  for (const name of ['Algebra', 'Biology', 'Chemistry']) {
    await newNotebook(page, name);
    await back(page);
  }
  const names = () => page.locator('[data-drop-notebook]:not(.continue-card)').evaluateAll((all) => all.map((e) => /Algebra|Biology|Chemistry/.exec(e.textContent ?? '')?.[0]).filter(Boolean));
  await page.getByRole('button', { name: 'View and sort options' }).click();
  await shot(page, 'sort-menu');
  await page.getByRole('menuitem', { name: /^My order/ }).or(page.getByRole('menuitemradio', { name: /^My order/ })).click();
  await expect.poll(names).toEqual(['Chemistry', 'Biology', 'Algebra']);
  const tile = (name: string) => page.locator('[data-drop-notebook]:not(.continue-card)', { hasText: name });
  const from = (await tile('Algebra').boundingBox())!;
  const to = (await tile('Chemistry').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 3);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 - 30, from.y + from.height / 3, { steps: 4 });
  await expect(page.locator('.drag-ghost')).toBeVisible();
  await page.mouse.move(to.x + 6, to.y + to.height / 3, { steps: 8 });
  // The others move aside for it.
  await expect.poll(async () => (await tile('Chemistry').boundingBox())!.x).toBeGreaterThan(to.x + to.width);
  await shot(page, 'order-drag');
  await page.mouse.up();
  await expect.poll(names).toEqual(['Algebra', 'Chemistry', 'Biology']);
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  // It is saved, not only shown.
  await page.reload();
  await expect.poll(names).toEqual(['Algebra', 'Chemistry', 'Biology']);

  // Into a folder: a filter finds it there.
  await page.getByRole('button', { name: 'Create or import' }).click();
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByRole('dialog').getByRole('textbox').first().fill('School');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await tile('Biology').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to Favourites' }).or(page.getByRole('button', { name: 'Add to Favourites' })).click();
  const bio = (await tile('Biology').boundingBox())!;
  const school = (await page.locator('.tile[data-drop-folder]').boundingBox())!;
  await page.mouse.move(bio.x + 60, bio.y + 60);
  await page.mouse.down();
  await page.mouse.move(bio.x + 40, bio.y + 40, { steps: 3 });
  await page.mouse.move(school.x + school.width / 2, school.y + school.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(names).toEqual(['Algebra', 'Chemistry']);
  const filters = page.getByRole('group', { name: 'Show' });
  await shot(page, 'filters');
  await filters.getByRole('button', { name: 'Favourites' }).click();
  await expect.poll(names).toEqual(['Biology']);
  await expect(tile('Biology')).toContainText('School');
  await shot(page, 'filtered');
  // Still on after a notebook was open.
  await page.getByRole('button', { name: 'Open Biology' }).click();
  await back(page);
  await expect.poll(names).toEqual(['Biology']);
  await filters.getByRole('button', { name: 'All', exact: true }).click();
  await expect.poll(names).toEqual(['Algebra', 'Chemistry']);

  await tile('Chemistry').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Trash|Delete/ }).click();
  const sure = page.getByRole('dialog').getByRole('button', { name: /Trash|Delete/ });
  if (await sure.isVisible()) await sure.click();
  await expect.poll(names).toEqual(['Algebra']);
  await shot(page, 'undo');
  await page.locator('.library, body').getByRole('button', { name: 'Undo' }).last().click();
  await expect.poll(names).toEqual(['Algebra', 'Chemistry']);
});

test('a favourite colour is in every list of colours', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Colours');
  await page.waitForTimeout(500);
  await page.locator('.pen-tray .pen.active, .pen-tray .pen[aria-pressed=true]').first().click();
  await page.waitForTimeout(400);
  await shot(page, 'pen-panel');
  const star = page.getByRole('button', { name: 'Add this colour to the favourites' }).first();
  await page.locator('input[type=color]').first().fill('#7a3b9c');
  await star.click();
  await expect(page.getByRole('button', { name: /^Favourite .*#7a3b9c/i }).first()).toBeVisible();
  await shot(page, 'favourite');
  await page.keyboard.press('Escape');
  await back(page);
  await page.getByRole('button', { name: 'Create or import' }).click();
  await page.getByRole('menuitem', { name: 'New notebook' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Favourite .*#7a3b9c/i })).toBeVisible();
});

test('with a finger: hold and let go for the menu, hold and move to drag onto a folder', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Physics');
  await back(page);
  await page.getByRole('button', { name: 'Create or import' }).click();
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByRole('dialog').getByRole('textbox').first().fill('School');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  const notebook = page.locator('.tile[data-drop-notebook]');
  const folder = page.locator('.tile[data-drop-folder]');
  await expect(folder).toBeVisible();
  const middle = async (of: typeof folder): Promise<[number, number]> => {
    const b = (await of.boundingBox())!;
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const finger = (type: string, [x, y]: [number, number]) =>
    page.evaluate(([type, x, y]) => {
      const el = type === 'pointerdown' ? document.elementFromPoint(x, y)! : document.querySelector('.tile[data-drop-notebook] .tile-main')!;
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1 }));
    }, [type, x, y] as [string, number, number]);

  const at = await middle(notebook);
  await finger('pointerdown', at);
  await expect(page.locator('.tile[data-lifted]')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByRole('menuitem', { name: 'Rename' }).or(page.getByRole('button', { name: 'Rename' }))).toHaveCount(0);
  await finger('pointerup', at);
  await expect(page.getByRole('menuitem', { name: 'Rename' }).or(page.getByRole('button', { name: 'Rename' }))).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  await finger('pointerdown', at);
  await expect(page.locator('.tile[data-lifted]')).toBeVisible();
  const to = await middle(folder);
  await finger('pointermove', [at[0] + 20, at[1] - 20]);
  await expect(page.locator('.drag-ghost')).toBeVisible();
  await finger('pointermove', to);
  await expect(page.locator('.drag-hint')).toHaveText('Move to School');
  await shot(page, 'folder-drag');
  await finger('pointerup', to);
  await expect(notebook).toHaveCount(0);
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  await expect(folder).toContainText('1 item');
});
