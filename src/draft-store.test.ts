import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  openTexts, closeTexts, newTextKey, isOwnText, putText, dropText, dropAllTexts, getText, allTexts,
} from "./draft-store";
import type { Draft } from "./types";

const text = (title: string): Draft => ({ title, body: "", tag: "work", pinned: false });
const titles = (list: Draft[]) => list.map((t) => t.title);
const put = (title: string, kept = false): string => { const key = newTextKey(); putText(key, text(title), kept); return key; };

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); openTexts("alice"); });
afterEach(() => { closeTexts(); });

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
    expect(sessionStorage).toHaveLength(0);
  });

  it("can't be written any more once signed out", () => {
    const key = newTextKey();
    closeTexts();
    putText(key, text("late"), true);
    expect(sessionStorage).toHaveLength(0);
  });

  it("can be dropped after signing out", () => {
    put("secret");
    closeTexts();
    dropAllTexts();
    expect(sessionStorage).toHaveLength(0);
  });

  it("take over what older versions stored on the device, and leave nothing there", () => {
    localStorage.setItem("noteDraft", JSON.stringify(text("anyone's")));
    localStorage.setItem("noteDraft:alice", JSON.stringify(text("draft")));
    localStorage.setItem("noteDraft:alice:rejected", JSON.stringify([text("first"), text("second")]));
    localStorage.setItem("noteDraft:alice:x", JSON.stringify({ ...text("newer"), kept: true, at: 5 }));
    localStorage.setItem("noteDraft:bob:y", JSON.stringify({ ...text("bob's"), kept: true, at: 5 }));
    localStorage.setItem("theme", "dark");
    openTexts("alice");
    expect(allTexts().map((t) => [t.title, t.kept])).toEqual([["newer", true], ["draft", false], ["second", true], ["first", true]]);
    expect({ ...localStorage }).toEqual({ theme: "dark" });
    openTexts("alice");
    expect(allTexts()).toHaveLength(4);
  });

  it("survive unusable entries", () => {
    for (const [i, raw] of ["{not json", "[]", "null", JSON.stringify(text("  "))].entries()) sessionStorage.setItem(`noteDraft:alice:${i}`, raw);
    expect(allTexts()).toEqual([]);
    expect(getText("noteDraft:alice:0")).toBeNull();
  });
});
