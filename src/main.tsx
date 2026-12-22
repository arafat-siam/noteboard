import { Questions } from './ui/ask';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppLock } from './security/AppLock';
import { AccessGate } from './security/AccessGate';
import { ErrorScreen } from './ui/ErrorScreen';
import { ShareViewer } from './ui/ShareViewer';
import { renewShareKey } from './sync/shareKey';
import { ACCESS_SERVER, bounceToShellApp, getToken, handleRedirect, isConfigured, signIn, wasConnected } from './sync/auth';
import './pencil/bridge';
import './styles.css';
import './palette.css';
import './library.css';
import './design.css';
import './shell.css';
import './fresh.css';
import { applyTheme } from './ui/theme';
import { watchForUpdates } from './ui/updates';
import { watchProblems } from './problems';
import { mainDb } from './db/db';
import { pinLock } from './security/pin';

applyTheme();
watchProblems();
if (import.meta.env.PROD) watchForUpdates(location.hash.startsWith('#/s/'));

// Safari's own pinch-zoom of the whole page enlarges canvases as bitmaps (blurry ink); the
// editor implements its own sharp zoom instead.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// No text selection outside form fields: a selection loupe can grab the Pencil mid-stroke.
document.addEventListener('selectstart', (e) => {
  const target = e.target as HTMLElement | null;
  if (!target?.closest?.('input, textarea, [contenteditable]')) e.preventDefault();
});

// The Noteboard Shell hands Google's answer back by changing only the URL fragment, which
// doesn't reload the page. Pick the answer up here, then restart cleanly with the new token.
window.addEventListener('hashchange', () => {
  if (location.hash.includes('access_token') || location.hash.includes('error=')) {
    handleRedirect();
    location.reload();
  }
});

function start(): void {
  // A shared link (#/s/<id>): the read-only viewer, open to anyone (no app passcode, no sync).
  const shared = /^#\/s\/([\w-]+)/.exec(location.hash);
  if (shared) {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorScreen>
          <ShareViewer fileId={shared[1]!} />
        </ErrorScreen>
      </StrictMode>,
    );
    hideSplash();
    return;
  }

  // Opened inside the Noteboard Shell's sign-in sheet: pass Google's answer back to the app.
  if (bounceToShellApp()) return;

  // "Sign in with Google" on the home page (about.html) opens #/signin: go straight to Google,
  // which returns to the app. Without Google set up, offline or already signed in, just open the app.
  if (location.hash === '#/signin') {
    history.replaceState(null, '', location.pathname + location.search);
    if (isConfigured() && !getToken() && navigator.onLine) {
      signIn();
      return;
    }
  }

  const redirect = handleRedirect();
  if (redirect === 'signed-in') void renewShareKey().catch(() => undefined);

  // Google tokens last an hour and there is no backend to refresh them, so on launch we
  // quietly renew through Google (once per session, only when online).
  const SILENT_KEY = 'noteboard.silentSignInTried';
  const shouldRenew =
    !ACCESS_SERVER &&
    redirect === 'none' &&
    isConfigured() &&
    wasConnected() &&
    !getToken() &&
    navigator.onLine &&
    !sessionStorage.getItem(SILENT_KEY);

  if (shouldRenew) {
    sessionStorage.setItem(SILENT_KEY, '1');
    signIn(true);
    return;
  }

  // With the access server, the app is for approved people: a device that was never signed in and
  // holds no notes goes to the home page. AccessGate looks after everybody else.
  if (ACCESS_SERVER && !wasConnected() && !pinLock.hasPin()) {
    void mainDb.items.count().then(
      (notes) => (notes ? open() : location.replace('/?welcome')),
      () => open(),
    );
    return;
  }
  open();
}

function open(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorScreen>
        <AppLock>
          <AccessGate>
            <App />
          </AccessGate>
        </AppLock>
        <Questions />
      </ErrorScreen>
    </StrictMode>,
  );
  hideSplash();
}

/** Fades the plain launch screen out as soon as the first screen is drawn. */
function hideSplash(): void {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const remove = () => {
    splash.classList.add('hide');
    setTimeout(() => splash.remove(), 250);
  };
  requestAnimationFrame(() => requestAnimationFrame(remove));
  // Safety net if frames don't run (e.g. the page opened in the background).
  setTimeout(remove, 2500);
}

start();
