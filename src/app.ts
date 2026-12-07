import {
  collection, query, where, onSnapshot,
  addDoc, updateDoc, deleteDoc, doc, serverTimestamp,
} from "firebase/firestore";
import { signOut, type User } from "firebase/auth";
import { auth, db } from "./firebase";
import {
  type Note, type Tag, type FilterType, type SortOrder, type Draft,
  TL, FL, SORT_LABELS, QUOTES, toTag, tagClass, tagLabel,
} from "./types";
import {
  $, esc, fmtDate, fmtCardDate, initials, firstName, showToast, hideToast, mountToast, undoFromToast, undoPending,
  onBackdropClick, logoMark,
} from "./ui";
import { renderMd, previewMd, markdownText } from "./markdown";
import { parseDraft, parseDrafts, changedFields, isDraftChanged } from "./draft";
import { store } from "./storage";
import {
  TITLE_MAX, BODY_MAX, clip, noteFromSnapshot, restoreData, tidyBody, visibleNotes,
} from "./notes";
import { pendingWritesSynced } from "./offline-cache";
import { SIGN_OUT_AT_KEY } from "./boot";
import { reloadPage } from "./page";
import { saveFocus, restoreFocus, tabbables, trapTarget, type ListFocusConfig, type SavedFocus } from "./focus";

// ── State ─────────────────────────────────────────────────────────────────────
let notes:           Note[]                                = [];
let filter:          FilterType                            = "all";
let searchQuery                                            = "";
let sortOrder:       SortOrder                             = "newest";
let editingId:       string | null                         = null;
let viewId:          string | null                         = null;
let unsubNotes:      (() => void) | null                   = null;
let searchDebounce:  ReturnType<typeof setTimeout> | null  = null;
let quoteTimer:      ReturnType<typeof setInterval> | null = null;
let keyboardHandler: ((e: KeyboardEvent) => void) | null   = null;
let draftKey:        string | null                         = null;
let loadState:       "loading" | "ready" | "failed"        = "loading";
let loadTimer:       ReturnType<typeof setTimeout> | null  = null;
let dbStopped                                              = false; // Firestore shut down in this tab: nothing saves any more
let viewShown:       { id: string; body: string } | null   = null; // what #view-body shows
let dialogReturn:    SavedFocus | null                     = null; // focus target once the open dialog closes
let focusTimer:      ReturnType<typeof setTimeout> | null  = null;
let editOriginal:    Draft | null                          = null; // form values as the edit dialog opened
let editBase:        Note | null                           = null; // the note they came from
let rejectedIndex:   number | null                         = null; // rejected save the new-note dialog shows
let unconfirmed:     Draft[]                               = [];   // saved before Firestore had started (see saveNote)
let overlayOpenedAt                                        = 0;
let lastTap                                                = { at: 0, x: 0, y: 0 }; // last one that changed what's under the pointer
let deleted:         ReturnType<typeof restoreData>[]      = [];   // what the Undo on screen brings back
// Note ids the grid has already shown; only unseen ones play the entrance animation.
let seenIds                                                = new Set<string>();

// Called on every auth change (including sign-out) so listeners and timers
// from a previous session never leak into the next render.
export function teardownApp(): void {
  unsubNotes?.(); unsubNotes = null;
  editOriginal = null; editBase = null; rejectedIndex = null; unconfirmed = []; deleted = []; dbStopped = false;
  overlayOpenedAt = lastTap.at = 0;
  stopLoadTimer();
  if (quoteTimer) { clearInterval(quoteTimer); quoteTimer = null; }
  if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
  document.body.classList.remove("dialog-open");
  if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
  if (keyboardHandler) { document.removeEventListener("keydown", keyboardHandler); keyboardHandler = null; }
  hideToast();
  viewId = null; viewShown = null; editingId = null; draftKey = null; dialogReturn = null; loadState = "loading";
  notes = []; filter = "all"; searchQuery = ""; sortOrder = "newest";
  seenIds = new Set();
}

// Legal links and the reCAPTCHA attribution: App Check keeps running while
// signed in, and hiding the badge (style.css) requires this notice.
const LEGAL_FOOT = `<p class="grid-foot">Protected by reCAPTCHA – the Google
  <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Privacy Policy</a> and
  <a href="https://policies.google.com/terms" target="_blank" rel="noopener">Terms of Service</a> apply.
  · <a href="/datenschutz.html">Datenschutz</a></p>`;

const SKELETONS =
  `<div class="sk-card"><div class="sk-line t"></div><div class="sk-line b"></div><div class="sk-line b2"></div><div class="sk-line g"></div></div>`.repeat(6);

// The grid is rebuilt with innerHTML; these let focus find the same card
// control again (see renderCards / returnFocus).
const CARD_FOCUS: ListFocusConfig = {
  item: ".card", primary: ".card-open", keyed: ["card-open", "card-pin", "card-edit", "card-del"],
};

// Accessible names of the sort button (its text is only "↓ Newest" etc.).
const SORT_NAMES: Record<SortOrder, string> = {
  newest: "Sort: newest first", oldest: "Sort: oldest first", az: "Sort: A–Z",
};

// ── App shell ─────────────────────────────────────────────────────────────────
export function renderApp(root: HTMLElement, user: User): void {
  const av   = esc(initials(user));
  const name = esc(firstName(user));

  // Drafts are per user so the next person signing in on this browser never
  // sees them. The old shared key can't be attributed to anyone, so drop it.
  draftKey = `${DRAFT_KEY}:${user.uid}`;
  store.remove(DRAFT_KEY);

  // Coming from the login (or landing) screen, the focused control is about
  // to disappear; on a plain page load there is nothing to carry over.
  const fromScreen = !!root.querySelector(".login-wrap, .landing");

  document.title = `${FL.all} – Notebook`;
  root.innerHTML = `
    <div class="app">
      <aside class="sidebar">
        <div class="profile">
          <div class="av" aria-hidden="true">${av}</div>
          <div>
            <div class="pname">${name}</div>
            <div class="psub" id="note-count">Loading&#x2026;</div>
          </div>
        </div>
        <nav aria-label="Filters">
          <button type="button" class="ni on" data-filter="all" aria-current="true">All Notes<span class="ncount" data-count="all"></span></button>
          <button type="button" class="ni" data-filter="pinned">Pinned<span class="ncount" data-count="pinned"></span></button>
          <div class="ndiv"></div>
          <button type="button" class="ni" data-filter="work"><span class="ndot" style="background:#a0a09a"></span>Work<span class="ncount" data-count="work"></span></button>
          <button type="button" class="ni" data-filter="ideas"><span class="ndot" style="background:#c09060"></span>Ideas<span class="ncount" data-count="ideas"></span></button>
          <button type="button" class="ni" data-filter="personal"><span class="ndot" style="background:#7080c0"></span>Personal<span class="ncount" data-count="personal"></span></button>
          <div class="ndiv"></div>
          <button type="button" class="ni ni-danger" id="signout-btn">Sign out</button>
        </nav>
        <button type="button" class="mascot" id="mascot" aria-pressed="false" aria-labelledby="mascot-label qb" title="Pause or resume the quotes">
          <span class="sr-only" id="mascot-label">Pause quotes:</span>
          <div class="qbox" id="qb">${esc(QUOTES[0])}</div>
          <svg class="fig" id="fig" width="46" height="60" viewBox="0 0 46 60" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
            <circle class="mbody" cx="23" cy="13" r="11.5"/>
            <circle class="mlight" cx="18.5" cy="11.5" r="2.2"/>
            <circle class="mlight" cx="27.5" cy="11.5" r="2.2"/>
            <circle class="mbody" cx="19" cy="12" r="1.1"/>
            <circle class="mbody" cx="28" cy="12" r="1.1"/>
            <circle class="mlight" cx="19.6" cy="11.3" r=".45"/>
            <circle class="mlight" cx="28.6" cy="11.3" r=".45"/>
            <path class="msmile" d="M 17 16.5 Q 23 21.5 29 16.5" stroke-width="1.6" stroke-linecap="round"/>
            <ellipse class="mblush" cx="15" cy="16" rx="2.5" ry="1.4"/>
            <ellipse class="mblush" cx="31" cy="16" rx="2.5" ry="1.4"/>
            <line class="mlimb" x1="23" y1="24.5" x2="23" y2="42" stroke-width="2.5" stroke-linecap="round"/>
            <line class="mlimb" x1="23" y1="30" x2="12" y2="38" stroke-width="2" stroke-linecap="round"/>
            <line class="mlimb" x1="23" y1="30" x2="34" y2="38" stroke-width="2" stroke-linecap="round"/>
            <line class="mlimb" x1="23" y1="42" x2="15.5" y2="56" stroke-width="2" stroke-linecap="round"/>
            <line class="mlimb" x1="23" y1="42" x2="30.5" y2="56" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
      </aside>

      <main class="main">
        <div class="topbar">
          <div class="topbar-row">
            <h1 class="ptitle" id="ptitle" tabindex="-1">All Notes</h1>
            <div class="topbar-right">
              <button class="mob-av" id="mob-signout" title="Sign out" aria-label="Sign out, ${av}">${av}</button>
            </div>
          </div>
          <div class="searchrow">
            <div class="search-wrap">
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="var(--text-m)" stroke-width="1.5" aria-hidden="true" focusable="false">
                <circle cx="6" cy="6" r="4.5"/><line x1="9.5" y1="9.5" x2="13" y2="13"/>
              </svg>
              <input type="text" id="search-input" placeholder="Search notes&#x2026;" aria-label="Search notes" aria-keyshortcuts="/">
              <button class="search-clear" id="search-clear" title="Clear search" aria-label="Clear search">&#x2715;</button>
              <span class="search-hint" aria-hidden="true">/</span>
            </div>
            <button class="sort-btn" id="sort-btn" aria-label="${SORT_NAMES.newest}">${SORT_LABELS.newest}</button>
          </div>
        </div>

        <!-- Result count after a filter / search change, for screen readers -->
        <div class="sr-only" id="grid-status" role="status" aria-live="polite" aria-atomic="true"></div>

        <div class="grid" id="grid">${SKELETONS}</div>

        <button class="fab" id="fab" aria-label="New note">+</button>

        <!-- Edit / create modal -->
        <div class="ov" id="ov" inert>
          <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <h2 id="modal-title">New note</h2>
            <div class="err-msg" id="err-msg" role="alert"></div>
            <input  type="text" id="nt" placeholder="Title" maxlength="${TITLE_MAX}" aria-label="Title">
            <textarea           id="nb" placeholder="Write something&#x2026;" aria-label="Note text"></textarea>
            <div class="wcount" id="wcount"></div>
            <select             id="ntag" aria-label="Tag">
              <option value="work">Work</option>
              <option value="ideas">Ideas</option>
              <option value="personal">Personal</option>
            </select>
            <label class="pin-row">
              <input type="checkbox" id="npin"> Pin this note
            </label>
            <div class="mbtns">
              <button class="btn"      id="cancel-btn">Cancel</button>
              <button class="btn btnp" id="save-btn">Add note</button>
            </div>
          </div>
        </div>

        <!-- View modal -->
        <div class="ov" id="ov-view" inert>
          <div class="view-modal" role="dialog" aria-modal="true" aria-labelledby="view-title">
            <div class="view-header">
              <div class="view-header-left">
                <span class="ctag" id="view-tag"></span>
                <span class="view-pin-badge" id="view-pin-badge"><span aria-hidden="true">&#x2605; </span>Pinned</span>
              </div>
              <button class="card-btn" id="view-close" title="Close" aria-label="Close">&#x2715;</button>
            </div>
            <h2 class="view-title" id="view-title"></h2>
            <div class="view-body" id="view-body" tabindex="0" role="region" aria-labelledby="view-title"></div>
            <div class="view-footer">
              <span class="view-date" id="view-date"></span>
              <div class="view-actions">
                <button class="btn" id="view-pin-btn" aria-pressed="false"><span aria-hidden="true">&#x2606; </span>Pin</button>
                <button class="btn view-del" id="view-del-btn">Delete</button>
                <button class="btn btnp" id="view-edit">Edit</button>
              </div>
            </div>
          </div>
        </div>

        <nav class="mnav" id="mnav" aria-label="Filters">
          <button class="mn-btn on" data-filter="all" aria-current="true"><span aria-hidden="true">&#x1F4CB;</span>All</button>
          <button class="mn-btn"    data-filter="pinned"><span aria-hidden="true">&#x1F4CC;</span>Pinned</button>
          <button class="mn-btn"    data-filter="work"><span aria-hidden="true">&#x1F4BC;</span>Work</button>
          <button class="mn-btn"    data-filter="ideas"><span aria-hidden="true">&#x1F4A1;</span>Ideas</button>
          <button class="mn-btn"    data-filter="personal"><span aria-hidden="true">&#x1F642;</span>Personal</button>
        </nav>
      </main>
    </div>
  `;

  mountToast(); // the live region must exist before its first message
  bindEvents(user);
  startMascot();
  subscribeToNotes(user);
  if (fromScreen) $("ptitle").focus();
}

// Lower-cased title, markdown source and the text it renders to, per note
// object (a snapshot creates new objects, so edits refresh it).
const searchTexts = new WeakMap<Note, string>();
function searchText(n: Note): string {
  let t = searchTexts.get(n);
  if (t === undefined) {
    t = `${n.title} ${n.body} ${markdownText(n.body)}`.toLowerCase();
    searchTexts.set(n, t);
  }
  return t;
}

// ── Card rendering ─────────────────────────────────────────────────────────────
// `announce`: the user changed the filter or search, so tell screen readers
// how many notes are shown now (#grid-status, a polite live region).
function renderCards(announce = false): void {
  const grid = $<HTMLDivElement>("grid");
  if (!grid) return;
  // A filter/search/sort before the notes arrive (or after they failed to)
  // mustn't swap the skeletons or the Retry button for "Your notebook is empty".
  if (loadState === "loading") return;
  if (loadState === "failed") { showLoadError(); return; }

  // The grid is rebuilt on every search keystroke, filter, pin and snapshot,
  // so only notes it hasn't shown before animate in, and only the first paint
  // staggers. Notes hidden by a filter count as shown: revealing them later
  // isn't new content. Undo re-adds under a new id, so a restored note animates.
  const seenBefore = seenIds;
  seenIds = new Set(notes.map((n) => n.id));

  // innerHTML below destroys a focused card control (pin, delete, a snapshot
  // arriving): put focus back on the same control, or a neighbour, not <body>.
  // Only keyboard focus scrolls, and only if it's in view: a mouse click, or
  // notes syncing after scrolling on, keep the grid where it is.
  const active = grid.contains(document.activeElement) ? document.activeElement : null;
  const saved  = saveFocus(active, grid, CARD_FOCUS);
  const scroll = !!saved?.byKey && inView(saved.el, grid);
  // Search the markdown source and the text it renders to ("**bold**" and "bold").
  const list   = visibleNotes(notes, filter, searchQuery, sortOrder, searchText);
  grid.innerHTML = cardsHtml(list, seenBefore);
  if (saved) restoreFocus(grid, saved, CARD_FOCUS, $("fab"), { preventScroll: !scroll });
  if (announce) $("grid-status").textContent = resultStatus(list.length);
}

function inView(el: HTMLElement, box: HTMLElement): boolean {
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  return a.bottom > b.top && a.top < b.bottom;
}

function resultStatus(count: number): string {
  const n = count === 0 ? "no notes" : count === 1 ? "1 note" : `${count} notes`;
  return searchQuery.trim() ? `Search: ${n} found` : `${FL[filter]}: ${n}`;
}

// `seen`: note ids already shown before this render (see renderCards).
function cardsHtml(list: Note[], seen: ReadonlySet<string>): string {
  if (!list.length) {
    const firstTime = notes.length === 0 && filter === "all" && !searchQuery.trim();
    return (firstTime
      ? `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                     height:240px;gap:10px;grid-column:1/-1;text-align:center">
           <span style="width:44px;height:44px;opacity:.2" aria-hidden="true">${logoMark()}</span>
           <div style="font-size:15px;font-weight:500;color:var(--text-s)">Your notebook is empty</div>
           <div style="font-size:12px;color:var(--text-m);line-height:1.6">
             Tap <strong style="color:var(--text-s)">+</strong> to write your first note
           </div>
         </div>`
      : `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                     height:200px;color:var(--text-m);font-size:13px;gap:8px;grid-column:1/-1">
           <span style="font-size:28px;opacity:.3" aria-hidden="true">&#x1F5D2;</span>
           Nothing here yet
         </div>`) + LEGAL_FOOT;
  }

  // The whole card opens the note on click (grid delegation in bindEvents);
  // .card-open is its keyboard control (inside the card's heading), followed
  // by the card's actions, named after the note: "Delete note: Groceries".
  const firstPaint = seen.size === 0;
  return list.map((n, i) => {
    const id    = esc(n.id);
    const t     = esc(n.title || "Untitled");
    const isNew = !seen.has(n.id);
    const delay = isNew && firstPaint ? ` style="animation-delay:${Math.min(i, 8) * 45}ms"` : "";
    return `
    <div class="card${isNew ? " card-in" : ""}" data-id="${id}"${delay}>
      <h2 class="card-h"><button type="button" class="card-open" data-id="${id}"><span class="ctitle">${esc(n.title)}</span></button></h2>
      <div class="card-actions">
        <button class="card-btn card-pin${n.pinned ? " pinned" : ""}" data-id="${id}" title="${n.pinned ? "Unpin" : "Pin"}" aria-label="Pin note: ${t}" aria-pressed="${n.pinned}">${n.pinned ? "&#x2605;" : "&#x2606;"}</button>
        <button class="card-btn card-edit" data-id="${id}" title="Edit" aria-label="Edit note: ${t}">&#x270E;</button>
        <button class="card-btn card-del"  data-id="${id}" title="Delete" aria-label="Delete note: ${t}">&#x2715;</button>
      </div>
      <div class="cbody">${previewMd(n.body)}</div>
      <div class="cmeta">
        <span class="cdate">${fmtCardDate(n)}</span>
        <span class="ctag ${tagClass(n.tag)}">${esc(tagLabel(n.tag))}</span>
      </div>
    </div>
  `;
  }).join("") + LEGAL_FOOT;
}

// ── View modal ─────────────────────────────────────────────────────────────────
function fillView(n: Note): void {
  $("view-title").textContent = n.title || "Untitled";
  // Only when it changed: a snapshot about another note would otherwise drop
  // the reader's text selection and focus.
  if (viewShown?.id !== n.id || viewShown.body !== n.body) {
    $("view-body").innerHTML = renderMd(n.body || "");
    viewShown = { id: n.id, body: n.body };
  }
  const tagEl = $("view-tag");
  tagEl.className = `ctag ${tagClass(n.tag)}`;
  tagEl.textContent = tagLabel(n.tag);
  $("view-pin-badge").classList.toggle("show", n.pinned);
  const pinBtn = $<HTMLButtonElement>("view-pin-btn");
  pinBtn.innerHTML = n.pinned ? `<span aria-hidden="true">&#x2605; </span>Pinned` : `<span aria-hidden="true">&#x2606; </span>Pin`;
  pinBtn.setAttribute("aria-pressed", String(n.pinned));
  pinBtn.style.color = n.pinned ? "var(--pin)" : "";
  const edited = n.updatedAt && n.createdAt && n.updatedAt.toMillis() > n.createdAt.toMillis();
  $("view-date").textContent = edited
    ? `Edited ${fmtDate(n.updatedAt)}`
    : `Created ${fmtDate(n.createdAt)}`;
}

function openView(id: string): void {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  viewId = id;
  fillView(n);
  $("view-body").scrollTop = $("ov-view").scrollTop = 0; // where the last note was left
  // Afterwards focus goes back to this card: the control that was used, or its title.
  const grid = $("grid");
  const card = [...grid.querySelectorAll<HTMLElement>(".card")].find((c) => c.dataset.id === id);
  const from = card?.contains(document.activeElement) ? document.activeElement : card?.querySelector(".card-open") ?? null;
  dialogReturn = saveFocus(from, grid, CARD_FOCUS);
  showOverlay($("ov-view"), true);
  $("view-close").focus();
}

// `restore` is false when the edit dialog takes over (it inherits dialogReturn).
function closeView(restore = true): void {
  const ov = $("ov-view");
  viewId = null;
  if (!ov?.classList.contains("open")) return;
  showOverlay(ov, false);
  if (restore) returnFocus();
  if (restore && dbStopped) reloadPage();
}

// ── Dialog focus ──────────────────────────────────────────────────────────────
// While a dialog is open everything behind it is inert (no clicks, no Tab
// stops, hidden from screen readers), Tab stays inside the dialog (keydown
// handler) and closing it returns focus to the control that opened it.
const DIALOG_BACKGROUND = ".sidebar, .topbar, #grid, #fab, #mnav";

// A closed overlay is inert right away: its fade-out keeps it visible (and,
// without this, focusable) for another 200 ms.
function showOverlay(ov: HTMLElement, open: boolean): void {
  if (open) overlayOpenedAt = Date.now();
  ov.classList.toggle("open", open);
  ov.inert = !open;
  document.body.classList.toggle("dialog-open", open); // hides the floating theme toggle
  document.querySelectorAll<HTMLElement>(DIALOG_BACKGROUND).forEach((el) => { el.inert = open; });
}

// The second click of a double-click (or double tap) on a card lands in the
// dialog the first one opened, maybe on Delete. Keyboard clicks have detail 0.
function dropStrayClick(e: MouseEvent): void {
  const age = Date.now() - overlayOpenedAt;
  if (e.detail > 0 && age < (e.detail > 1 ? 700 : 300)) { e.stopPropagation(); e.preventDefault(); }
  else noteTap(e);
}

// A double-click's or double tap's second click, on what the first one left
// there: on ✕ or ☆ the next note, on Save or Close a card behind the dialog.
// iOS doesn't count clicks (detail), so also go by time and place.
function noteTap(e: MouseEvent): void { lastTap = { at: Date.now(), x: e.clientX, y: e.clientY }; }
function isSecondClick(e: MouseEvent): boolean {
  return e.detail > 1 || (e.detail > 0 && Date.now() - lastTap.at < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40);
}

function openDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".ov.open [role=dialog]");
}

function returnFocus(): void {
  const saved = dialogReturn;
  dialogReturn = null;
  const fab = $("fab");
  // Opened with the mouse: the card may have moved (pinned), the list shouldn't.
  if (saved) restoreFocus($("grid"), saved, CARD_FOCUS, fab, { preventScroll: !saved.byKey });
  else fab?.focus();
}

function refreshView(): void {
  if (!viewId) return;
  const n = notes.find(x => x.id === viewId);
  if (!n) { closeView(); return; }
  fillView(n);
}

// ── Modal ──────────────────────────────────────────────────────────────────────
// `returnTo`: where focus goes on close; defaults to the currently focused control.
// `rejected`: show the last save the server rejected (see saveNote).
function openModal(id?: string, returnTo?: SavedFocus | null, rejected = false): void {
  const back = returnTo === undefined ? saveFocus(document.activeElement, $("grid"), CARD_FOCUS) : returnTo;
  const n = id ? notes.find((x) => x.id === id) : undefined;
  if (id && !n) { dialogReturn = back; returnFocus(); return; } // deleted meanwhile (e.g. on another device)
  editingId = id ?? null;
  const ntEl   = $<HTMLInputElement>("nt");
  const nbEl   = $<HTMLTextAreaElement>("nb");
  const ntagEl = $<HTMLSelectElement>("ntag");
  const npinEl = $<HTMLInputElement>("npin");
  clearModalError();
  const saveBtn = $<HTMLButtonElement>("save-btn");
  saveBtn.disabled = false;
  if (n) {
    $("modal-title").textContent = "Edit note";
    saveBtn.textContent          = "Save";
    ntEl.value = n.title; nbEl.value = n.body; ntagEl.value = toTag(n.tag); npinEl.checked = n.pinned;
    editOriginal = modalDraft();
    editBase = n;
  } else {
    $("modal-title").textContent = "New note";
    saveBtn.textContent          = "Add note";
    const draft = loadDraft(rejected);
    ntEl.value   = draft?.title  ?? "";
    nbEl.value   = draft?.body   ?? "";
    ntagEl.value = draft?.tag    ?? "work";
    npinEl.checked = draft?.pinned ?? false;
  }
  updateWordCount();
  nbEl.scrollTop = 0;
  dialogReturn = back;
  showOverlay($("ov"), true);
  if (focusTimer) clearTimeout(focusTimer);
  // At once with a keyboard (typing may start right away); on touch screens
  // after the dialog's animation, as it can bring up the on-screen keyboard.
  if (window.matchMedia("(hover:hover)").matches) { ntEl.focus(); return; }
  focusTimer = setTimeout(() => {
    focusTimer = null;
    if ($("ov")?.classList.contains("open")) ntEl.focus();
  }, 210);
}

// The form's values; compared with editOriginal so a Save that changes nothing
// skips the write and closing asks before discarding real edits.
function modalDraft(): Draft {
  return {
    title:  $<HTMLInputElement>("nt").value,
    body:   $<HTMLTextAreaElement>("nb").value,
    tag:    $<HTMLSelectElement>("ntag").value as Tag,
    pinned: $<HTMLInputElement>("npin").checked,
  };
}

// Esc, backdrop and Cancel: edits to an existing note aren't kept as a draft,
// so confirm before throwing them away.
function requestCloseModal(): void {
  if (editingId && editOriginal && isDraftChanged(editOriginal, modalDraft())
      && !confirm("Discard your changes to this note?")) return;
  closeModal();
}

function closeModal(): void {
  editingId = null;
  editOriginal = null;
  editBase = null;
  if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
  const ov = $("ov");
  if (!ov?.classList.contains("open")) return;
  showOverlay(ov, false);
  returnFocus();
  if (dbStopped) reloadPage();
}

// Back on this page from the back/forward cache. Firestore shut itself down
// when the page was left, so nothing saves any more and only a reload helps.
export function resumeApp(): void {
  if (!hasUnsavedText()) { reloadPage(); return; }
  dbStopped = true;
  showModalError(STOPPED_MSG);
}
const STOPPED_MSG = "Can't save in this tab any more. Copy your text, then reload the page.";

// Text in the dialog that a reload would lose (a new note's is a stored draft).
function hasUnsavedText(): boolean {
  if (!$("ov")?.classList.contains("open")) return false;
  const now = modalDraft();
  if (editingId) return !!editOriginal && isDraftChanged(editOriginal, now);
  if (!now.title.trim() && !now.body.trim()) return false;
  const stored = rejectedIndex !== null ? rejectedDrafts()[rejectedIndex] : draftKey && parseDraft(store.get(draftKey));
  return !stored || isDraftChanged(stored, now);
}

function showModalError(msg: string): void { const e = $("err-msg"); e.textContent = msg; e.classList.add("show"); }
function clearModalError(): void { const e = $("err-msg"); e.textContent = ""; e.classList.remove("show"); }

function updateWordCount(): void {
  const el = $("wcount");
  if (!el) return;
  const text  = $<HTMLTextAreaElement>("nb")?.value ?? "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const chars = text.length;
  const over  = tidyBody(text).length - BODY_MAX;
  el.classList.toggle("over", over > 0);
  el.textContent = over > 0 ? `${over.toLocaleString("en-US")} over the limit` : chars > 0 ? `${words} word${words !== 1 ? "s" : ""} · ${chars} char${chars !== 1 ? "s" : ""}` : "";
}

// ── Delete with undo ───────────────────────────────────────────────────────────
function deleteNote(id: string): void {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  const restore = restoreData(n);
  // The cache (and the list) updates immediately, but the promise only settles
  // once the server confirms, which never happens offline, so don't wait on it.
  // Deleting more notes while Undo is on screen adds them to it.
  if (!undoPending()) deleted = [];
  deleted.push(restore);
  const batch = deleted;
  deleteDoc(doc(db, "notes", id)).catch((err) => {
    console.error(err);
    // The note is still there: Undo would duplicate it.
    batch.splice(batch.indexOf(restore), 1);
    if (batch === deleted && !batch.length && undoPending()) hideToast();
    showToast("Couldn't delete — try again");
  });
  showToast(batch.length === 1 ? "Note deleted" : `${batch.length} notes deleted`, () => {
    for (const data of batch) {
      addDoc(collection(db, "notes"), data)
        .catch((err) => { console.error(err); showToast("Couldn't restore the note"); });
    }
  });
}

// ── New-note draft (survives accidental dismiss / reload) ─────────────────────
// Stored per user under `${DRAFT_KEY}:${uid}` (see renderApp).
const DRAFT_KEY = "noteDraft";

function saveDraft(): void {
  if (editingId || !draftKey) return;
  const draft = modalDraft();
  if (rejectedIndex !== null) {
    const list = rejectedDrafts();
    list[rejectedIndex] = draft;
    writeRejected(list);
    return;
  }
  if (!draft.title.trim() && !draft.body.trim()) { store.remove(draftKey); return; }
  store.set(draftKey, JSON.stringify(draft));
}

// Forgets the text in the new-note dialog (saved or discarded).
function clearDraft(): void {
  if (!draftKey) return;
  if (rejectedIndex === null) { store.remove(draftKey); return; }
  const list = rejectedDrafts();
  list.splice(rejectedIndex, 1);
  rejectedIndex = null;
  writeRejected(list);
}

// Sign-out: leaves no unsaved text behind.
function clearAllDrafts(): void {
  rejectedIndex = null;
  if (draftKey) { store.remove(draftKey); store.remove(rejectedKey()); }
}

// The draft for the new-note dialog: the one being written or, if there is
// none or `rejected` asks for it, the latest rejected save.
function loadDraft(rejected: boolean): Draft | null {
  rejectedIndex = null;
  if (!draftKey) return null;
  const draft = parseDraft(store.get(draftKey));
  const list  = rejectedDrafts().filter((d) => d.title.trim() || d.body.trim()); // not ones emptied since
  writeRejected(list);
  const last  = list.findLastIndex((d) => !unconfirmed.some((u) => sameText(u, d)));
  if (last < 0 || (draft && !rejected)) return draft;
  rejectedIndex = last;
  return list[last];
}

// Text of rejected saves, kept apart from the draft so neither overwrites the other.
const rejectedKey = (): string => `${draftKey}:rejected`;
function rejectedDrafts(): Draft[] { return parseDrafts(store.get(rejectedKey())); }
function writeRejected(list: Draft[]): void {
  if (list.length) store.set(rejectedKey(), JSON.stringify(list));
  else store.remove(rejectedKey());
}

const sameText = (a: Pick<Draft, "title" | "body">, b: Pick<Draft, "title" | "body">): boolean =>
  a.title === b.title && a.body === b.body;

// Kept text that turns out to be a note after all.
function dropSavedTexts(): void {
  const isNote = (d: Draft): boolean => notes.some((n) => sameText(n, d));
  unconfirmed = unconfirmed.filter((d) => !isNote(d));
  if (rejectedIndex !== null) return; // the dialog is showing one of the list
  const list = rejectedDrafts();
  const left = list.filter((d) => !isNote(d));
  if (left.length < list.length) writeRejected(left);
}

// The toast's "Open": first leaves whatever dialog is open (asking if that
// would lose edits).
function openRejected(): void {
  if ($("ov").classList.contains("open")) requestCloseModal();
  if ($("ov").classList.contains("open")) return; // kept editing; "+" offers the text later
  closeView();
  openModal(undefined, undefined, true);
}

// ── Save note ─────────────────────────────────────────────────────────────────
// Firestore applies the write to the local cache right away (onSnapshot shows
// it) but only settles the promise once the server confirms, which never
// happens offline. So close the dialog immediately and only report failures,
// keeping the text as a draft so a rejected save doesn't lose it.
function saveNote(user: User): void {
  const btn = $<HTMLButtonElement>("save-btn");
  if (btn.disabled) return; // save already in flight (double-click / Cmd+Enter)
  if (editingId && editOriginal && !isDraftChanged(editOriginal, modalDraft())) { closeModal(); return; }
  if (dbStopped) { showModalError(STOPPED_MSG); return; }
  const title  = clip($<HTMLInputElement>("nt").value.trim(), TITLE_MAX) || "Untitled";
  const body   = tidyBody($<HTMLTextAreaElement>("nb").value);
  const tag    = $<HTMLSelectElement>("ntag").value      as Tag;
  const pinned = $<HTMLInputElement>("npin").checked;
  const values = { title, body, tag, pinned };
  // Only what was edited here: the rest may have changed on another device
  // since the dialog opened, and sending it would undo that.
  const fields = editOriginal ? changedFields(editOriginal, modalDraft()) : [];
  const over   = body.length - BODY_MAX;
  if (over > 0 && (!editingId || fields.includes("body"))) {
    showModalError(`This note is ${over.toLocaleString("en-US")} characters too long. Shorten it or split it into two notes.`);
    return;
  }
  const live   = notes.find((n) => n.id === editingId);
  if (live && editBase && fields.some((k) => live[k] !== editBase![k] && live[k] !== values[k])
      && !confirm("This note was changed somewhere else while you were editing. Replace that version with yours?")) return;
  btn.disabled = true;
  const write = editingId
    ? updateDoc(doc(db, "notes", editingId), {
        ...Object.fromEntries(fields.map((k) => [k, values[k]])), updatedAt: serverTimestamp(),
      })
    : addDoc(collection(db, "notes"), { uid: user.uid, title, body, tag, pinned, createdAt: serverTimestamp() });
  const key = draftKey;
  if (!editingId) clearDraft();
  // Until Firestore has started, the note only exists in memory (its local
  // database may not open at all), so keep the text until the list shows it.
  if (!editingId && loadState !== "ready") {
    unconfirmed.push(values);
    writeRejected([...rejectedDrafts(), values]);
  }
  closeModal();
  if (!navigator.onLine) showToast("Saved offline — will sync when you're back online");
  write.catch((err) => {
    console.error(err);
    if (!key || key !== draftKey) return; // a different user is signed in by now
    unconfirmed = unconfirmed.filter((d) => d !== values);
    if (!rejectedDrafts().some((d) => sameText(d, values))) writeRejected([...rejectedDrafts(), values]);
    showToast("Couldn't save — your text is kept as a draft", openRejected, "Open");
  });
}

// ── Firestore listener ────────────────────────────────────────────────────────
// The first snapshot can take forever: with nothing cached yet, Firestore holds
// back its empty result while a connection that delivers nothing looks healthy.
const LOAD_TIMEOUT_MS = 12_000;

function stopLoadTimer(): void {
  if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
}

function failLoad(): void {
  stopLoadTimer();
  loadState = "failed";
  showLoadError();
}

function subscribeToNotes(user: User): void {
  unsubNotes?.();
  loadState = "loading";
  stopLoadTimer();
  // Keeps listening: notes that arrive later replace the message.
  loadTimer = setTimeout(failLoad, LOAD_TIMEOUT_MS);
  const q = query(collection(db, "notes"), where("uid", "==", user.uid));
  unsubNotes = onSnapshot(
    q,
    { includeMetadataChanges: true }, // to hear when the server confirms an empty list
    (snap) => {
      // Nothing cached and no word from the server isn't an empty notebook yet.
      if (loadState !== "ready" && snap.empty && snap.metadata.fromCache) {
        if (!navigator.onLine) failLoad();
        return;
      }
      if (loadState === "ready" && !snap.docChanges().length) return; // only the sync state changed
      stopLoadTimer();
      loadState = "ready";
      notes = snap.docs.map(noteFromSnapshot);
      dropSavedTexts();
      const el = $("note-count");
      if (el) el.textContent = `Free · ${notes.length} note${notes.length !== 1 ? "s" : ""}`;
      updateNavCounts();
      renderCards();
      refreshView();
    },
    (err) => {
      console.error("Firestore:", err);
      failLoad();
      // Another tab deleted the offline notes (sign-out), which shuts Firestore
      // down here for good: saving would silently do nothing. Only a reload
      // helps; wait with it while a dialog is open (it may hold unsaved text).
      if (err.code === "aborted") {
        dbStopped = true;
        if (!openDialog()) reloadPage();
      }
    },
  );
}

// Listening again isn't enough (Firestore itself may have stopped), so the
// button reloads the page.
function showLoadError(): void {
  const el = $("note-count");
  if (el) el.textContent = "Couldn't load notes";
  const grid = $<HTMLDivElement>("grid");
  if (!grid) return;
  grid.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                     height:200px;color:var(--text-m);font-size:13px;gap:10px;grid-column:1/-1;text-align:center">
       <span style="font-size:28px;opacity:.3" aria-hidden="true">&#x26A0;&#xFE0F;</span>
       ${navigator.onLine ? "Couldn't load your notes." : "You're offline. Your notes show up once you're connected."}
       <button class="btn" id="notes-retry">Reload</button>
     </div>` + LEGAL_FOOT;
}

// ── Filter / sort ─────────────────────────────────────────────────────────────
function updateNavCounts(): void {
  const counts: Record<string, number> = { all: notes.length, pinned: 0, work: 0, ideas: 0, personal: 0 };
  for (const n of notes) {
    if (n.pinned) counts.pinned++;
    if (Object.hasOwn(TL, n.tag)) counts[n.tag]++; // not a legacy "pinned"/"all" tag
  }
  document.querySelectorAll<HTMLElement>(".ncount").forEach((el) => {
    el.textContent = String(counts[el.dataset.count ?? ""] ?? 0);
  });
}

function applyFilter(f: FilterType): void {
  filter = f;
  document.querySelectorAll<HTMLElement>("[data-filter]").forEach((el) => {
    const on = el.dataset.filter === f;
    el.classList.toggle("on", on);
    if (on) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
  });
  const pt = $("ptitle");
  if (pt) pt.textContent = FL[f];
  document.title = `${FL[f]} – Notebook`;
  showFromTop();
}

// After the user changed what the list shows.
function showFromTop(announce = true): void {
  renderCards(announce);
  $("grid").scrollTop = 0;
}

function cycleSortOrder(): void {
  sortOrder = sortOrder === "newest" ? "oldest" : sortOrder === "oldest" ? "az" : "newest";
  const btn = $("sort-btn");
  if (btn) { btn.textContent = SORT_LABELS[sortOrder]; btn.setAttribute("aria-label", SORT_NAMES[sortOrder]); }
  showFromTop(false);
}

// ── Events ────────────────────────────────────────────────────────────────────
function bindEvents(user: User): void {
  document.querySelectorAll<HTMLElement>("[data-filter]").forEach((el) => {
    el.addEventListener("click", () => applyFilter(el.dataset.filter as FilterType));
  });

  // Signing out also removes this account's offline copy of the notes from the
  // device (shared computers). Edits that haven't synced yet only exist in that
  // copy, so ask before deleting them.
  // session.ts then removes the offline copy (in every tab) and reloads into
  // the login screen.
  let signingOut = false;
  async function doSignOut(): Promise<void> {
    if (signingOut) return; // waiting for pending writes can take a few seconds
    signingOut = true;
    try {
      if (!(await pendingWritesSynced()) &&
          !confirm("Some notes haven't synced yet. Signing out now deletes them from this device. Sign out anyway?")) return;
      clearAllDrafts(); // shared computers: don't leave unsaved text behind
      // Tells session.ts in every tab to remove the offline notes (the user
      // just confirmed losing unsynced edits, if there were any).
      try { localStorage.setItem(SIGN_OUT_AT_KEY, String(Date.now())); }
      catch { console.warn("Sign-out marker not saved: site data is blocked"); }
      await signOut(auth);
    } catch (err: unknown) {
      console.error("Sign-out failed:", err);
      store.remove(SIGN_OUT_AT_KEY);
      showToast("Couldn't sign out — try again");
    } finally {
      signingOut = false;
    }
  }

  $("signout-btn").addEventListener("click", () => { void doSignOut(); });
  $("mob-signout").addEventListener("click", () => { if (confirm("Sign out?")) void doSignOut(); });

  $("sort-btn").addEventListener("click", cycleSortOrder);

  function syncSearchUI(): void {
    const si = $<HTMLInputElement>("search-input");
    $("search-clear").classList.toggle("show", !!si.value);
    si.closest(".search-wrap")?.classList.toggle("has-value", !!si.value);
  }
  function clearSearch(): void {
    $<HTMLInputElement>("search-input").value = "";
    searchQuery = "";
    syncSearchUI();
    showFromTop();
  }
  $<HTMLInputElement>("search-input").addEventListener("input", (e) => {
    searchQuery = (e.target as HTMLInputElement).value;
    syncSearchUI();
    if (searchDebounce) clearTimeout(searchDebounce);
    searchDebounce = setTimeout(showFromTop, 120);
  });
  $("search-clear").addEventListener("click", () => {
    clearSearch();
    $<HTMLInputElement>("search-input").focus();
  });

  // Explicit return target: Safari doesn't focus buttons on click.
  $("fab").addEventListener("click", () => openModal(undefined, saveFocus($("fab"), $("grid"), CARD_FOCUS)));
  $("cancel-btn").addEventListener("click", () => {
    if (editingId) { requestCloseModal(); return; }
    clearDraft(); // explicit cancel of a new note discards its draft
    closeModal();
  });
  $("save-btn").addEventListener("click", () => saveNote(user));

  $<HTMLTextAreaElement>("nb").addEventListener("input", () => { updateWordCount(); saveDraft(); });
  $<HTMLInputElement>("nt").addEventListener("input", saveDraft);
  $<HTMLSelectElement>("ntag").addEventListener("change", saveDraft);
  $<HTMLInputElement>("npin").addEventListener("change", saveDraft);

  // Escape is handled by the global handler below (a second handler here would
  // see focus already returned to, e.g., the search box and clear it).
  $("ov").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveNote(user); }
  });
  for (const id of ["ov", "ov-view"]) $(id).addEventListener("click", dropStrayClick, true);
  onBackdropClick($("ov"), requestCloseModal);

  $("view-close").addEventListener("click", () => closeView());
  onBackdropClick($("ov-view"), () => closeView());
  $("view-edit").addEventListener("click", () => {
    const id = viewId, back = dialogReturn;
    closeView(false);
    if (id) openModal(id, back); else returnFocus();
  });
  $("view-pin-btn").addEventListener("click", () => {
    if (!viewId) return;
    const n = notes.find(x => x.id === viewId);
    if (n) updateDoc(doc(db, "notes", n.id), { pinned: !n.pinned }).catch(console.error);
  });
  $("view-del-btn").addEventListener("click", () => {
    const id = viewId;
    closeView();
    if (id) deleteNote(id);
  });

  $<HTMLDivElement>("grid").addEventListener("click", (e) => {
    const t       = e.target as HTMLElement;
    if (t.closest("#notes-retry")) { reloadPage(); return; }
    const editBtn = t.closest<HTMLElement>(".card-edit");
    const delBtn  = t.closest<HTMLElement>(".card-del");
    const pinBtn  = t.closest<HTMLElement>(".card-pin");
    if (isSecondClick(e)) return;
    if (editBtn) {
      openModal(editBtn.dataset.id!, saveFocus(editBtn, $("grid"), CARD_FOCUS));
    } else if (delBtn) {
      noteTap(e);
      deleteNote(delBtn.dataset.id!);
    } else if (pinBtn) {
      noteTap(e);
      const n = notes.find((x) => x.id === pinBtn.dataset.id);
      if (n) updateDoc(doc(db, "notes", n.id), { pinned: !n.pinned }).catch(console.error);
    } else {
      const card = t.closest<HTMLElement>(".card");
      if (card?.dataset.id) openView(card.dataset.id);
    }
  });

  // Global keyboard shortcuts
  keyboardHandler = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      // Keep Tab / Shift+Tab inside an open dialog (aria-modal).
      const dialog = openDialog();
      const to = dialog && trapTarget(dialog, tabbables(dialog), document.activeElement, e.shiftKey);
      if (to) { e.preventDefault(); to.focus(); }
      return;
    }
    const inInput  = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const viewOpen = !!$("ov-view")?.classList.contains("open");
    const editOpen = !!$("ov")?.classList.contains("open");
    if (e.key === "Escape") {
      if (viewOpen) { closeView(); return; }
      if (editOpen) { requestCloseModal(); return; }
      const si = $<HTMLInputElement>("search-input");
      if (si && document.activeElement === si && si.value) { clearSearch(); return; }
    }
    // Undo a delete while its toast is shown (announced with the toast), so
    // keyboard users don't have to Tab to the Undo button in time. Not in a
    // text field (native undo there) or a dialog.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && !inInput && !openDialog()) {
      if (undoFromToast()) e.preventDefault();
      return;
    }
    // Either case (Caps Lock), but not with Shift: Ctrl/Cmd+Shift+N is the browser's.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      if (!editOpen && !viewOpen) openModal();
      return;
    }
    // "/" only while no control has focus – body or a non-interactive focus
    // target such as the page heading (WCAG 2.1.4: a single-key shortcut
    // must not fire on buttons or fields); Ctrl/Cmd+K works everywhere.
    const ae = document.activeElement;
    const searchKey = e.key === "/" && (!ae || ae === document.body || ae.getAttribute("tabindex") === "-1");
    if ((searchKey || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) && !openDialog()) {
      e.preventDefault();
      $<HTMLInputElement>("search-input")?.focus();
    }
  };
  document.addEventListener("keydown", keyboardHandler);
}

// ── Mascot ────────────────────────────────────────────────────────────────────
function startMascot(): void {
  let qi = 0;
  const rotate = (): void => {
    const qb  = $("qb");
    const fig = $("fig");
    if (!qb || !fig) return;
    qb.style.opacity = "0";
    setTimeout(() => {
      qi = (qi + 1) % QUOTES.length;
      qb.textContent   = QUOTES[qi];
      qb.style.opacity = "1";
      fig.classList.add("boing");
      setTimeout(() => fig.classList.remove("boing"), 600);
    }, 290);
  };
  // Auto-rotating text needs a way to stop it (WCAG 2.2.2): the mascot is a
  // pause toggle, and it starts paused for people who prefer reduced motion.
  const btn = $<HTMLButtonElement>("mascot");
  const setPaused = (paused: boolean): void => {
    btn?.setAttribute("aria-pressed", String(paused));
    if (quoteTimer) { clearInterval(quoteTimer); quoteTimer = null; }
    if (!paused) quoteTimer = setInterval(rotate, 4000);
  };
  setPaused(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  btn?.addEventListener("click", () => setPaused(btn.getAttribute("aria-pressed") !== "true"));
}
