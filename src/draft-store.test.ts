import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  openTexts, closeTexts, newTextKey, isOwnText, putText, dropText, dropAllTexts, getText, freeTexts, allTexts, holdText, releaseText,
} from "./draft-store";
import type { Draft } from "./types";

const text = (title: string): Draft => ({ title, body: "", tag: "work", pinned: false });
const titles = (list: Draft[]) => list.map((t) => t.title);
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const put = (title: string, kept = false): string => { const key = newTextKey(); putText(key, text(title), kept); return key; };

beforeEach(() => { localStorage.clear(); openTexts("alice"); });
afterEach(() => { closeTexts(); vi.unstubAllGlobals(); });

describe("stored texts", () => {
  it("are kept apart, newest first", () => {
    const one = put("one");
    put("two", true);
    put("three");
    expect(titles(allTexts())).toEqual(["three", "two", "one"]);
    putText(one, text("one again"), false);
    expect(titles(allTexts())).toEqual(["one again", "three", "two"]);
    dropText(one);
    expect(allTexts().map((t) => [t.title, t.kept])).toEqual([["three", false], ["two", true]]);
  });

  it("belong to one user", () => {
    const key = put("secret");
    openTexts("alice2"); // a uid that starts the same
    expect(allTexts()).toEqual([]);
    expect(isOwnText(key)).toBe(false);
    dropText(key);
    dropAllTexts();
    openTexts("alice");
    expect(titles(allTexts())).toEqual(["secret"]);
    dropAllTexts();
    expect(localStorage).toHaveLength(0);
  });

  it("can't be written any more once signed out", () => {
    const key = newTextKey();
    closeTexts();
    putText(key, text("late"), true);
    expect(localStorage).toHaveLength(0);
  });

  it("take over what older versions stored", () => {
    localStorage.setItem("noteDraft", JSON.stringify(text("anyone's")));
    localStorage.setItem("noteDraft:alice", JSON.stringify(text("draft")));
    localStorage.setItem("noteDraft:alice:rejected", JSON.stringify([text("first"), text("second")]));
    openTexts("alice");
    expect(allTexts().map((t) => [t.title, t.kept])).toEqual([["draft", false], ["second", true], ["first", true]]);
    expect(localStorage).toHaveLength(3);
    openTexts("alice");
    expect(allTexts()).toHaveLength(3);
  });

  it("survive unusable entries", () => {
    for (const [i, raw] of ["{not json", "[]", "null", JSON.stringify(text("  "))].entries()) localStorage.setItem(`noteDraft:alice:${i}`, raw);
    expect(allTexts()).toEqual([]);
    expect(getText("noteDraft:alice:0")).toBeNull();
  });
});

// Locks as the browser hands them out, shared by all tabs.
function fakeLocks() {
  const exclusive = new Map<string, Promise<unknown>>();
  return {
    async request(name: string, a: LockOptions | (() => unknown), b?: () => unknown) {
      const fn = (b ?? a) as () => unknown;
      while (exclusive.has(name)) await exclusive.get(name);
      const run = Promise.resolve(fn());
      if (!b) exclusive.set(name, run.then(() => exclusive.delete(name)));
      return run;
    },
  };
}

describe("a text another tab is using", () => {
  let locks: ReturnType<typeof fakeLocks>;
  let letGo: () => void;
  const KEY = "noteDraft:alice:x";
  const wrote = (value: string | null) => window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: value }));
  beforeEach(() => {
    locks = fakeLocks();
    vi.stubGlobal("navigator", { ...navigator, locks });
    localStorage.setItem(KEY, JSON.stringify(text("theirs")));
    void locks.request(KEY, () => new Promise<void>((r) => { letGo = r; }));
  });

  it("is left alone until that tab is done, whether it was there first or not", async () => {
    openTexts("alice");
    await flush();
    expect(freeTexts()).toEqual([]);
    letGo();
    await flush();
    expect(titles(freeTexts())).toEqual(["theirs"]);

    void locks.request(KEY, () => new Promise<void>((r) => { letGo = r; }));
    wrote("…");
    expect(freeTexts()).toEqual([]);
    await flush();
    letGo();
    await flush();
    expect(titles(freeTexts())).toEqual(["theirs"]);
  });

  it("is free if nobody has it", async () => {
    letGo();
    await flush();
    openTexts("alice");
    await flush();
    expect(titles(freeTexts())).toEqual(["theirs"]);
  });

  it("is announced to the others once it's locked", async () => {
    openTexts("alice");
    const stored = vi.spyOn(Storage.prototype, "setItem");
    holdText(KEY);
    await flush();
    expect(stored).not.toHaveBeenCalled();
    letGo();
    await flush();
    expect(stored).toHaveBeenCalledOnce();
    expect(stored.mock.calls[0][0]).toBe(KEY);
    stored.mockRestore();
  });

  it("is let go of when the dialog closes, or on sign-out", async () => {
    letGo();
    await flush();
    openTexts("alice");
    const free = vi.fn();
    const tryIt = async () => { void locks.request(KEY, { mode: "shared" }, free); await flush(); };
    holdText(KEY);
    await flush();
    wrote("…"); // our own doesn't count as another tab's
    expect(titles(freeTexts())).toEqual(["theirs"]);
    await tryIt();
    expect(free).not.toHaveBeenCalled();
    releaseText(KEY);
    await flush();
    expect(free).toHaveBeenCalledOnce();
    holdText(KEY);
    await flush();
    await tryIt();
    closeTexts();
    await flush();
    expect(free).toHaveBeenCalledTimes(2);
  });
});
