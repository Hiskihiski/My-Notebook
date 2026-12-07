import { parseDraft, parseDrafts } from "./draft";
import { store } from "./storage";
import type { Draft } from "./types";

// Texts that aren't notes (yet): new notes being written, and saves that
// haven't been confirmed or were rejected ("kept"). Each has its own
// localStorage key, noteDraft:<uid>:<id>, so tabs don't overwrite each other's.
// The tab using a text holds a Web Lock on its key; the others leave it alone
// until that tab lets go or is closed.
export interface StoredText extends Draft { key: string; kept: boolean; at: number }

const PREFIX = "noteDraft";
let prefix: string | null      = null;       // of the signed-in user's texts
let lastAt                     = 0;
let elsewhere                  = new Set<string>(); // used by another tab
let watching: AbortController | null = null;
const held                     = new Map<string, () => void>(); // used by this tab

export function openTexts(uid: string): void {
  closeTexts();
  store.remove(PREFIX); // an old key shared by all users: nobody's in particular
  prefix = `${PREFIX}:${uid}:`;
  moveOldTexts(`${PREFIX}:${uid}`);
  watching = new AbortController();
  elsewhere = new Set();
  store.keys(prefix).forEach(watch);
  window.addEventListener("storage", (e) => {
    if (e.newValue && prefix && e.key?.startsWith(prefix)) watch(e.key);
  }, { signal: watching.signal });
}

export function closeTexts(): void {
  watching?.abort();
  watching = prefix = null;
  for (const free of held.values()) free();
  held.clear();
}

// Until 2.1.8: one draft for all tabs, and a list of kept texts.
function moveOldTexts(key: string): void {
  const draft = parseDraft(store.get(key));
  const kept  = parseDrafts(store.get(`${key}:rejected`));
  store.remove(key);
  store.remove(`${key}:rejected`);
  for (const d of kept) putText(newTextKey(), d, true);
  if (draft) putText(newTextKey(), draft, false);
}

export function newTextKey(): string { return `${prefix}${Math.random().toString(36).slice(2)}`; }

// Of the user signed in now, rather than one before.
export function isOwnText(key: string): boolean { return prefix !== null && key.startsWith(prefix); }

export function putText(key: string, { title, body, tag, pinned }: Draft, kept: boolean): void {
  if (!isOwnText(key)) return;
  lastAt = Math.max(Date.now(), lastAt + 1); // so the newest is clear
  store.set(key, JSON.stringify({ title, body, tag, pinned, kept, at: lastAt }));
}

export function dropText(key: string): void { if (isOwnText(key)) store.remove(key); }
export function dropAllTexts(): void { if (prefix) store.keys(prefix).forEach(store.remove); }

export function getText(key: string): StoredText | null {
  const raw   = store.get(key);
  const draft = parseDraft(raw);
  if (!raw || !draft) return null;
  const { kept, at } = JSON.parse(raw) as Partial<StoredText>;
  return { ...draft, key, kept: kept === true, at: typeof at === "number" ? at : 0 };
}

// Newest first, without those another tab is using.
export function freeTexts(): StoredText[] { return allTexts().filter((t) => !elsewhere.has(t.key)); }
export function allTexts(): StoredText[] {
  if (!prefix) return [];
  return store.keys(prefix).map(getText)
    .filter((t) => t !== null && !!(t.title.trim() || t.body.trim()))
    .sort((a, b) => b!.at - a!.at) as StoredText[];
}

export function holdText(key: string): void {
  if (!navigator.locks || held.has(key)) return;
  const until = new Promise<void>((resolve) => held.set(key, resolve));
  navigator.locks.request(key, () => {
    const text = getText(key);
    if (text) putText(key, text, text.kept); // tells the other tabs; only now, or they'd find the lock free
    return until;
  }).catch(() => {}); // site data blocked
}

export function releaseText(key: string): void {
  held.get(key)?.();
  held.delete(key);
}

// Counts the text as another tab's until its lock is free, which is right away
// if no tab has it.
function watch(key: string): void {
  if (!navigator.locks || !watching || held.has(key) || elsewhere.has(key)) return;
  const keys = elsewhere;
  keys.add(key);
  const free = (): void => { keys.delete(key); };
  navigator.locks.request(key, { mode: "shared", signal: watching.signal }, free).catch(free);
}
