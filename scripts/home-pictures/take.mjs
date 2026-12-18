// Takes the pictures on the home page (site/img) from the real app, filled with sample notes.
//   1. npm run dev        2. node scripts/home-pictures/take.mjs
// Uses the Microsoft Edge that comes with Windows, hidden and with an empty profile of its own.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP = process.env.APP ?? 'http://localhost:5173/';
const EDGE = process.env.BROWSER_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const here = import.meta.dirname;
const out = path.join(here, '../../site/img');
const sample = fs.readFileSync(path.join(here, 'sample.js'), 'utf8').replace(/^\/\/.*\n/gm, '');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'noteboard-pictures-'));
const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await wait(250);
    target = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const data = JSON.parse(m.data);
    waiting.get(data.id)?.(data);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (d) => (d.error ? reject(new Error(d.error.message)) : resolve(d.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (code) => {
    const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const theme = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  const open = async () => {
    await send('Page.navigate', { url: APP });
    await wait(2500);
  };
  const picture = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'webp', quality: 88 });
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `${name}.webp`), Buffer.from(data, 'base64'));
    console.log(name, Math.round((data.length * 0.75) / 1024), 'KB');
  };

  // An iPad lying flat, at its real sharpness.
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 820, deviceScaleFactor: 2, mobile: false });
  await theme('light');
  await open();
  await run(`localStorage.setItem('noteboard.pin.skipped', '1')`);
  await run(`(${sample})()`);
  for (const mode of ['light', 'dark']) {
    await theme(mode);
    await open();
    await picture(`library-${mode}`);
    await run(`[...document.querySelectorAll('.library button, .library [role=button], .library .doc-card')].find((e) => e.textContent.includes('Waves and sound'))?.click()`);
    await wait(3000);
    await picture(`page-${mode}`);
  }
  ws.close();
} finally {
  edge.kill();
  await wait(1000);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
