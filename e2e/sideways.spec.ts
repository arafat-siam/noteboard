import type { Page } from '@playwright/test';
import { expect, newNotebook, openLibrary, storedInk, test, write } from './app';

/** One finger, as the iPad reports it. */
async function swipe(page: Page, from: [number, number], to: [number, number], ms: number, wait = 700): Promise<void> {
  await page.evaluate(
    async ([from, to, ms]) => {
      const target = document.elementFromPoint(...from)!;
      const send = (type: string, x: number, y: number) =>
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, width: 20, height: 20, buttons: type === 'pointerup' ? 0 : 1 }));
      send('pointerdown', ...from);
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        await new Promise((r) => setTimeout(r, ms / steps));
        send('pointermove', from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
      }
      send('pointerup', ...to);
    },
    [from, to, ms] as [[number, number], [number, number], number],
  );
  await page.waitForTimeout(wait);
}
const view = (page: Page) => page.locator('.pages-scroll').evaluate((e) => ({ left: Math.round(e.scrollLeft), top: Math.round(e.scrollTop), width: e.clientWidth }));

test('pages turn sideways, one for each swipe', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Row');
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Blank page at the end' }).click();
    await page.waitForTimeout(200);
  }
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pencil and scrolling' }).or(page.getByRole('button', { name: 'Pencil and scrolling' })).first().click();
  await page.getByText('Turn pages sideways').click();
  await expect(page.locator('.pages.sideways')).toBeVisible();
  const { width } = await view(page);
  expect((await view(page)).left).toBe(0);

  await swipe(page, [800, 400], [300, 410], 120);
  expect(await view(page)).toMatchObject({ left: width, top: 0 });
  await expect(page.getByRole('button', { name: /Row, page 2 of 4/ })).toBeVisible();
  // A short, slow pull goes back; up and down only scrolls this page.
  await swipe(page, [800, 400], [700, 400], 500);
  expect((await view(page)).left).toBe(width);
  await swipe(page, [600, 600], [640, 300], 500);
  const down = await view(page);
  expect(down.left).toBe(width);
  expect(down.top).toBeGreaterThan(200);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sideways.png` });
  // The next page is read from its top.
  await swipe(page, [900, 400], [200, 400], 500);
  expect(await view(page)).toMatchObject({ left: 2 * width, top: 0 });

  // The Pencil lands while a page is turning: the turn ends at once, and the line is on that page.
  await swipe(page, [300, 400], [900, 400], 120, 60);
  const landed = await page.evaluate(() => {
    const target = document.elementFromPoint(600, 300)!;
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 5, pointerType: 'pen', isPrimary: true, clientX: 600, clientY: 300, pressure: 0.5, buttons: 1 }));
    const left = document.querySelector('.pages-scroll')!.scrollLeft;
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 5, pointerType: 'pen', isPrimary: true, clientX: 600, clientY: 300 }));
    return left;
  });
  expect(Math.round(landed)).toBe(width);
  await expect.poll(() => storedInk(page)).toBe(1); // the dot
  await page.waitForTimeout(1200);
  await swipe(page, [900, 400], [200, 400], 500);
  expect(await view(page)).toMatchObject({ left: 2 * width, top: 0 });

  // What is written lands on the page that is shown, and it opens there again.
  await write(page, 300);
  await expect.poll(() => storedInk(page)).toBe(2);
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByRole('button', { name: 'Open Row' }).click();
  await expect(page.getByRole('button', { name: /Row, page 3 of 4/ })).toBeVisible();
  expect((await view(page)).left).toBe(2 * width);

  // Wheel: rests on a whole page. How far one turn of it scrolls depends on the system.
  await page.mouse.move(600, 400);
  await expect(async () => {
    await page.mouse.wheel(-width * 0.7, 0);
    await page.waitForTimeout(900);
    expect((await view(page)).left).toBeLessThan(2 * width);
  }).toPass({ timeout: 30_000 });
  await expect.poll(async () => (await view(page)).left % width).toBe(0);
  const shown = (await view(page)).left / width + 1;

  // Back to pages below each other: the same page stays.
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pencil and scrolling' }).or(page.getByRole('button', { name: 'Pencil and scrolling' })).first().click();
  await page.getByText('Turn pages sideways').click();
  await expect(page.getByRole('button', { name: new RegExp(`Row, page ${shown} of 4`) })).toBeVisible();
});

test('zooming in a row stays on the page, and a zoomed page turns only past its edge', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Zoom');
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Blank page at the end' }).click();
    await page.waitForTimeout(200);
  }
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByText('Pencil and scrolling').click();
  await page.getByText('Turn pages sideways').click();
  await expect(page.locator('.pages.sideways')).toBeVisible();
  await page.waitForTimeout(400);
  const title = (n: number) => page.getByRole('button', { name: new RegExp(`Zoom, page ${n} of 3`) });
  await swipe(page, [800, 400], [300, 410], 120);
  await expect(title(2)).toBeVisible();
  await page.evaluate(async () => {
    const target = document.elementFromPoint(600, 400)!;
    const send = (type: string, id: number, x: number) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: id === 81, clientX: x, clientY: 400, width: 20, height: 20, buttons: type === 'pointerup' ? 0 : 1 }));
    send('pointerdown', 81, 540);
    send('pointerdown', 82, 660);
    for (let i = 1; i <= 12; i++) {
      await new Promise((r) => setTimeout(r, 20));
      send('pointermove', 81, 540 - i * 5);
      send('pointermove', 82, 660 + i * 5);
    }
    send('pointerup', 81, 480);
    send('pointerup', 82, 720);
  });
  await page.waitForTimeout(900);
  await expect(title(2)).toBeVisible();
  const at = () => page.evaluate(() => {
    const el = document.querySelector('.pages-scroll')!;
    const r = document.querySelectorAll('.page-slot')[1]!.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), view: el.clientWidth };
  });
  const zoomed = await at();
  expect(zoomed.right - zoomed.left).toBeGreaterThan(zoomed.view * 1.6);
  expect(zoomed.left).toBeLessThanOrEqual(0);
  expect(zoomed.right).toBeGreaterThanOrEqual(zoomed.view);
  // To its right edge, however hard the swipe; the next one turns.
  await swipe(page, [1000, 400], [100, 400], 150);
  await swipe(page, [1000, 400], [500, 400], 600);
  if ((await at()).right !== zoomed.view) await expect(title(3)).toBeVisible();
  else {
    await swipe(page, [1000, 400], [300, 400], 300);
    await expect(title(3)).toBeVisible();
  }
});
