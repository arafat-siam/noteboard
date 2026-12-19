# Noteboard

Handwriting note-taking **PWA** for iPad + Apple Pencil (GoodNotes/Drawboard class), installed from Safari via "Add to Home Screen". No App Store, no backend for notes: data lives in IndexedDB on the device and syncs to the user's own **Google Drive**. Differentiators: precise ink and first-class folder organization.

The owner has no iPad/web development background — Claude does all development. Explain any manual step (GitHub settings, Google Cloud console, iPad) click by click.

## Stack
- TypeScript (strict), React 18, Vite 5, `vite-plugin-pwa` (offline service worker + manifest)
- Dexie (IndexedDB) + `dexie-react-hooks` for the local database
- `perfect-freehand` (ink outlines), `pdf-lib` (PDF export, lazy-loaded)
- Vitest + `fake-indexeddb` for tests
- Hosted on GitHub Pages at https://arafat-siam.github.io/noteboard/ (deployed by CI on every push to main) and on Vercel (app at `/app/`, home page/admin/privacy policy from `site/` at the root: `VERCEL=1` picks the base in vite.config.ts; `vercel.json`, only main/redesign build via `scripts/vercel-ignore.sh`). Each address is a separate app on the iPad; notes move between them only through Drive. See docs/HOSTING.md.
- The earlier native Swift version is archived on the `native-swift` branch — don't touch it unless asked.

## Layout
```
src/model/types.ts      Data model (Folder, Notebook, Page, Stroke) — ink in page units (A4 @ 96 dpi)
src/db/                 Dexie schema, library ops (folders/trash/move), page ops (+ tests)
src/ink/                InkPage (Pencil input + canvas), render, shapes (recognition), geometry, templates
src/sync/               Google auth (redirect token flow), Drive REST client, merge rules, SyncEngine
api/[action].ts         Access server on Vercel: access requests, approval, Google sign-in, token renewal
site/                   Home page, /admin/, privacy policy, and sw.js that retires the old root service worker
src/hidden/             Hidden notes: encryption, vault, in-memory session, sync
src/export/             PDF / PNG / JSON backup export & import, share sheet
src/pdf/pdf.ts          PDF import (pdf.js, lazy-loaded), page background rendering per visible region
src/ui/                 Sidebar, LibraryView, NotebookEditor, dialogs
src/pencil/bridge.ts    Hook for an optional native wrapper to forward Pencil double-tap/squeeze
docs/                   ARCHITECTURE.md, ROADMAP.md, GOOGLE_DRIVE_SETUP.md
```

## Commands
```bash
npm install
npm run dev        # http://localhost:5173 (also reachable from the iPad on the same Wi-Fi via the printed network URL)
npm test           # vitest
npm run typecheck
npm run build
```
Verify UI changes in the browser pane (launch config `noteboard-dev`). Synthetic pointer events work for ink tests (see how InkPage handles setPointerCapture).

## Rules
- **Never lose ink.** Strokes are immutable with ids; erasing = tombstone id; page merges are union-minus-tombstones (`src/sync/merge.ts`). Any data-model change needs a merge rule + test.
- Every library mutation goes through `src/db/library.ts` / `pages.ts` (they bump `libraryRev` / page `dirty` for sync), then call `sync.syncSoon()` (UI uses `act()`).
- Never run side effects inside React state updater functions (StrictMode runs them twice — this already caused a double-undo bug).
- iPad Safari canvas memory is tight: only pages near the viewport keep canvases (see InkPage).
- iPadOS Scribble delays Pencil touches in web pages; the editor `preventDefault`s stylus touchstart/touchmove (except on buttons/inputs) to opt out. Don't remove it.
- Hover palette (`src/ui/QuickPalette.tsx`): compact panel above the Pencil tip (Apple Notes style): undo/redo, the preset's pens in tray order (scrolls), eraser, lasso, colour well, colours and 3 sizes for the pen in hand. Pens in the toolbar reorder by press-and-drag (`moveSlot`), saved in the toolbar preset.
- Palm rejection (`src/ink/penState.ts`, tested): touches are ignored while the Pencil is down, and when palm-sized (`PALM_WIDTH` 170 px; a flat thumb is 100–130, so do not lower it). Otherwise scrolling and pinching work at once after writing; a touch beside/below recent ink must make a clear swipe (`SwipeGate`) or pinch (`pinchSlop`). `PALM_GUARD_MS` now only blocks taps and long presses. When the Pencil lands, only a small nudge by a touch still on the glass is undone (`shouldRestoreView`); a finished scroll always stays.
- Pencil hover (`pointermove` with `buttons === 0`) drives the hover cursor and hover-hold quick palette; hovering must never count as pen contact for palm rejection.
- Hover cursor (`src/ink/hoverCursor.ts` + `hoverTracker.ts`, tested): one element, moved once per frame from filtered samples (never straight from the event handler), only `transform` per frame, and a one-frame CSS glide so the 120 Hz screen gets in-between positions (Safari draws pages at ~60 fps; without it the dot looks doubled). `GLIDE = false` turns the glide off. The pen pointer is one plain dot of at most 3 px: no second ring or shadow, and the system cursor is hidden meanwhile (`.pencil-hover`).
- Page canvases keep one size per zoom/screen and slide along the page; on scroll the drawn ink is shifted inside the canvas and only the uncovered strip is drawn (`drawPageParts`). Don't resize or fully repaint canvases while scrolling. The live canvas exists only on on-screen pages.
- Testing in the browser pane while it is hidden: `requestAnimationFrame` and `scroll` events don't fire. Replace rAF with a `setTimeout` version and dispatch `scroll` by hand in the test script.
- Selecting: a finger tap (or long-press) on ink selects it; Pencil taps draw dots. Snapped lines snap to ends/midpoints/perpendicular/parallel/15° angles of straight ink (`src/ink/snapping.ts`, + tests).
- Apple Pencil Pro haptics: `src/pencil/haptics.ts` posts to the shell's `noteboardHaptic` handler (`PencilHaptics.swift`, UICanvasFeedbackGenerator, iPadOS 17.5+). Safari/Home Screen can't vibrate the Pencil.
- Laser pointer tool: live layer only, never saved.
- Pictures are strokes with `tool: 'image'` (4 corner points + `image.fileId` in the files table, synced as file_<id>.<ext>), so select/move/rotate/undo/sync/merge work unchanged. The eraser skips them.
- Layering = stacking by `createdAt` (fractions allowed); everything is drawn in that order (`src/ink/layers.ts`). Moving keeps createdAt; duplicates/pastes go on top.
- Clipboard (`src/ink/clipboard.ts`): copied ink/pictures or pages, works across notebooks. Page manager: `src/ui/PageManager.tsx`.
- Web pages can't receive Pencil double-tap, squeeze or barrel roll; those need the native wrapper (see `src/pencil/bridge.ts`).
- Pencil must never scroll the page (touchstart with `touchType === 'stylus'` is prevented in NotebookEditor); fingers scroll.
- Scrolling: one plain finger is scrolled by iPadOS (`data-pan="system"` → `touch-action: pan-x pan-y`); `touchOwner` in penState.ts decides per touch. While the Pencil hovers, writes or has just lifted the area is `data-pan="app"` (`touch-action: none`) and NotebookEditor scrolls by itself; pinches are always ours (followed through touch events when they start mid-scroll). `settings.systemScroll === false` turns iPadOS scrolling off.
- Ink outlines of pages within 4 screens are prepared in small slices (`src/ink/warm.ts`), so a page does not freeze scrolling when it first appears. PDF pages are drawn whole once when they fit a canvas; zoomed in further they redraw when scrolling pauses.
- Zooming (`src/ink/zoomPaint.ts`, tested): a pinch only transforms `.pages` (follows both fingers); on release pages keep their stretched picture and `paintSoon` redraws them one by one, middle of the screen first. Every zoom change goes through `pendingZoomScroll` + `deferPageLayout` (buttons: `zoomTo`) so the same spot stays put. Pages coming into view mid-pinch get a rough picture (`.ink-cover`). Never redraw pages during a pinch.
- Pencil steadying (`src/ink/inkFilter.ts`, tested): samples are lightly filtered while writing (strong when slow, none when fast, in screen pixels); the line always ends at the true tip. Filtered points are what is stored.
- Line shape (`src/ink/outline.ts`, `smoothing.ts`, tested): never use fixed page distances when smoothing or outlining ink, as they become huge when zoomed in and deform letters. Samples are merged relative to the line's own spacing, and perfect-freehand gets the centre line enlarged with corners turned in small steps.
- Scribble to erase (`src/ink/scribble.ts`, tested): a zigzag with a pen over handwriting erases it (setting `scribbleErase`, undefined = on). Once the crossings over all covered ink together confirm it, every mostly covered pen stroke goes (do not require crossings per stroke: upright letters lie between the lines). Settings: `scribbleSensitivity` (low/normal/high), `scribbleHighlighter`.
- Canvas margin around the screen shrinks (`MIN_VIEW_MARGIN`) before sharpness does.
- Icons: pens are drawn in `src/ui/PenIcon.tsx` (one shared light gradient, ink colour on tip and barrel); all other tools are line icons from `Icon.tsx` (`TOOL_ICONS`).
- "High refresh ink" (`settings.fastInk`, `src/ink/fastCanvas.ts`, off by default): the live canvas becomes an OffscreenCanvas drawn from the pointer handler, to get past Safari's 60 fps. Always reach the live canvas through `surfaceOf` / `sizeSurface`.
- App lock (`src/security/`): the user sets the PIN on first launch; only a salted PBKDF2 hash is stored on the device. Never hard-code a PIN or any secret — the repo and the deployed JS are public. It's a lock screen, not disk encryption; say so honestly.
- Data privacy model: the site is public but holds no data. Each visitor's notes live in their own browser (IndexedDB) and their own Google Drive.
- Imported PDFs live in the Dexie `files` table (immutable blobs) and sync to Drive as `file_<id>.pdf`; pages reference them via `page.background`. Export embeds the original PDF pages (pdf-lib embedPdf) under the ink.
- Local layout: each stroke is its own row in the Dexie `strokes` table (v3); `pages` rows hold no ink. Read/write whole pages with `loadPage` / `writePage` / `applyStrokeChange` in `src/db/pages.ts` (never `db.pages` for ink). Open pages apply own edits in memory via `onLocalEdit` and re-read only on outside changes (sync) — re-reading full pages after every line caused the hover-ghost freeze. Drive files still hold whole pages.
- Storage: ink is stored at 0.01 page units / 0.001 pressure (`src/sync/compact.ts`, applied in `applyStrokeChange` and before upload); Drive data files are gzip JSON, and `readJson` still reads old plain-JSON files.
- "Keep on this iPad only" (`src/sync/localOnly.ts`) is per device (meta `localOnlyIds`, covers folder contents): never pushed, excluded from library.json, existing Drive copies trashed via a removal queue. `src/sync/engine.test.ts` runs the real engine against a fake Drive with two devices — extend it for sync changes.
- Access server (`api/[action].ts`, tested in `src/sync/access.test.ts`; docs/HOSTING.md section 5): on when `ADMIN_EMAIL` is set at build time on Vercel (`ACCESS_SERVER` in auth.ts); otherwise the old browser token flow. Get tokens for long work with `ensureToken()`. Sign-in starts on the home page with the e-mail address (`check`, sets the `nb_email` cookie) before Google, and the callback checks again; `/api/login?to=admin` returns to `/admin/`. People are in Upstash Redis; the Google refresh token is only in an encrypted cookie. Access check (`src/sync/access.ts`, `src/security/AccessGate.tsx`, tested in accessCheck.test.ts): `POST /api/access` on open/return (5 min) and every 15 min in use, never to Google. Only a clear `not-approved` closes the app; no answer is fine for 7 days. The closed screen must always offer to save the notes (`SaveCopy`), and nothing is deleted.
- Sync must come to an end: `quickCheck` keeps `listing` current from the changes feed (the folder is listed at launch and every 15 min); files it does not know that disappear are ignored (search's temporary OCR documents); rows that never upload (local-only, deleted) do not count as waiting; every Drive request has a time limit. "Syncing" shows only when there is work.
- Google accounts: `checkAccount` compares `about().email` with meta `driveAccount`. Another account = state `account-changed`, nothing is sent until the user agrees (`useThisAccount` → `forgetDrive` marks everything as not uploaded). Drive ids are never reused across accounts; a 404 on update makes the file anew. The choice window (`src/ui/AccountDialogs.tsx`) offers Keep separate / Add to this account / Cancel; the app never chooses by itself. Keep separate = one Dexie database per account (`src/db/libraries.ts`, registry in localStorage, opened by `mainDb`); signing in to an account that has its own library (`kept`) switches to it and reloads. `whereNotesAre` counts pages that are only on the device.
- Backup file (`exportBackup`): first line JSON, then the raw bytes of files and encrypted hidden records in the order listed there. Older one-line backups must stay readable.
- Google scope is `drive.file` only. No secrets in the repo (the OAuth client ID is public by design).
- Text boxes are strokes with `tool: 'text'` (4 corners like pictures + `text` content/format, laid out in `src/ink/text.ts` and mapped onto the corners), so move/resize/rotate/undo/sync work unchanged. Editing replaces the stroke (new id). The editor's textarea is always in the DOM and focused synchronously in the pointer handler, otherwise iPad Safari won't open the keyboard. The eraser skips text and pictures.
- Finished shapes (`src/ink/finished.ts`): a recognised or tool-made shape with corners (even pressure, sharp turns) is outlined without smoothing, so all corners look alike; handwriting is smoothed as before. Drawing only, nothing stored.
- Curves (`src/ink/curves.ts`, `recognizeCurve` in shapes.ts, tested): holding the Pencil at the end of a bend gives a clean arc or a smooth curve; only real corners become a polyline. Selected curves have points that bend them (`reshape` in shapeEdit.ts).
- Shapes tool (`src/ink/shapeTool.ts`) makes plain pen strokes (dense outline points, `brush: 'fineliner'`). `dash` ('dashed' | 'dotted') and `arrowStart/arrowEnd` are drawn from the centre line as filled M/L/Z paths, shared by screen and PDF export.
- Tape = `tool: 'tape'` band along its points; tapping (tape tool or finger) peeks under it via `revealedTape` in render.ts (session only, never saved).
- Toolbar presets (`src/ink/presets.ts`): named sets of pen slots in meta `toolPresets`, synced inside library.json (`presets` field; merge = per-preset last-writer-wins, sticky `deletedIds`, newest default wins; tested in engine.test.ts). The tray's `settings.slots` are the active preset's slots (session-scoped active id; a new session starts with the default).
- Pens: 8 types in `src/ink/brushes.ts`; per-pen `penStyle` (opacity, thinning, taper, stabilize) is saved on each stroke so it looks the same everywhere. Unknown brush names draw as fountain pen.
- Toolbar layout (`usePaletteLayout` in ToolPalette): floating or docked, top/bottom/left/right. Docked bars sit in `.editor-body`'s flex layout; floating ones are fixed.
- Optional "Tap empty space to hide bars" (`layout.tapHidesBars`, `src/ui/useBarsAutoHide.ts`): a single-finger tap on empty space hides the top bar (kept mounted, `display: none` after a slide) and shrinks the tools to the pen button. Pages call `noteTapHandled()` (`src/ink/tapSignal.ts`) when a tap selected ink / followed a link / peeked tape, so it doesn't also toggle.
- Look: `src/fresh.css` (loaded last) holds the current colours (tokens for light and both dark selectors) and the layout of library, notebook screen and toolbar. Keep it calm: few controls, one white surface, no uppercase labels. Put new styles there, scoped to `.library` where `ShareViewer` shares a class.
- Library: "Continue writing" card (last opened notebook), folders as one-line cards, notebooks as 3:4 covers (`useTileSize` measures the columns). List rows use small drawn icons (`FolderGlyph`, `NotebookGlyph`, `PlannerGlyph` with the month), never page previews. Page previews follow the notebook's night mode (`PageThumbnail night`). Upright (900 px and narrower) the sidebar floats over the notes and starts closed.
- Notebook screen (`src/ui/EditorBar.tsx`): no top bar. `.editor-top` is a see-through layer (touches pass between its groups) with back + title/pages at the left and undo/redo, add, share and "…" at the right; `.pages` has room for it above page 1, and `scroll-margin-top` for jumps. Page strip: `PagesButton` (follows scrolling without re-rendering the editor).
- Toolbar: standard is pens (scroll), hand, eraser, lasso, text, shapes, "…", three quick colours; the user can change tools and order (next line).
- Customize toolbar (`src/ui/CustomizeToolbar.tsx`, `src/ink/toolbar.ts`, tested): `ToolPreset.toolbar` (missing = standard) per preset, synced with it; change presets with `updatePreset`, never by writing a copy read earlier. Pens and "…" are always there; tools not in the toolbar are in "…", and tools that do not fit fold into it from the end (`shownItems`, measured in ToolPalette). A new tool goes into `TOOLBAR_ITEMS` and `ITEM_LOOK`. Quick colours: press and hold one to change it (`ToolPreset.quickColors`, separate for pens and highlighters, read with `quickColorsOf`).
- Hand tool (`tool: 'hand'`): Pencil, mouse and fingers move the page (`startGrab` in NotebookEditor, the only place the Pencil scrolls, by script and not by iPadOS); taps still follow links and planner dates and peek under tape. It is never restored on launch.
- Pen panel: Tapping the pen in hand opens its panel: colour and thickness, then "Pen type and line".
- Toolbar at the top (floating or docked): from 740 px wide it shares one row with the corner groups, between `--row-left` and `--row-right` (fresh.css). If a corner group gets wider, change those too. Up to 1120 px the title shrinks to the page number and the quick colours are hidden; below 740 px it goes back under the corner groups.
- Pens hang upside down in a floating toolbar at the top: every `.pen-art` state there (resting, pressed, active) must keep `rotate(180deg)`, or the pen spins when tapped. Page options: `src/ui/PageOptions.tsx`.
- Theme: `src/ui/theme.ts` sets `data-theme` on <html> (index.html applies it before load). All colours are CSS tokens (fresh.css, over design.css): neutral charcoal accent (white in dark mode); status green is `--ok`. `src/shell.css` holds the sidebar, account panel, menus and library header. Pages stay white. No emoji in the UI: use `src/ui/Icon.tsx`.
- Menus: use `MenuButton` / `MenuItem` (`src/ui/Menu.tsx`) — every row has an icon. UI wording is formal (no contractions, full sentences in hints and confirmations), "passcode" not "PIN".
- Account (sidebar footer, `src/ui/AccountButton.tsx`): Google name/photo and Drive storage via `about` + summed file sizes (`src/sync/account.ts`, cached in localStorage); the avatar badge shows sync state (`syncTone`). Notebook cards show an upload icon while their pages are dirty.
- Lock screen opens automatically once the stored PIN length (`StoredPin.length`, learned on unlock for older PINs) is typed.
- Sync quick check: `driveChangesToken` meta + Drive changes feed; an idle device makes one small request. A full folder listing still runs on any foreign change, local change, or every 15 min.
- Logo: `scripts/make-icons.mjs` → `npm run icons` (see docs/CHANGE_LOGO.md). The launch screen is a plain background with no logo: `public/launch/{light,dark}-WxH.png` opening images (linked in index.html with prefers-color-scheme, not precached) and the in-app #splash in index.html. The logo is a light tile (coral pen, blue line) with a 1px edge on light backgrounds only (fresh.css). Never tell the user to remove the Home Screen icon without syncing first: iPadOS can delete its data.
- Status bar blur: iPadOS 26+ blurs the top of Home Screen web apps unless an opaque full-width fixed element is there. `#status-strip` in index.html is that element (invisible, gives the status bar its colour). Keep it topmost, do not add fixed elements over the top centre, and do not use the `black-translucent` status bar style.
- Night mode pages (`src/ink/inkTheme.ts`): per notebook `pageTheme`; ink is *displayed* with flipped lightness, stored colours never change. Renderer opacities multiply (`globalAlpha *=`), never assign.
- Page colour: `page.paper` (hex, missing = white; LWW with other page settings, part of `samePageContent`), notebook `paper` = colour of new pages; drawn by `templateStyle(…, paperColor)` and in exports. Night mode pages ignore it. Notebook `cover: true` shows a coloured cover with the name on library cards. New notebook dialog: `src/ui/NewNotebookDialog.tsx` (live preview; a chosen page colour sets `pageTheme` light, Night sets dark).
- Pen line style: `PenSlot.dash` → `settings.penDash` → `stroke.dash` (rendered by `dashPath` for any pen stroke).
- Page sizes (`src/model/pageSizes.ts`): each page has its own width/height; `setPageSize` scales ink by replacing strokes (tombstones). Notebook `pageSize` = size of new pages.
- Locks: app passcode is optional (`pinLock.skipped()`), notebook `lock` = PBKDF2 hash only; unlocked notebooks are kept in memory (`src/security/notebookLock.ts`).
- Selection (`src/ink/selection.ts`): `locked` items aren't selectable/erasable (finger tap, lasso tap or a lasso around only locked items frames them with Unlock / Flatten; planner layout, recognised by tiny `createdAt`, only by long-press); `group` ids select together; align/distribute/flip/regroup always create new strokes.
- Undo/redo (`src/ink/history.ts`, tested with random edits): every ink edit goes through `History.change` in NotebookEditor. Ink that undo restores gets a new id, so steps resolve old ids through `renamed`; never compare stored ids directly. Edits run in one queue that a failed save cannot block.
- Flatten: `stroke.flat` (always with `locked`) = part of the page for good, from the selection menu or long-press > Flatten page. Uses `History.changeForGood`: not undoable, and older steps touching the items are dropped. "To back" stops above flattened items.
- Ruler/protractor (`src/ink/guides.ts`, tested; `src/ui/GuideOverlay.tsx`): client-pixel overlay, never saved; strokes starting near an edge are projected onto it. The ruler has no ends (always past the screen; its middle, the angle dial, stays on screen). The protractor has an arm: lines follow the arm and the flat side (`ray`, `corner` until the direction is clear), the round edge gives arcs. Angles are shown 0-180° counter-clockwise; tap a dial to type one and to choose cm or inches (per device). Only fingers move them: the Pencil landing on one near an edge is handed to the page (`drawOnPage`), and nothing moves while the Pencil is down.
- Links: `stroke.link` (url/page/notebook) + PDF link annotations (`src/ink/links.ts`); exported PDFs keep them.
- Sharing (`src/share/`): view-only snapshot in a separate Drive folder, public via permission; locked notebooks are AES-GCM sealed with the passcode. Viewer route `#/s/<id>` needs `GOOGLE_API_KEY` (docs/SHARING_SETUP.md). A shared folder carries its folder tree (`rootId`, `folders`, notebook `folderId`); older links only have `path`, and the viewer rebuilds the tree from it (`treeOf`).
- Audio (`src/ink/recording.ts`, `RecordingsPanel`): notebook `recordings` (merge = union minus `deletedRecordingIds`), audio in files table, ink stamped with `audio: {rec, t}`.
- Design preview: branch `redesign` is built into `/noteboard/preview/` whenever main deploys. Restore point of the old look: tag `ui-v1`.
- Hidden notes (`src/hidden/`, tested in engine.test.ts): hold the Noteboard title 2 s + passcode. They live encrypted (AES-GCM, random key wrapped by PBKDF2 of the passcode, no recovery) in the Dexie `vault` table and as `data_<id>.bin` in Drive. While open, `db` (a live binding, see `showDatabase`) points at an in-memory Noteboard database (`fake-indexeddb`, a real dependency) and every change is encrypted into `vault` at once; leaving the app closes them. Nothing readable may reach IndexedDB, localStorage, sessionStorage or Google (no OCR, no share links). Code that must always use the normal notes imports `mainDb`.
- Hiding: encrypt + read back first, then one transaction. The item leaves a nameless tombstone (`isHiddenTombstone`), its files go into `goneFiles` (library.json), and only the hiding device (`hiddenHere`) deletes the readable Drive pages, after `syncHidden` uploaded the encrypted ones; pages it has not seen are rescued into "Unsynced notes". Unhiding gives everything new ids and puts it back into its folder (`hiddenFrom`, only in the encrypted library; nearest folder above when that one is gone). Conflicts while closed wait in `vault.incoming`. The gesture is explained only during setup.
- Search (`src/search/`): local `pageText` table (Dexie v4, not synced) per page: handwriting read by Google Drive OCR (`DriveClient.readTextFromImage`: cropped ink JPEG uploaded as a temporary Google Doc outside the Noteboard folder, text exported, doc deleted), typed text boxes, PDF text + runs. `indexer.ts` runs after sync/online/every 5 min, one page at a time, never while writing; local-only and locked notebooks are never sent; locked (planner) strokes aren't OCR'd. Library search shows "In your notes"; the editor has a Find panel.
- PDF text (`src/pdf/pdfText.ts`, tested): copy line / page text (long-press), text in "Copy as text", and the text-aware highlighter (sideways swipe over PDF text → bands snapped to words).
- Zoom writing window (`src/ui/ZoomWindow.tsx`): magnified strip; ink goes through the editor's `onChange` (undo/sync as usual).
- Templates: Cornell / music / isometric are line templates (`templateLines`) drawn as SVG on screen and as lines in exports. Monthly planner (`src/ink/planner.ts`): locked text boxes/lines with page links, without link badges (`.planner-link` over the date; a finger tap anywhere in a day's square opens it).
- Study: notebook `bookmarks` (merged like recordings, `deletedBookmarkIds`), Contents panel, flashcards over tape (`setTapeRevealed`).
- Whiteboard pages: `page.grows`; ink near the right/bottom edge grows the page (merge keeps the larger size). Presentation mode: bars hidden, laser in hand.
- CI annotations (`scripts/ci-run.sh`) are how build errors are read without GitHub login (only while the repo is public) — keep using it for new CI steps. The Pages deploy steps are skipped when the repo is private.
- Public pages for Google's OAuth branding: `site/index.html` (home page) and `site/privacy.html` (+ `pages.css`), Vercel only. The home page pictures (`site/img`) are the real app with made-up notes, taken by `scripts/home-pictures/take.mjs` (never the owner's own notes). Keep the privacy policy true to what the app does: update it whenever the app starts sending data anywhere new or asks for another Google scope.

## Subagents (.claude/agents)
| Agent | Use for |
|---|---|
| `web-architect` | Design, data model changes, module boundaries |
| `ink-engine-engineer` | Pencil input, latency, rendering, tools, shape recognition |
| `library-engineer` | Folders, tags, search, trash, drag & drop, bulk actions |
| `drive-sync-engineer` | Google auth, Drive sync, merge rules, offline, backups |
| `export-engineer` | PDF/PNG export, PDF import & annotation |
| `pwa-ui-engineer` | iPad UX, layout, gestures, accessibility, PWA install/offline |
| `qa-engineer` | Tests and review for data loss / regressions before commits |
