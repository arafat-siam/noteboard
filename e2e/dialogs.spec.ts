import { back, expect, newNotebook, openLibrary, test } from './app';

test('the passcode is optional, can be set at first launch, and locks the app', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('dialog', { name: 'Welcome to Noteboard' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Set a passcode' }).click();
  await page.keyboard.type('2580');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Confirm passcode')).toBeVisible();
  await page.keyboard.type('2580');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'All notes' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Enter passcode' })).toBeVisible();
  await page.keyboard.type('2580');
  await expect(page.getByRole('heading', { name: 'All notes' })).toBeVisible();
});

test('windows keep the focus, close with Escape and give it back', async ({ page }) => {
  await openLibrary(page);
  await newNotebook(page, 'Focus');
  await back(page);
  await page.getByRole('button', { name: 'More actions for Focus' }).click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  await page.getByRole('button', { name: /^Trash/ }).click();
  const empty = page.getByRole('button', { name: 'Empty Trash' });
  await empty.focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog', { name: 'Empty the Trash?' });
  await expect(question).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    expect(await question.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(empty).toBeFocused();
  await expect(page.getByRole('button', { name: 'Open Focus' })).toBeVisible();
  await empty.click();
  await question.getByRole('button', { name: 'Empty Trash' }).click();
  await expect(page.getByText('Trash is empty')).toBeVisible();
});

test('help is always there, under the account', async ({ page }) => {
  await openLibrary(page);
  await page.getByRole('button', { name: /^Account and sync/ }).click();
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await expect(page.getByText('Earlier versions', { exact: true })).toBeVisible();
});
