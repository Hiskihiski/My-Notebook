import { $ } from "./ui";

// The cloud next to the title: whether everything written is on the server.

export type SyncState = "loading" | "saved" | "saving" | "offline" | "waiting" | "draft" | "failed";

const LABELS: Record<SyncState, [short: string, long: string]> = {
  loading: ["",              "Your notes aren't loaded yet"],
  saved:   ["Saved",         "All notes are saved"],
  saving:  ["Saving…",       "Saving your changes"],
  offline: ["Offline",       "You're offline. Everything so far is saved"],
  waiting: ["Not saved yet", "Not saved yet. Keep this tab open until you're back online"],
  draft:   ["Draft",         "You have a note that isn't saved yet. Open it"],
  failed:  ["Not saved",     "A note couldn't be saved. Open it"],
};

// Own drawing: no icon library or external file. style.css shows the part for
// the state and moves it.
const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  <path d="M7 19h10.5a4.5 4.5 0 0 0 .6-8.96A6.5 6.5 0 0 0 5.6 11.2 4 4 0 0 0 7 19z"/>
  <path class="s-up" d="M12 16.5v-5M9.8 13.4 12 11.2l2.2 2.2"/>
  <path class="s-check" d="m9 13.8 2.1 2.1 4-4.2"/>
  <path class="s-slash" d="m4 4 16 17"/>
  <path class="s-mark" d="M12 10.5v3.4M12 16.4v.01"/>
</svg>`;
export const SYNC_BUTTON = `<button type="button" class="sync" id="sync" data-state="loading" aria-label="${LABELS.loading[1]}">${ICON}<span id="sync-text" aria-hidden="true"></span></button>`;

// ── Writes on their way to the server ─────────────────────────────────────────
// navigator.onLine is often wrong, so after this long it counts as no connection.
const SLOW_MS = 8_000;
let open                                                  = 0;
let session                                               = 0; // writes of an earlier one don't count
let slow                                                  = false;
let slowTimer: ReturnType<typeof setTimeout> | null       = null;
let changed: () => void                                   = () => {};

// `fn` runs whenever writesOpen or writesStuck may have changed.
export function startSync(fn: () => void): void { stopSync(); changed = fn; }
export function stopSync(): void {
  session++;
  open = 0; slow = false; shown = null; changed = () => {};
  if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
  if (showTimer) { clearTimeout(showTimer); showTimer = null; }
}

// Counts a write until the server has confirmed or refused it.
export function trackWrite<T>(write: Promise<T>): Promise<T> {
  const mine = session;
  open++;
  slowTimer ??= setTimeout(() => { slow = true; changed(); }, SLOW_MS);
  const done = (): void => {
    if (mine !== session) return;
    open--;
    slow = false; // the server answers
    if (slowTimer) clearTimeout(slowTimer);
    slowTimer = open ? setTimeout(() => { slow = true; changed(); }, SLOW_MS) : null;
    changed();
  };
  write.then(done, done);
  changed();
  return write;
}
export function writesOpen(): boolean { return open > 0; }
export function writesStuck(): boolean { return slow || !navigator.onLine; }

// ── Icon ──────────────────────────────────────────────────────────────────────
// Most saves take a moment only; let the arrow be seen.
const MIN_SAVING_MS = 900;
let shown: SyncState | null                         = null;
let shownAt                                         = 0;
let showTimer: ReturnType<typeof setTimeout> | null = null;

export function showSync(state: SyncState): void {
  if (showTimer) { clearTimeout(showTimer); showTimer = null; }
  if (state === shown) return;
  const wait = shown === "saving" ? shownAt + MIN_SAVING_MS - Date.now() : 0;
  if (wait > 0) { showTimer = setTimeout(() => { showTimer = null; showSync(state); }, wait); return; }
  const btn = $("sync");
  if (!btn) return;
  shown = state; shownAt = Date.now();
  btn.dataset.state = state;
  btn.setAttribute("aria-label", LABELS[state][1]);
  btn.title = LABELS[state][1];
  $("sync-text").textContent = LABELS[state][0];
}
export function syncLabel(): string { return LABELS[shown ?? "loading"][1]; }
