# Hosting: GitHub Pages and Vercel

The same code runs on two hosts. Each push to `main` updates both:

| Host | Address | Works with a private repo? |
|---|---|---|
| GitHub Pages | https://arafat-siam.github.io/noteboard/ | Only with GitHub Pro (paid) |
| Vercel (free Hobby plan) | https://mynoteboard.vercel.app/ (home page), https://mynoteboard.vercel.app/app/ (the app) | Yes |

Nothing in the code has to change to switch. The build picks its own path: `/noteboard/` on
GitHub Pages, `/app/` on Vercel (`vite.config.ts`). Approving people (section 5) works on Vercel only. You only choose which address you open on the iPad.

> **Important: the two addresses are two separate apps on the iPad.** Safari keeps the notes of
> each website address apart. Notes move from one to the other **only through Google Drive**.
> Follow "Moving to the other address" below. Never delete the old Home Screen icon before
> the new one shows all your notes: iPadOS can delete that icon's notes with it.

---

## 1. Set up Vercel (one time, about 10 minutes)

### 1a. Create the Vercel project
1. Open https://vercel.com/signup.
2. Choose **Hobby** (free), type your name, click **Continue**.
3. Click **Continue with GitHub** and sign in to GitHub. Allow Vercel when asked.
4. On the Vercel dashboard, click **Add New…** → **Project**.
5. Under **Import Git Repository**, find `noteboard`.
   - If it isn't listed: click **Adjust GitHub App Permissions** (or **Install**), choose
     **Only select repositories** → `noteboard` → **Save**, then return to Vercel.
6. Click **Import** next to `noteboard`.
7. **Project Name**: `mynoteboard` (gives the address `mynoteboard.vercel.app`). If a name is
   taken, Vercel uses a different address; use that address everywhere below.
8. **Framework Preset** should say **Vite**. Leave Build and Output settings as they are;
   `vercel.json` in the repo sets them.
9. Open **Environment Variables** and add both values. Copy them from
   https://github.com/arafat-siam/noteboard/settings/variables/actions:
   - Key `VITE_GOOGLE_CLIENT_ID`, value = the same value as `GOOGLE_CLIENT_ID` on GitHub.
   - Key `VITE_GOOGLE_API_KEY`, value = the same value as `GOOGLE_API_KEY` on GitHub.
   
   Use **the same client ID**, not a new one. Noteboard's Drive access (`drive.file`) only sees
   files made by that client ID, so a new ID would see an empty Drive.
10. Click **Deploy**. Wait for "Congratulations". The address is shown on the project page
    under **Domains**.

### 1b. Allow the new address in Google Cloud
Without this, Google sign-in fails on the Vercel address.

1. Open https://console.cloud.google.com/auth/clients (check the project at the top is your Noteboard project).
2. Click your client (**Noteboard web**).
3. **Authorized JavaScript origins** → **Add URI** → `https://mynoteboard.vercel.app`
4. **Authorized redirect URIs** → **Add URI** → `https://mynoteboard.vercel.app/app/` (with the slash at the end),
   and once more → `https://mynoteboard.vercel.app/api/callback` (no slash at the end)
5. Click **Save**. It can take a few minutes to start working.

Keep the `github.io` entries. That way both addresses keep working and you can switch back anytime.

### 1c. Allow the new address for share links (only if you use sharing)
1. Open https://console.cloud.google.com/apis/credentials
2. Click your API key → **Application restrictions** → **Websites** → **Add** →
   `https://mynoteboard.vercel.app/*` → **Done** → **Save**.

### 1d. Check it
Open https://mynoteboard.vercel.app/app/ in Safari on the iPad. You should see an empty library with
**Connect Google Drive**. Don't add it to the Home Screen yet; follow section 2 first.

---

## 2. Moving to the other address (either direction)

Do this once per iPad (and per Mac/PC browser you use).

**In the old app (the icon you use now):**
1. Open it while online. Wait until the account badge shows everything is synced (no upload
   icons on notebook cards).
2. Check for notebooks or folders set to **Keep on this iPad only**. They are **not** in Google
   Drive, so the new app can't get them. Either turn that option off for them and let them
   sync, or use Settings → **Export a full backup**, and in the new app Settings → **Restore from
   a backup** (restoring merges; it overwrites nothing).
3. If you use hidden notes, open them once while online so they are synced too.

**In the new app:**
4. Open the new address in Safari → Share button → **Add to Home Screen**.
5. Open the new icon, set your passcode, and tap **Connect Google Drive**. Wait for the first
   sync to finish.
6. Check that every notebook and folder is there, with its pages.
7. Set your app options again (passcode, toolbar layout, settings). Those are saved per address.
   Toolbar presets come back with sync.

**Only after step 6 looks right:**
8. Remove the old icon from the Home Screen.

Share links you made before point to the old address. They keep working while that address is
online. To be safe, share again from the new app.

---

## 3. Making the repo private (optional)

Do this only after section 2 is done on every device.

1. https://github.com/arafat-siam/noteboard/settings → scroll to **Danger Zone** →
   **Change repository visibility** → **Make private**.
2. On the free GitHub plan, the `github.io` address then stops working. Vercel keeps working.
   CI notices the repo is private and skips the GitHub Pages deploy, so pushes don't fail.
3. To switch back to GitHub Pages later: make the repo public again (or get GitHub Pro), then
   check that https://github.com/arafat-siam/noteboard/settings/pages still shows
   **Source: GitHub Actions**, push any change, and follow section 2 towards the `github.io` address.

What else changes with a private repo:
- GitHub Actions still runs the tests and builds on every push. Private repos get 2,000 free
  minutes a month. The normal build uses a few minutes. The Shell app build (macOS, only when
  `wrapper/` changes) counts 10× per minute.
- Build errors on GitHub need a login to read. Claude reads them with the `gh` command after a
  one-time `gh auth login` on your PC.

---

## 4. Publishing the Google sign-in (optional)

While the Google app is in **Testing**, only the test users you listed can sign in. Publishing
removes that limit. With section 5 set up, only people you approve get in all the same; without it,
anyone with a Google account can sign in. The public pages Google asks for are part of the site:
- Home page: https://mynoteboard.vercel.app/
- Privacy policy: https://mynoteboard.vercel.app/privacy.html

Noteboard asks only for `drive.file`, which Google counts as a non-sensitive permission, so no
security review is needed. The steps are:

1. **Prove you own the address.** Open https://search.google.com/search-console → **Add
   property** → **URL prefix** → `https://mynoteboard.vercel.app/` → **Continue**. Choose
   **HTML tag**, copy the `<meta name="google-site-verification" …>` line and give it to Claude,
   who adds it to the site. After the deploy, click **Verify**. Use the same Google account that
   owns the Google Cloud project.
2. **Branding** (https://console.cloud.google.com/auth/branding): app name `Noteboard`, support
   email, logo (optional; a logo means Google checks the branding before showing it), Application
   home page and privacy policy links (above), **Authorized domains** → `mynoteboard.vercel.app`,
   developer contact email → **Save**.
3. **Audience** (https://console.cloud.google.com/auth/audience) → **Publish app** → **Confirm**.
4. If the Branding page offers **Verify branding**, use it; Google then checks the name, logo
   and pages (usually a few days). Sign-in works for everyone meanwhile.

---

## 5. Approving who may use Noteboard

Visitors choose **Request access** or **Sign in** on the home page and type their e-mail address. Approved people go on to Google; others get the
request form. After Google the address is checked again, because anyone can type any address.

The pictures on the home page show the real app with made-up notes. To take them again after the app's
look changes: `npm run dev`, then `node scripts/home-pictures/take.mjs`.

People ask on the home page; you approve them at https://mynoteboard.vercel.app/admin/ (also in the
app: account button > **Access requests**). Everything here is free. Until all steps are done, sign-in
keeps working the old way and requests are closed.

1. **Google return address:** add `https://mynoteboard.vercel.app/api/callback` as in step 1b.
2. **Client secret:** on the same Google page (your client **Noteboard web**), under **Client
   secrets**, copy the secret. If it is hidden, click **Add secret** and copy the new one.
   This one is a real password: paste it only into Vercel, never into a chat or a file.
3. **Vercel** > project > **Settings** > **Environment Variables**, for **Production**:
   - `GOOGLE_CLIENT_SECRET` = the secret (type **Secret**)
   - `ADMIN_EMAIL` = your own Gmail address (type **Config**)
4. **Database for the list of people:** Vercel > project > **Storage** > **Create Database** >
   **Upstash** > **Redis** > the **Free** plan > connect it to this project, and leave the prefix for the
   variables as it is. It adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` by itself.
5. **Deployments** > **...** on the top row > **Redeploy**.
6. Open the app and sign in once more with your own account. Do the same on each device.
7. Publish the Google app (section 4). In **Testing**, Google ends every sign-in after 7 days and
   lets in only the test users.

How it works: `api/[action].ts` is the whole server. It signs approved people in, and gives the app a
new one-hour Drive token when needed. The long-lived Google key is only in an encrypted cookie on
each device. Notes never pass through it. Changing the client secret signs everyone out once.

**Add from other apps:** each person can create a personal key in the app (account button > **Add from
other apps**) for the "Add to Noteboard" shortcut on an iPad. It needs no extra setup here. While the
Google app is in **Testing**, the sign-in ends after 7 days; signing in again on the device that
created the key makes the shortcut work again.

**Removing somebody:** Noteboard asks the server "still approved?" when it is opened or returned to
(at most every 5 minutes) and every 15 minutes in use. This never involves Google. After a "no", sync
stops and the app shows only "Your access has been removed", with buttons to save a copy of the notes.
Nothing is deleted: approve the person again, and after signing in everything is back. Without an
answer (offline, or a server problem) the app goes on for 7 days. The app's code runs in the browser, so this is a door, not a vault: a skilled person could
get around it, but would only reach their own Drive.

---

## Notes

- **Design preview:** on Vercel the `redesign` branch is published at its own branch address
  (Vercel → project → **Deployments**). That address has its own notes, separate from the main app.
  Vercel asks you to log in to Vercel before showing it. Google sign-in works there only if
  you add that address in step 1b too. Other branches are not built (`scripts/vercel-ignore.sh`).
- **Noteboard Shell (native wrapper):** it opens the address in
  `wrapper/NoteboardShell.swiftpm/Sources/NoteboardShellApp.swift` (`appURL`). Ask Claude to
  change it if you switch hosts and use the Shell. Its zip download exists only on GitHub Pages.
- **Vercel's Hobby plan is for personal, non-commercial use.** If Noteboard ever becomes a paid
  product, it needs Vercel's Pro plan (or GitHub Pro for Pages).
