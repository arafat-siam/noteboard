import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

/** Fails a test on any error of the page, including what the security policy blocks. */
export const test = base.extend<{ errors: string[] }>({
  // A profile on disk: WebKit cannot keep files (PDFs, pictures) in its private mode.
  context: async ({ playwright, browserName, viewport, baseURL }, provide) => {
    const profile = mkdtempSync(join(tmpdir(), 'noteboard-e2e-'));
    const context = await playwright[browserName].launchPersistentContext(profile, { viewport, baseURL });
    await provide(context);
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  },
  errors: [
    async ({ page }, provide) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
      });
      await provide(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** The introduction of the first launch. */
export async function passWelcome(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Start without a passcode' }).click();
}

/** Opens the app on a device that has never used it, up to the library. */
export async function openLibrary(page: Page): Promise<void> {
  await page.goto('./');
  await passWelcome(page);
  await expect(page.getByRole('heading', { name: 'All notes' })).toBeVisible();
}

export async function newNotebook(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Create or import' }).click();
  await page.getByRole('menuitem', { name: 'New notebook' }).or(page.getByRole('button', { name: 'New notebook' })).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').first().fill(name);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('.page-slot canvas').first()).toBeAttached();
}

/** Writes a line with the pen in hand. */
export async function write(page: Page, y = 400): Promise<void> {
  await page.waitForTimeout(300);
  await page.mouse.move(450, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(450 + i * 10, y + Math.sin(i / 2) * 14);
  await page.mouse.up();
}

/** Lines of ink stored on this device. */
export const storedInk = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((done, fail) => {
        const open = indexedDB.open('noteboard');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const count = open.result.transaction('strokes').objectStore('strokes').count();
          count.onsuccess = () => {
            open.result.close();
            done(count.result);
          };
        };
      }),
  );

export const back = (page: Page) => page.locator('.editor-top button').first().click();
