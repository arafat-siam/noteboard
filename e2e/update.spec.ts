import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { expect, test } from '@playwright/test';

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };
let folder: string;
let server: Server;

/** The built app from a copy, so that a "new version" can be put there while the page is open. */
test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'noteboard-update-'));
  cpSync('dist', join(folder, 'noteboard'), { recursive: true });
  server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    try {
      const body = readFileSync(join(folder, path.endsWith('/') ? `${path}index.html` : path));
      res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'text/html', 'Cache-Control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ready) => server.listen(0, ready));
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(folder, { recursive: true, force: true });
});

test('a new version waits for the user, and the old one keeps its files until then', async ({ page }) => {
  await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/noteboard/`);
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  // The new version: another page, and a service worker that lists it.
  const html = join(folder, 'noteboard/index.html');
  writeFileSync(html, readFileSync(html, 'utf8').replace('<title>Noteboard</title>', '<title>Noteboard new</title>'));
  const sw = join(folder, 'noteboard/sw.js');
  writeFileSync(sw, readFileSync(sw, 'utf8').replace(/(url:"index\.html",revision:")[^"]+/, '$1new'));
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));

  await expect(page.getByText('A new version of Noteboard is ready.')).toBeVisible();
  await expect(page).toHaveTitle('Noteboard');
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(page).toHaveTitle('Noteboard new', { timeout: 15_000 });
});
