import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** Shown in Settings and in problem reports: the date and commit of the build. */
function appVersion(): string {
  let commit = env.VERCEL_GIT_COMMIT_SHA ?? env.GITHUB_SHA ?? '';
  if (!commit) {
    try {
      commit = execSync('git rev-parse HEAD').toString();
    } catch {
      commit = 'local';
    }
  }
  return `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')} (${commit.slice(0, 7)})`;
}

/**
 * Content Security Policy of the built app: only its own scripts run. In the page itself, as
 * GitHub Pages cannot send headers. `connect-src https:` is for pictures dragged in from websites.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'noteboard-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
        const policy = [
          "default-src 'self'",
          `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}`,
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' blob: data: https://*.googleusercontent.com",
          "font-src 'self' blob: data:",
          "media-src 'self' blob:",
          "worker-src 'self' blob:",
          "connect-src 'self' https: blob: data:",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; ');
        return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}

// The same build runs on two hosts (docs/HOSTING.md):
// - GitHub Pages: https://arafat-siam.github.io/noteboard/ (a design preview build,
//   NOTEBOARD_BASE=/noteboard/preview/, at https://arafat-siam.github.io/noteboard/preview/)
// - Vercel (sets VERCEL=1 while building): the app at /app/ (built into dist/app), and the home
//   page and privacy policy from site/ at the root (vercel.json).
export default defineConfig(({ command }) => ({
  base: env.NOTEBOARD_BASE || (command !== 'build' ? '/' : env.VERCEL ? '/app/' : '/noteboard/'),
  // Sign-in through the access server (api/) once it is set up in Vercel (docs/HOSTING.md).
  define: { __APP_VERSION__: JSON.stringify(appVersion()), 'import.meta.env.VITE_ACCESS_SERVER': JSON.stringify(env.VERCEL && env.ADMIN_EMAIL ? '1' : '') },
  plugins: [
    react(),
    contentSecurityPolicy(),
    VitePWA({
      // A new version waits until the user agrees (src/ui/updates.ts).
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Noteboard',
        short_name: 'Noteboard',
        description: 'Handwritten notes with Apple Pencil, synced to your Google Drive.',
        display: 'standalone',
        orientation: 'any',
        background_color: '#ffffff',
        theme_color: '#1c252e',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
        // Test builds under /lab/ are separate apps with their own service workers.
        globIgnores: ['lab/**', 'preview/**', 'launch/**'],
        // The PDF engine's worker is ~1.4 MB; keep it cached so PDFs open offline.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: 'index.html',
        // Opening the shell app download must fetch the zip, not the app page; test builds under
        // /lab/ must load their own page, not this app's.
        navigateFallbackDenylist: [/\.zip$/, /\/lab\//, /\/preview\//],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
}));
