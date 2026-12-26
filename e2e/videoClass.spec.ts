import { expect, openLibrary, test } from './app';

test('a video class: made from a topic, with dark pages, and the design is kept for the next one', async ({ page }) => {
  await openLibrary(page);
  const openWindow = async () => {
    await page.getByRole('button', { name: 'Create or import' }).click();
    await page.getByRole('button', { name: 'New video class' }).or(page.getByRole('menuitem', { name: 'New video class' })).first().click();
    return page.getByRole('dialog', { name: 'New video class' });
  };
  const dialog = await openWindow();
  await dialog.getByRole('button', { name: 'Green board' }).click();
  await dialog.locator('.class-thumb').nth(2).click();
  await dialog.locator('[data-role="title"]').click();
  // Focused at once: on the iPad the keyboard opens only then.
  await expect(dialog.getByRole('textbox', { name: 'Page title' })).toBeFocused();
  await page.keyboard.type('The idea');
  await page.keyboard.press('Escape');
  await expect(dialog.locator('.class-thumb').nth(2)).toHaveText('The idea');
  await dialog.getByRole('textbox', { name: 'Topic of this class' }).fill('Limits');
  await dialog.getByRole('button', { name: 'Create class' }).click();

  await expect(page.locator('.page-slot')).toHaveCount(8);
  await expect(page.locator('.ink-page').first()).toHaveCSS('background-color', 'rgb(31, 61, 51)');
  await expect(page.locator('.ink-page').first()).toHaveClass(/night/);

  // The colour of one page, seen at once.
  await page.getByRole('button', { name: 'Page options' }).first().click();
  await page.getByRole('radio', { name: 'Cream' }).click();
  await expect(page.locator('.ink-page').first()).toHaveCSS('background-color', 'rgb(245, 238, 219)');

  await page.getByRole('button', { name: 'Back to library' }).click();
  const next = await openWindow();
  await expect(next.getByRole('textbox', { name: 'Class number' })).toHaveValue('2');
  await expect(next.locator('.class-thumb').nth(2)).toHaveText('The idea');
});
