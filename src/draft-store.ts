import { parseDraft, parseDrafts } from "./draft";
import { store, tabStore } from "./storage";
import type { Draft } from "./types";

// Texts that aren't on the server (yet): new notes being written, and saves
// that haven't been confirmed or failed ("kept"). They survive a reload, but
// not closing the tab: sessionStorage, one key each, noteDraft:<uid>:<id>.
export interface StoredText extends Draft { key: string; kept: boolean; at: number }

const PREFIX = "noteDraft";
let prefix: string | null = null; // of the signed-in user's texts
let lastAt                = 0;

export function openTexts(uid: string): void {
  prefix = `${PREFIX}:${uid}:`;
  moveOldTexts(`${PREFIX}:${uid}`);
  // Whatever else is there belongs to someone who used this browser before.
  store.keys(PREFIX).forEach(store.remove);
  for (const k of tabStore.keys(PREFIX)) if (!isOwnText(k)) tabStore.remove(k);
}

export function closeTexts(): void { prefix = null; }

// Until 2.1.9 they were in localStorage (until 2.1.8 one draft and a list).
function moveOldTexts(key: string): void {
  const kept  = parseDrafts(store.get(`${key}:rejected`));
  const draft = parseDraft(store.get(key));
  for (const d of kept) putText(newTextKey(), d, true);
  if (draft) putText(newTextKey(), draft, false);
  const texts = store.keys(`${key}:`).map((k) => parseText(k, store.get(k))).filter((t) => t !== null);
  for (const t of texts.sort((a, b) => a.at - b.at)) putText(t.key, t, t.kept);
}

export function newTextKey(): string { return `${prefix}${Math.random().toString(36).slice(2)}`; }

// Of the user signed in now, rather than one before.
export function isOwnText(key: string): boolean { return prefix !== null && key.startsWith(prefix); }

export function putText(key: string, { title, body, tag, pinned }: Draft, kept: boolean): void {
  if (!isOwnText(key)) return;
  lastAt = Math.max(Date.now(), lastAt + 1); // so the newest is clear
  tabStore.set(key, JSON.stringify({ title, body, tag, pinned, kept, at: lastAt }));
}

export function dropText(key: string): void { if (isOwnText(key)) tabStore.remove(key); }
// This tab only ever holds one user's (openTexts).
export function dropAllTexts(): void { tabStore.keys(PREFIX).forEach(tabStore.remove); }

export function getText(key: string): StoredText | null { return parseText(key, tabStore.get(key)); }
function parseText(key: string, raw: string | null): StoredText | null {
  const draft = parseDraft(raw);
  if (!raw || !draft) return null;
  const { kept, at } = JSON.parse(raw) as Partial<StoredText>;
  return { ...draft, key, kept: kept === true, at: typeof at === "number" ? at : 0 };
}

// Newest first.
export function allTexts(): StoredText[] {
  if (!prefix) return [];
  return tabStore.keys(prefix).map(getText).filter((t) => t !== null)
    .filter((t) => t.title.trim() || t.body.trim()).sort((a, b) => b.at - a.at);
}
