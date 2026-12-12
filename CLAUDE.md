# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Workflow

**Always analyze the codebase and present an execution plan before making code edits.** For anything beyond a trivial one-liner, read the relevant files first, then lay out the plan (files to touch, approach, edge cases) and get user confirmation before editing.

## Commands

- `npm run dev` — Vite dev server (HMR)
- `npm run build` — `tsc` type-check then `vite build` into `dist/` (type errors fail the build)
- `npm run preview` — serve the built `dist/` locally
- `npm run lint` — ESLint (flat config, `typescript-eslint` recommended)
- `npm test` — Vitest unit tests (`src/**/*.test.ts`, jsdom). Single file / test: `npx vitest run --project unit src/markdown.test.ts -t "javascript: links"`
- `npm run test:rules` — Firestore rules tests (`tests/firestore.rules.test.ts`) against the emulator via `firebase emulators:exec` on the `demo-notebook` project (never real data). Needs the Firebase CLI and Java 21+.

`.github/workflows/ci.yml` runs lint, unit tests, build and the rules tests on every push to `main` and every PR. Any change to `firestore.rules` needs matching cases in the rules test; `src/types.test.ts` fails if the tag list in the rules and `TL`/`TC` drift apart, `src/notes.test.ts` if the title/body limits do. `app.ts`/`firebase.ts` initialize Firebase on import, so pull testable logic out into a small module first (see `src/draft.ts`, `src/notes.ts`); DOM code that only needs the `auth`/`db` handles can be tested with `vi.mock("./firebase")` instead (see `src/login.test.ts`). `tsc` type-checks `src/` (including unit tests); `tests/` is only run by Vitest.

Firebase Hosting is wired up (`firebase.json` → `dist/`, project `my-notebook-web` in `.firebaserc`); deploy with `firebase deploy` when needed.

## Environment

`VITE_FIREBASE_API_KEY` must be set in `.env` (copy `.env.example`). The key must be the one Firebase associates with the web app ("Browser key (auto-created by Firebase)" in Cloud Console → Credentials), restricted to the hosting domains + localhost and to Firestore / Identity Toolkit / Token Service / Firebase App Check APIs. Google sign-in's popup (`<authDomain>/__/auth/handler`) reads the key from Firebase's `/__/firebase/init.json`, not from our bundle — so deleting that key breaks Google sign-in even if `.env` holds a valid one. The rest of the Firebase config is hard-coded in `src/firebase.ts` — it's public by design; security is enforced by `firestore.rules` and Firebase Auth, not by hiding identifiers.

**App Check** (reCAPTCHA Enterprise, site key hard-coded in `src/firebase.ts`) is initialized before any other Firebase service. The key's allowed domains are the two production hosts only — never add `localhost`. `npm run dev` uses a debug token instead (set via `VITE_APPCHECK_DEBUG_TOKEN`, or the SDK prints one to the console on first run); register it in the Firebase console under App Check → Apps → Manage debug tokens, or dev requests fail once enforcement is on. Production builds never contain a debug token. The SDK loads reCAPTCHA's script only once; `src/recaptcha-retry.ts` fetches it again after a failure (otherwise every Firebase request waits until a reload). The API key must allow the Firebase App Check API, and the CSP must allow `www.google.com/recaptcha/` (script, frame **and** connect — enterprise.js calls `/recaptcha/enterprise/clr` from the page), `www.gstatic.com/recaptcha/` and `content-firebaseappcheck.googleapis.com`. The reCAPTCHA badge is hidden via CSS, which is only allowed because the login screen shows the reCAPTCHA attribution (`.recaptcha-note`) — keep it.

## Architecture

Single-page app, no framework. Everything is vanilla TS talking to Firebase directly. Rendering is `innerHTML` template strings; there is no virtual DOM. All source is in `src/`; all CSS is in `src/style.css`.

**Entry & boot (`src/main.ts`, `src/boot.ts`)** — mounts to `#app`. `main.ts` must stay free of Firebase imports: a first-time visitor's landing page loads only `main.ts` + `landing.ts`, so no App Check/reCAPTCHA request, cookie or Firebase IndexedDB exists before they click "Get started" (privacy, § 25 TDDDG). Firebase starts via `import("./session")` when (`boot.ts`):
- "Get started" is clicked → login screen,
- `signedIn` is `"1"` in `localStorage`, or in `sessionStorage` for a tab-only session (set/cleared by `session.ts` on every auth change),
- the URL is an email sign-in link, or `sessionStorage["pendingGoogleRedirect"]` is set (`login.ts` sets it before `signInWithRedirect`),
- or `hasPersistedAuthUser()` finds a Firebase auth user in IndexedDB (sessions from before the flag existed; it never creates the DB).

**Auth routing (`src/session.ts`, own chunk)** — listens on `onAuthStateChanged`. Three top-level screens, chosen by auth state:
- `renderLanding` (first-load, signed-out) → marketing screen
- `renderLogin` (subsequent signed-out) → Google / email+password / email-link flows
- `renderApp` (signed-in) → the notebook UI

The `isFirstAuthLoad` flag exists so a failed email-link sign-in surfaces on the login screen rather than the landing page. `session.ts` also handles the email-link completion path (`isSignInWithEmailLink` → `signInWithEmailLink`), stripping the `oobCode` from the URL either way, and `getRedirectResult`.

**App shell (`src/app.ts`)** — holds all app state as module-level `let`s (`notes`, `filter`, `searchQuery`, `sortOrder`, `editingId`, `viewId`, `unsubNotes`, timers, keyboard handler). **`teardownApp()` must be called on every auth change** (including sign-out) — it unsubscribes the Firestore listener, clears timers, removes the global keydown handler, and resets state. Adding new listeners/timers means adding matching cleanup in `teardownApp`.

Dialogs (`#ov`, `#ov-view`) are `role="dialog"`/`aria-modal`; while one is open the rest of the app is `inert`, Tab is trapped (`trapTab` in `src/focus.ts`) and focus returns to the opener on close. `renderCards()` rebuilds the grid with `innerHTML`, so it saves and restores keyboard focus (`saveFocus`/`restoreFocus`) — keep that when adding re-renders.

Notes are read via a live `onSnapshot` on `collection("notes") where uid == user.uid`, mapped through `noteFromSnapshot` (`src/notes.ts`), which reads pending server timestamps as estimates and coerces fields older app versions wrote differently. An empty result from the cache doesn't count as loaded (the server may be out of reach); `LOAD_TIMEOUT_MS` then shows the error. Filtering/sorting is client-side (`visibleNotes`): pinned notes always float to the top, then newest/oldest/A–Z. Deletes are optimistic-with-undo via a toast (see `deleteNote`; the toast in `ui.ts` is a permanent `role=status` live region, Undo also works with Ctrl/Cmd+Z) — the doc is deleted immediately and re-`addDoc`'d from `restoreData` if Undo is pressed (this generates a *new* doc id; `restoreData` makes legacy notes pass today's create rules).

Writes (`saveNote`, `deleteNote`) are **not awaited**: Firestore applies them to the local cache immediately (so `onSnapshot` updates the list) but only settles the promise once the server confirms, which never happens offline. The UI closes/confirms right away and only a `.catch` reports failures; keep new writes on that pattern or offline saves hang.

**Notes are only on the server** (since 2.2.0): Firestore uses `memoryLocalCache`, so every visit loads them fresh and nothing about them outlives the tab. Don't bring back a persistent cache or put note content in `localStorage`. Up to 2.1.9 there was an offline copy in IndexedDB. `src/old-copy.ts` (Firebase-free, `checkOldCopy` runs on every visit) deletes it, unless its `mutations` store has edits that never reached the server: then `firebase.ts` opens it once more (`cacheOnDevice`), and after sign-in `session.ts` uploads them, deletes the copy and reloads. If that fails (offline) the app runs on the old copy until the next start. `localStorage["offlineNotesLeft"]` marks a copy that must be deleted whatever is in it (after a sign-out; deleting can hang while another tab holds it).

`src/sync.ts` is the cloud icon next to the title. Every write must go through `trackWrite`, which counts it until the server answers; `updateSync` in `app.ts` picks the state. `guardLeaving` (`src/page.ts`) makes the browser ask before closing while something is unsaved; our own reloads go through `reloadPage`, which skips that.

Signing out (`doSignOut`) asks first if writes haven't synced (`pendingWritesSynced` in `src/offline-cache.ts`), sets `localStorage["signOutAt"]` (`<time>:<uid>`, plus `:tab` for a tab-only session) and calls `signOut`. `session.ts` handles every signed-in → signed-out transition by reloading straight into the login screen (`sessionStorage["justSignedOut"]`), which clears the notes from memory. Other tabs with the same account do the same on the `storage` event for `signOutAt`. When a page comes back from the back/forward cache, `resumeApp` reloads it to get the current notes (unless something is unsaved). Editing an existing note keeps no draft; closing the dialog with changes (Esc, backdrop, Cancel) asks before discarding (`isDraftChanged`). Search matches the markdown source and its rendered text (`markdownText`).

Unsaved new-note text is persisted to `sessionStorage` on every input so a reload or accidental dismiss doesn't lose work (`src/draft-store.ts`, one key per text: `noteDraft:<uid>:<id>`). It's gone when the tab closes, and all are dropped on explicit sign-out. Drafts are only for **new** notes, but every save, edits included, also keeps its text (`kept: true`) until the server confirms it, because a reload would lose it; if the save fails, or a reload came first, it stays, and the sync icon and "+" offer it. Saving an edit only writes the fields changed in the dialog, and asks first if another device changed the same field meanwhile.

**Login (`src/login.ts`)** — one file with all three auth methods and a client-side brute-force guard (`src/bruteforce.ts`, 3 attempts per address, case-insensitive → 60s lockout, one countdown timer for the address on screen). The guard is UX only; Firebase enforces the real rate limit. Sign-in errors go through `src/auth-errors.ts`, because the SDK's messages are only codes. "Stay signed in" (`src/stay.ts`) is off by default: the session then lives in `sessionStorage` and ends with the tab (so a second tab needs its own sign-in). `staySignedIn()` isn't awaited in click handlers, because Safari blocks popups that don't open right at the click. `firebase.ts` lists `browserSessionPersistence` first for the same reason, except on the way back from a Google redirect with the box ticked (`sessionStorage["staySignedIn"]`). The email-link flow writes `emailForSignIn` (address, time and that choice) to `localStorage` so `main.ts` can complete the sign-in without re-prompting on the same device. Phone/SMS sign-in was removed: it needs the paid Blaze plan (`BILLING_NOT_ENABLED` on Spark).

**Data model (`src/types.ts`)** — `Note { id, uid, title, body, tag: "work"|"ideas"|"personal", pinned, createdAt, updatedAt? }`. `TC`/`TL`/`FL`/`SORT_LABELS` are the display maps; keep them in sync if tags change. `firestore.rules` restricts every op to the note's owner and also validates the schema: creates must have exactly these fields (`updatedAt` optional) with `uid == request.auth.uid`, title ≤ 200 / body ≤ 20000 chars, a known tag, and a Firestore auto-ID; updates may only touch `title/body/tag/pinned/updatedAt`, so `uid` is immutable. Adding a field to `Note` means updating the rules too, or writes get rejected. `createdAt` is only checked to be a timestamp because Undo re-creates notes with their original timestamps.

**Markdown (`src/markdown.ts`)** — `renderMd` uses `marked` (`breaks: true, gfm: true`) and pipes through `DOMPurify.sanitize`. Only the formatting tags listed there count as HTML; anything else in angle brackets (`<Name>`, `<script>`) is shown as text, because it would vanish or swallow the rest of the note. Never render note content without sanitizing. `previewMd` is a cheaper regex-only preview used in the card list; it escapes HTML manually and only surfaces bold/italic.

**Mascot quotes (`src/types.ts`)** — `QUOTE_GROUPS` holds the phrase groups and `ACTIVE_QUOTE_GROUP` picks one at build time; there is no switch in the UI. `startMascot` rotates `QUOTES` the same way for every group. The `personal` phrases name real people, so they are **never committed**: they come from `VITE_MASCOT_PERSONAL_QUOTES` in `.env` (`"phrase one|phrase two"`, parsed by `parseQuotes`) and only end up in the bundle while `ACTIVE_QUOTE_GROUP` is `"personal"`; without the env value the default phrases show. Never put real names in source, tests, commit messages or PR descriptions.

**Utilities (`src/ui.ts`)** — `$()` is a typed `getElementById`; `esc()` is HTML-escape. Theme is stored in `localStorage["theme"]` and toggled via a floating `#theme-toggle` button injected into `<body>`.

## PWA

`firebase.json` sets a Content-Security-Policy plus X-Frame-Options/nosniff/Referrer-Policy/Permissions-Policy on every path **except `/__/*`** (regex `^(/(_?|[^_][\s\S]*|_[^_][\s\S]*)|404\.html)$`, RE2, newline-safe because Hosting decodes %-escapes) — never on plain `/**`, because Firebase serves the Google sign-in handler from `/__/auth/*` on our own domain and those headers would break it. There is **no catch-all rewrite**: the app only lives at `/` (no router), unknown paths get `public/404.html` with a real 404 status, and `/.well-known/security.txt` is rewritten to `/security.txt`. The service worker's `navigateFallbackAllowlist` keeps it that way offline/online (only `/` and `/index.html` fall back to the app shell; `404.html` is not precached because its 404 status would fail the install). Loading anything from a new external host (script, API, iframe, image host is already `https:`) means extending the CSP. Don't add `Cross-Origin-Opener-Policy` (breaks `signInWithPopup`) or `Referrer-Policy: no-referrer` (the API key's website restriction checks the referrer). `/assets/**`, `index.html`, `sw.js`, `registerSW.js` and the manifest are `no-cache`. Don't cache `/assets/**` long despite the hashed names: the header also applies to 404s, and right after a deploy new files can briefly be missing, so a browser would keep that 404 (repeat visits load from the service worker anyway).

`vite-plugin-pwa` with `registerType: "autoUpdate"` generates a service worker. `workbox.skipWaiting`/`clientsClaim` are set explicitly because the plugin only adds them with `injectRegister: "auto"`, and we use `"script-defer"`; without them a deploy waits until every tab of the app is closed (`src/pwa.test.ts` guards this). Open tabs keep their code until the next load; if one needs a chunk that is gone, `main.ts` shows the "Try again" screen, which reloads. `navigateFallbackDenylist: [/^\/__/]` keeps Firebase Auth/Firestore endpoints out of the SW cache — don't broaden the precache glob to include those paths. The app shell opens offline, but notes need a connection.

## Conventions

- Any user-supplied string interpolated into a template literal must go through `esc()`; note bodies must go through `renderMd`/`previewMd`, never raw interpolation.
- TS is strict-ish: `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`, `erasableSyntaxOnly`. Prefix intentionally-unused params with `_` (ESLint `argsIgnorePattern: "^_"`).
- Go through `store`/`tabStore` (`src/storage.ts`) rather than `localStorage`/`sessionStorage` directly: they throw when the browser blocks site data, which used to stop the app from starting.
- Theme variables are `--text-s/--text-m/--pin/--err` etc.; prefer them over hard-coded colors.
- `firebase` is pinned to exactly `12.14.0`: from 12.15 on, Firestore bundles `re2js` (~56 kB gzip, unused here), growing the main chunk ~37%. Compare bundle size before raising the pin.
- `.claude/skills/emil-design-eng/` is a vendored skill tracked by `skills-lock.json`; don't edit it by hand.
