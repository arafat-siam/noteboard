# Changing the Noteboard logo

The logo is drawn once, as code, in `scripts/make-icons.mjs` (the `logo()` function). One command
turns it into every icon the app needs:

| File | Used for |
|---|---|
| `public/icon.svg` | Browser tab icon and the launch screen logo |
| `public/apple-touch-icon.png` | Icon on the iPad Home Screen |
| `public/icon-192.png`, `public/icon-512.png` | App icon in the install manifest |
| `wrapper/.../AppIcon.png` | The optional native shell app |

## Easiest way

Ask Claude: "change the logo to …" (describe it, or attach a picture). Claude edits `logo()` in
`scripts/make-icons.mjs` and runs `npm run icons`.

## Doing it yourself

1. Open `scripts/make-icons.mjs` and replace the SVG inside the `logo()` function with your design
   (keep the 1024 × 1024 canvas). Any vector editor (Figma, Inkscape, Illustrator) can export SVG.
2. In a terminal in the project folder run `npm run icons`.
3. Commit and push. GitHub Actions publishes the site in a few minutes.

## On the iPad

The logo inside the app updates by itself. The icon on the Home Screen does not: iPadOS keeps the
one from the day the app was added.

**Removing the Home Screen icon can delete the notes stored on the iPad.** They are only safe if
they are already in Google Drive. Keeping the old icon does no harm, so change it only if you want to:

1. Open Noteboard, tap your account at the bottom of the sidebar, and check that you are signed in to
   Google Drive and that everything is synced. Notes set to **Keep on this iPad only** are never in
   Drive: export those first. Hidden notes need to be synced as well.
2. Check from a second place, for example by opening the site on a computer and signing in with the
   same Google account. Your notes should all be there.
3. Open the site in Safari → Share → **Add to Home Screen**. This adds a second icon with the new logo.
4. Open the new one, sign in to Google Drive and wait until your notes have arrived.
5. Only then press and hold the old icon → **Remove App**.
