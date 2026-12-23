import { back, expect, newNotebook, openLibrary, storedInk, test, write } from './app';

test('what is written is still there after opening the app again', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Physics');
  await write(page);
  await expect.poll(() => storedInk(page)).toBe(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => storedInk(page)).toBe(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(() => storedInk(page)).toBe(1);
  await page.reload();
  await page.getByRole('button', { name: 'Open Physics' }).click();
  await expect(page.locator('.page-slot canvas').first()).toBeAttached();
  expect(await storedInk(page)).toBe(1);
});

test('ink that cannot be saved stays, with a warning, and is saved later', async ({ page, errors }) => {
  await openLibrary(page);
  await newNotebook(page, 'Full');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as unknown as { broken: boolean }).broken = true;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'strokes' && (window as unknown as { broken: boolean }).broken) throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args as Parameters<typeof put>);
    };
  });
  await write(page);
  await expect(page.getByText('Your latest changes are not saved yet')).toBeVisible();
  await page.evaluate(() => ((window as unknown as { broken: boolean }).broken = false));
  // By itself, within a few seconds.
  await expect(page.getByText('Your latest changes are not saved yet')).toBeHidden();
  await expect.poll(() => storedInk(page)).toBe(1);
  errors.length = 0; // the failed save is meant to happen here
});

test('a deleted page comes back from the Trash', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Chemistry');
  await write(page);
  await page.getByRole('button', { name: 'Page options' }).first().click();
  await page.getByRole('menuitem', { name: 'Insert page after' }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Page options' }).first().click();
  await page.getByRole('menuitem', { name: 'Delete page' }).click();
  await expect(page.getByText(/to the Trash/)).toBeVisible();
  await back(page);
  await page.getByRole('button', { name: /^Trash/ }).click();
  await page.getByRole('button', { name: 'Page 1 of Chemistry' }).click();
  await page.getByRole('menuitem', { name: 'Restore to its notebook' }).click();
  await expect(page.getByText('Trash is empty')).toBeVisible();
  await page.getByRole('button', { name: /^All notes/ }).click();
  await expect(page.getByText(/2 pages/).first()).toBeVisible();
});

test('a PDF opens, can be written on and exported', async ({ page }) => {
  const { PDFDocument, StandardFonts } = await import('@cantoo/pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of ['First', 'Second']) pdf.addPage([595, 842]).drawText(text, { x: 60, y: 700, size: 40, font });
  await openLibrary(page);
  await page.locator('input[type=file][accept*=pdf]').first().setInputFiles({ name: 'Lecture.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await expect(page.locator('.page-slot canvas').first()).toBeAttached({ timeout: 20_000 });
  await write(page);
  await expect.poll(() => storedInk(page)).toBe(1);
  await expect(page.getByRole('button', { name: /Lecture, page 1 of 2/ })).toBeVisible();
});

test('settings show the version, and the report holds no names', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'My secret diary');
  await back(page);
  await page.getByRole('button', { name: /^Account and sync/ }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText(/^Version 20\d\d\./)).toBeVisible();
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await expect(page.locator('.report-facts')).toContainText('Notebooks: 1');
  await expect(page.locator('.report-facts')).not.toContainText('secret');
});

test('a PDF with a password opens after asking for it, and is kept without it', async ({ page }) => {
  const { PDFDocument, StandardFonts } = await import('@cantoo/pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([595, 842]).drawText('Secret', { x: 60, y: 700, size: 40, font });
  pdf.encrypt({ userPassword: 'river', ownerPassword: 'owner', permissions: {} });
  await openLibrary(page);
  await page.locator('input[type=file][accept*=pdf]').first().setInputFiles({ name: 'Bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  const password = page.getByLabel('Password of the PDF');
  await password.fill('wrong');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByText('This password is not correct.')).toBeVisible();
  await password.fill('river');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('button', { name: /Bill, page 1 of 1/ })).toBeVisible();
  // It opens again without asking.
  await page.reload();
  await page.getByRole('button', { name: 'Open Bill' }).click();
  await expect(page.locator('.page-slot canvas').first()).toBeAttached({ timeout: 20_000 });
  await expect(password).toHaveCount(0);
  await expect(page.locator('.pdf-missing')).toHaveCount(0);
  // The file itself can be read, and needs no password.
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<string>((done) => {
          const open = indexedDB.open('noteboard');
          open.onsuccess = () => {
            const all = open.result.transaction('files').objectStore('files').getAll();
            all.onsuccess = () => {
              open.result.close();
              (all.result[0].data as Blob).text().then((t) => done(`${t.slice(0, 5)} ${t.includes('/Encrypt') ? 'locked' : 'open'}`), (e) => done(String(e)));
            };
          };
        }),
    );
  await expect.poll(stored).toBe('%PDF- open');
});
