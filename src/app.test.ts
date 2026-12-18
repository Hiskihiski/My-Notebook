import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { User } from "firebase/auth";
import type { Timestamp } from "firebase/firestore";

// app.ts only needs these handles and calls; mocking them keeps Firebase from
// starting and lets the tests play the Firestore listener.
const fb = vi.hoisted(() => ({ cacheOnDevice: false }));
vi.mock("./firebase", () => ({ auth: {}, db: {}, get cacheOnDevice() { return fb.cacheOnDevice; } }));
vi.mock("firebase/auth", () => ({ signOut: vi.fn(() => Promise.resolve()) }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})), query: vi.fn(() => ({})), where: vi.fn(),
  doc: vi.fn((_db: unknown, _path: string, id: string) => ({ id })),
  onSnapshot: vi.fn(), addDoc: vi.fn(), updateDoc: vi.fn(), deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(() => "SERVER_TS"),
}));
vi.mock("./offline-cache", () => ({ pendingWritesSynced: vi.fn(() => Promise.resolve(true)) }));

import { signOut } from "firebase/auth";
import { addDoc, deleteDoc, onSnapshot, updateDoc } from "firebase/firestore";
vi.mock("./page", () => ({ reloadPage: vi.fn(), guardLeaving: vi.fn() }));
vi.mock("./stay", () => ({ isTabSession: () => false }));
import { renderApp, resumeApp, teardownApp } from "./app";
import { guardLeaving, reloadPage } from "./page";
import { QUOTES } from "./types";

type Doc = Record<string, unknown> & { id: string };
type Listener = (snap: {
  docs: { id: string; data: () => object }[]; empty: boolean; metadata: { fromCache: boolean }; docChanges: () => unknown[];
}) => void;

const ts = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) }) as unknown as Timestamp;
const el = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const alice = { uid: "alice", displayName: "Ada Lovelace", email: "ada@example.com" } as User;

let emit: Listener;
const unsub = vi.fn();
let root: HTMLElement;

function send(...docs: Doc[]): void { snapshot(docs); }
function snapshot(docs: Doc[], { fromCache = false, changes = 1 } = {}): void {
  emit({
    docs: docs.map(({ id, ...data }) => ({ id, data: () => data })), empty: !docs.length,
    metadata: { fromCache }, docChanges: () => Array(changes).fill({}),
  });
}
const note = (over: Partial<Doc> = {}): Doc => ({
  id: "n1", uid: "alice", title: "Groceries", body: "milk", tag: "work", pinned: false, createdAt: ts(1000), ...over,
});
const cardIds = () => [...document.querySelectorAll<HTMLElement>(".card")].map((c) => c.dataset.id);
const type = (id: string, value: string) => {
  const input = el(id);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const key = (target: EventTarget, init: KeyboardEventInit) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
const isOpen = (id: string) => el(id).classList.contains("open");
const drafts = () => Object.keys(sessionStorage).filter((k) => k.startsWith("noteDraft"));
const toastText = () => el("toast")?.querySelector("span")?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no matchMedia; the mascot asks for prefers-reduced-motion.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q }) as MediaQueryList);
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(onSnapshot).mockImplementation(((_q: unknown, _opts: unknown, next: Listener) => { emit = next; return unsub; }) as never);
  vi.mocked(addDoc).mockReset().mockResolvedValue({} as never);
  vi.mocked(updateDoc).mockReset().mockResolvedValue();
  vi.mocked(deleteDoc).mockReset().mockResolvedValue();
  unsub.mockClear();
  document.body.innerHTML = `<div id="app"></div>`;
  root = el("app");
  renderApp(root, alice);
});
afterEach(() => {
  teardownApp();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("note list", () => {
  it("animates only notes it hasn't shown before", () => {
    const animated = () => [...document.querySelectorAll<HTMLElement>(".card.card-in")].map((c) => c.dataset.id);
    send(note({ id: "a" }), note({ id: "b" }));
    expect(animated()).toEqual(["a", "b"]);
    send(note({ id: "a" }), note({ id: "b" }), note({ id: "c", createdAt: ts(5000) }));
    expect(animated()).toEqual(["c"]);
    type("search-input", "milk");
    vi.advanceTimersByTime(200);
    expect(animated()).toEqual([]);
  });

  it("shows the notes from the listener, pinned first, newest next", () => {
    send(note({ id: "old", createdAt: ts(1) }), note({ id: "new", createdAt: ts(3) }), note({ id: "pin", pinned: true, createdAt: ts(2) }));
    expect(cardIds()).toEqual(["pin", "new", "old"]);
    expect(el("note-count").textContent).toBe("Free · 3 notes");
  });

  it("scrolls to the focused note only if it was in view", () => {
    send(note({ id: "a" }), note({ id: "b" }));
    const open = () => document.querySelector<HTMLElement>('.card-open[data-id="a"]')!;
    const rect = (top: number) => ({ top, bottom: top + 100 }) as DOMRect;
    const top = { card: 50 };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.id === "grid" ? ({ top: 0, bottom: 500 } as DOMRect) : rect(top.card);
    });
    vi.spyOn(Element.prototype, "matches").mockImplementation(() => true); // :focus-visible
    open().focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    send(note({ id: "a" }), note({ id: "b", body: "x" }));
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
    top.card = -300; // scrolled past it
    send(note({ id: "a" }), note({ id: "b", body: "y" }));
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    vi.restoreAllMocks();
  });

  it("stays where it is when a note opened with the mouse is closed", () => {
    send(note({ id: "a" }));
    document.querySelector<HTMLElement>(".card")!.click();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    key(document, { key: "Escape" });
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    vi.restoreAllMocks();
  });

  it("still renders when a stored note is malformed", () => {
    send(note({ id: "ok" }), { id: "bad", uid: "alice", createdAt: 5 });
    expect(cardIds()).toEqual(["ok", "bad"]);
  });

  it("sorts A–Z the way people count", () => {
    send(note({ id: "10", title: "Note 10" }), note({ id: "2", title: "note 2" }), note({ id: "1", title: "Note 1" }), note({ id: "a", title: "apple" }));
    el("sort-btn").click(); // oldest
    el("sort-btn").click(); // A–Z
    expect(cardIds()).toEqual(["a", "1", "2", "10"]);
  });

  it("shows tags an older version wrote by name, without miscounting them", () => {
    send(note({ id: "m", tag: "misc" }), note({ id: "c", tag: "constructor" }), note({ id: "p", tag: "pinned" }), note({ id: "x", tag: "<b>x</b>" }));
    const tag = (id: string) => document.querySelector(`.card[data-id="${id}"] .ctag`)!;
    expect(tag("m").textContent).toBe("misc");
    expect(tag("m").className).toBe("ctag tw");
    expect(tag("c").textContent).toBe("constructor");
    expect(tag("c").className).toBe("ctag tw");
    expect(tag("x").textContent).toBe("<b>x</b>");
    expect(document.querySelector('[data-count="pinned"]')!.textContent).toBe("0");
    expect(document.querySelector('[data-count="all"]')!.textContent).toBe("4");

    document.querySelector<HTMLElement>('.card[data-id="c"]')!.click();
    expect(el("view-tag").textContent).toBe("constructor");
    expect(el("view-tag").className).toBe("ctag tw");
  });

  it("filters as you type in the search box", () => {
    send(note({ id: "a", title: "Groceries" }), note({ id: "b", title: "Taxes", body: "receipts" }));
    type("search-input", "  RECEIPTS ");
    vi.advanceTimersByTime(120);
    expect(cardIds()).toEqual(["b"]);
  });
});

describe("editing", () => {
  it("leaves a tag the form doesn't offer alone unless it's changed", () => {
    send(note({ tag: "misc" }));
    document.querySelector<HTMLElement>(".card-edit")!.click();
    expect(el<HTMLSelectElement>("ntag").value).toBe("work");
    type("nt", "Groceries!");
    el("save-btn").click();
    expect(updateDoc).toHaveBeenCalledWith({ id: "n1" }, { title: "Groceries!", updatedAt: "SERVER_TS" });
  });

  it("keeps what changed on another device in fields that weren't edited here", () => {
    send(note());
    document.querySelector<HTMLElement>(".card-edit")!.click();
    send(note({ body: "milk, eggs", pinned: true }));
    type("nt", "Shopping");
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    el("save-btn").click();
    expect(ask).not.toHaveBeenCalled();
    expect(updateDoc).toHaveBeenCalledWith({ id: "n1" }, { title: "Shopping", updatedAt: "SERVER_TS" });
    ask.mockRestore();
  });

  it("asks before replacing text that changed on another device", () => {
    send(note());
    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nb", "milk, bread");
    send(note({ body: "milk, eggs" }));
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    el("save-btn").click();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(isOpen("ov")).toBe(true);
    ask.mockReturnValue(true);
    el("save-btn").click();
    expect(updateDoc).toHaveBeenCalledWith({ id: "n1" }, { body: "milk, bread", updatedAt: "SERVER_TS" });
    ask.mockRestore();
  });

  it("doesn't write, or mark the note edited, when Save changes nothing", () => {
    send(note({ tag: "misc" }));
    document.querySelector<HTMLElement>(".card-edit")!.click();
    el("save-btn").click();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(isOpen("ov")).toBe(false);

    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nb", "milk, eggs");
    el("save-btn").click();
    expect(updateDoc).toHaveBeenCalledOnce();
  });

  it("keeps the dialog open when a text selection is dragged onto the backdrop", () => {
    send(note());
    document.querySelector<HTMLElement>(".card-edit")!.click();
    el("nb").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el("ov").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(isOpen("ov")).toBe(true);
  });

  it("keeps the text as a draft when a new note is rejected", async () => {
    vi.mocked(addDoc).mockRejectedValueOnce(new Error("permission-denied"));
    el("fab").click();
    type("nt", "Idea");
    type("nb", "details");
    el("save-btn").click();
    await flush();
    expect(toastText()).toBe("Couldn't save — your text is kept as a draft");
    el("fab").click(); // the toast's Open may be gone by now
    expect([el("nt").value, el("nb").value]).toEqual(["Idea", "details"]);
    el("save-btn").click();
    el("fab").click();
    expect(el("nt").value).toBe("");
  });

  describe("when a save is rejected", () => {
    // Rejects a new note's save later, like a server that was out of reach.
    async function rejectLater(title: string): Promise<() => Promise<void>> {
      let reject!: (e: Error) => void;
      vi.mocked(addDoc).mockReturnValueOnce(new Promise((_r, rj) => { reject = rj; }) as never);
      el("fab").click();
      type("nt", title);
      el("save-btn").click();
      return async () => { reject(new Error("permission-denied")); await flush(); };
    }
    beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it("keeps a note being written as well as the rejected one", async () => {
      const reject = await rejectLater("rejected");
      el("fab").click();
      type("nt", "in progress");
      await reject();
      type("nb", "more");
      el("toast-undo").click(); // Open
      expect(el("nt").value).toBe("rejected");
      el("save-btn").click();
      el("fab").click();
      expect([el("nt").value, el("nb").value]).toEqual(["in progress", "more"]);
    });

    it("keeps several rejected notes", async () => {
      const one = await rejectLater("one");
      const two = await rejectLater("two");
      await one();
      await two();
      const opened = ["two", "one", ""].map((want) => {
        el("fab").click();
        const got = el("nt").value;
        el("cancel-btn").click();
        return got === want;
      });
      expect(opened).toEqual([true, true, true]);
    });

    it("Open asks before dropping edits to another note", async () => {
      const reject = await rejectLater("rejected");
      send(note());
      document.querySelector<HTMLElement>(".card-edit")!.click();
      type("nb", "unsaved edit");
      await reject();
      vi.spyOn(window, "confirm").mockReturnValue(false);
      el("toast-undo").click();
      expect(el("nb").value).toBe("unsaved edit");
    });

    it("Open closes a note that's being read", async () => {
      const reject = await rejectLater("rejected");
      send(note());
      document.querySelector<HTMLElement>(".card")!.click();
      await reject();
      el("toast-undo").click();
      expect(isOpen("ov-view")).toBe(false);
      expect(isOpen("ov")).toBe(true);
      expect(el("grid").inert).toBe(true);
    });

    it("leaves nothing behind on sign-out", async () => {
      await (await rejectLater("rejected"))();
      el("signout-btn").click();
      await flush();
      expect(drafts()).toEqual([]);
    });
  });

  describe("a note saved before Firestore has started", () => {
    const reload = () => { teardownApp(); renderApp(root, alice); };
    beforeEach(() => {
      vi.mocked(addDoc).mockReturnValue(new Promise(() => {}) as never);
      el("fab").click();
      type("nt", "Early");
      type("nb", "text");
      el("save-btn").click();
    });

    it("isn't lost by a reload", () => {
      reload();
      el("fab").click();
      expect([el("nt").value, el("nb").value]).toEqual(["Early", "text"]);
    });

    it("isn't offered again while it may still be saved", () => {
      el("fab").click();
      expect(el("nt").value).toBe("");
    });

    it("is forgotten after a reload that finds it saved", () => {
      reload();
      send(note({ title: "Early", body: "text" }));
      el("fab").click();
      expect(el("nt").value).toBe("");
    });
  });

  describe("a save that stalls", () => {
    const reload = () => { teardownApp(); renderApp(root, alice); };
    beforeEach(() => {
      for (const write of [addDoc, updateDoc]) vi.mocked(write).mockReturnValue(new Promise(() => {}) as never);
      send(note());
    });

    it("doesn't lose a new note's text, and isn't offered meanwhile", () => {
      el("fab").click();
      type("nt", "Idea");
      el("save-btn").click();
      el("fab").click();
      expect(el("nt").value).toBe("");
      reload();
      send(note());
      el("fab").click();
      expect(el("nt").value).toBe("Idea");
    });

    it("doesn't lose an edit", () => {
      document.querySelector<HTMLElement>(".card-edit")!.click();
      type("nb", "milk, eggs");
      el("save-btn").click();
      reload();
      send(note());
      el("fab").click();
      expect([el("nt").value, el("nb").value]).toEqual(["Groceries", "milk, eggs"]);
    });

    it("keeps no copy after a reload that finds it saved, also if only the title of an untidy note changed", () => {
      send(note({ body: "  milk\r\n\n\n" }));
      document.querySelector<HTMLElement>(".card-edit")!.click();
      type("nt", "Shopping");
      el("save-btn").click();
      expect(drafts()).toHaveLength(1);
      reload();
      send(note({ title: "Shopping", body: "  milk\r\n\n\n" }));
      expect(drafts()).toEqual([]);
    });

    it("offers the text after a reload that doesn't find it saved", () => {
      el("fab").click();
      type("nt", "Idea");
      el("save-btn").click();
      reload();
      send(note());
      expect(toastText()).toBe("A note wasn't saved yet");
      el("toast-undo").click();
      expect(el("nt").value).toBe("Idea");
    });

    it("keeps no copy of a note that was only pinned", () => {
      document.querySelector<HTMLElement>(".card-edit")!.click();
      el("npin").checked = true;
      el("save-btn").click();
      expect(updateDoc).toHaveBeenCalledOnce();
      expect(drafts()).toEqual([]);
    });
  });

  describe("saving while offline", () => {
    let confirmSave: () => void;
    beforeEach(() => {
      vi.mocked(addDoc).mockReturnValue(new Promise((r) => { confirmSave = () => r({} as never); }) as never);
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      send(note());
      el("fab").click();
      type("nt", "Idea");
      el("save-btn").click();
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("doesn't claim that an offline save is safe", () => {
      expect(toastText()).toBe("You're offline — keep this tab open until you're back online");
    });

    it("keeps the text until the server has it", async () => {
      send(note(), note({ id: "n2", title: "Idea", body: "" }));
      expect(drafts()).toHaveLength(1);
      confirmSave();
      await flush();
      expect(drafts()).toEqual([]);
    });
  });

  it("says so, with the text still there, when Firestore has shut down", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(addDoc).mockImplementationOnce(() => { throw new Error("The client has already been terminated."); });
    el("fab").click();
    type("nt", "Idea");
    el("save-btn").click();
    expect([isOpen("ov"), el("nt").value]).toEqual([true, "Idea"]);
    expect(el<HTMLButtonElement>("save-btn").disabled).toBe(false);
    expect(el("err-msg").textContent).toContain("Copy your text");
    vi.restoreAllMocks();
  });

  it("doesn't keep a copy of a note saved normally", async () => {
    send(note());
    el("fab").click();
    type("nt", "Idea");
    el("save-btn").click();
    await flush();
    expect(drafts()).toEqual([]);
  });

  it("says when a note is too long instead of cutting it off", () => {
    el("fab").click();
    expect(el("nb").maxLength).toBe(-1);
    type("nb", "x".repeat(20_010));
    expect(el("wcount").textContent).toContain("10 over the limit");
    el("save-btn").click();
    expect(addDoc).not.toHaveBeenCalled();
    expect(isOpen("ov")).toBe(true);
    expect(el("err-msg").textContent).toContain("10 characters too long");
    type("nb", "x".repeat(20_000) + "\n\n"); // blank lines at the end aren't saved
    expect(el("wcount").textContent).not.toContain("over");
    el("save-btn").click();
    expect(addDoc).toHaveBeenCalledWith({}, expect.objectContaining({ body: "x".repeat(20_000) }));
  });

  it("still lets an overlong old note's title be edited", () => {
    send(note({ body: "x".repeat(20_010) }));
    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nt", "New title");
    el("save-btn").click();
    expect(updateDoc).toHaveBeenCalledWith({ id: "n1" }, { title: "New title", updatedAt: "SERVER_TS" });
  });

  it("doesn't show one user's draft to the next", () => {
    el("fab").click();
    type("nt", "secret");
    teardownApp();
    renderApp(root, { uid: "bob", displayName: "Bob", email: "bob@example.com" } as User);
    el("fab").click();
    expect(el("nt").value).toBe("");
  });
});

describe("delete and undo", () => {
  it("re-creates a note an older version wrote in a form the rules accept", () => {
    send(note({ title: "x".repeat(300), tag: "misc", pinned: "yes", createdAt: undefined }));
    document.querySelector<HTMLElement>(".card-del")!.click();
    expect(deleteDoc).toHaveBeenCalledWith({ id: "n1" });
    el("toast-undo").click();
    expect(addDoc).toHaveBeenCalledWith({}, {
      uid: "alice", title: "x".repeat(200), body: "milk", tag: "work", pinned: false, createdAt: "SERVER_TS",
    });
  });

  it("deletes one note on a double-click", () => {
    send(note({ id: "a" }), note({ id: "b" }));
    const click = (id: string, detail: number) => document.querySelector(`.card-del[data-id="${id}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    click("a", 1);
    click("b", 2); // slid under the pointer
    expect(deleteDoc).toHaveBeenCalledOnce();
  });

  it("pins one note on a double-click", () => {
    send(note({ id: "a" }), note({ id: "b" }));
    const click = (id: string, detail: number) => document.querySelector(`.card-pin[data-id="${id}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    click("a", 1);
    click("b", 2); // slid under the pointer
    expect(updateDoc).toHaveBeenCalledOnce();
  });

  it("acts on one note on a double tap (no click count on iOS)", () => {
    send(note({ id: "a" }), note({ id: "b" }), note({ id: "c" }));
    const tap = (btn: string, id: string) => document.querySelector(`.${btn}[data-id="${id}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    tap("card-del", "a");
    vi.advanceTimersByTime(280);
    tap("card-del", "b"); // slid under the finger
    expect(deleteDoc).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(100);
    tap("card-pin", "b");
    vi.advanceTimersByTime(280);
    tap("card-pin", "c");
    expect(updateDoc).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(400);
    tap("card-open", "b");
    vi.advanceTimersByTime(800);
    el("view-close").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    vi.advanceTimersByTime(280);
    tap("card-open", "c"); // behind the Close button
    expect(isOpen("ov-view")).toBe(false);
    vi.advanceTimersByTime(100);
    tap("card-open", "c");
    expect(isOpen("ov-view")).toBe(true);
  });

  it("doesn't ignore a quick click somewhere else", () => {
    send(note({ id: "a" }), note({ id: "b" }));
    const click = (id: string, clientX: number) => document.querySelector(`.card-del[data-id="${id}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX }));
    click("a", 10);
    vi.advanceTimersByTime(200);
    click("b", 200);
    expect(deleteDoc).toHaveBeenCalledTimes(2);
  });

  it("undoes several deletes at once", () => {
    send(note({ id: "a", title: "A" }), note({ id: "b", title: "B" }));
    document.querySelector<HTMLElement>('.card-del[data-id="a"]')!.click();
    document.querySelector<HTMLElement>('.card-del[data-id="b"]')!.click();
    expect(toastText()).toBe("2 notes deleted");
    el("toast-undo").click();
    expect(vi.mocked(addDoc).mock.calls.map(([, d]) => (d as { title: string }).title)).toEqual(["A", "B"]);

    document.querySelector<HTMLElement>('.card-del[data-id="b"]')!.click();
    expect(toastText()).toBe("Note deleted"); // starts over
    el("toast-undo").click();
    expect(addDoc).toHaveBeenCalledTimes(3);
  });

  it("doesn't bring back a note whose delete failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(deleteDoc).mockRejectedValueOnce(new Error("unavailable"));
    send(note({ id: "a", title: "A" }), note({ id: "b", title: "B" }));
    document.querySelector<HTMLElement>('.card-del[data-id="a"]')!.click();
    document.querySelector<HTMLElement>('.card-del[data-id="b"]')!.click();
    await flush();
    el("toast-undo").click();
    expect(vi.mocked(addDoc).mock.calls.map(([, d]) => (d as { title: string }).title)).toEqual(["B"]);
    vi.restoreAllMocks();
  });

  it("says so when the note can't be restored", async () => {
    vi.mocked(addDoc).mockRejectedValueOnce(new Error("permission-denied"));
    send(note());
    document.querySelector<HTMLElement>(".card-del")!.click();
    el("toast-undo").click();
    await flush();
    expect(toastText()).toBe("Couldn't restore the note");
  });
});

describe("note view", () => {
  it("doesn't let HTML ids in a note hijack the app's toast or date", () => {
    send(note({ id: "html", body: '<div id="toast"></div><span id="view-date"></span>', createdAt: ts(Date.now()) }), note({ id: "other" }));
    document.querySelector<HTMLElement>('.card[data-id="html"]')!.click();
    expect(el("view-date").closest("#view-body")).toBeNull();
    expect(el("view-date").textContent).toBe("Created Just now");
    key(document, { key: "Escape" });

    document.querySelector<HTMLElement>('.card-del[data-id="other"]')!.click();
    expect(el("toast").closest("#view-body")).toBeNull();
    expect(el("toast").classList.contains("show")).toBe(true);
    expect(el("toast-undo")).not.toBeNull();
  });
});

describe("loading errors", () => {
  let fail: (err: Error) => void;
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(onSnapshot).mockImplementation(((_q: unknown, _opts: unknown, next: Listener, error: typeof fail) => {
      emit = next; fail = error; return unsub;
    }) as never);
    vi.mocked(reloadPage).mockClear();
    teardownApp();
    renderApp(root, alice);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const aborted = () => Object.assign(new Error("Firestore shutting down"), { code: "aborted" });

  it("offers a reload after an error", () => {
    fail(new Error("permission-denied"));
    expect(el("note-count").textContent).toBe("Couldn't load notes");
    expect(reloadPage).not.toHaveBeenCalled();
    el("notes-retry").click();
    expect(reloadPage).toHaveBeenCalledOnce();
  });

  it("doesn't show the skeletons forever when nothing arrives, but still shows late notes", () => {
    vi.advanceTimersByTime(11_999);
    expect(el("grid").querySelector(".sk-card")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(el("grid").querySelector(".sk-card")).toBeNull();
    expect(el("notes-retry")).not.toBeNull();
    send(note());
    expect(cardIds()).toEqual(["n1"]);
    expect(el("note-count").textContent).toBe("Free · 1 note");
  });

  it("leaves loaded notes alone when the timeout passes", () => {
    send(note());
    vi.advanceTimersByTime(60_000);
    expect(cardIds()).toEqual(["n1"]);
  });

  it("reloads when Firestore was shut down by another tab", () => {
    send(note());
    fail(aborted());
    expect(reloadPage).toHaveBeenCalledOnce();
  });

  it("keeps unsaved text on screen instead, and says it can't be saved", () => {
    send(note());
    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nb", "milk, eggs");
    fail(aborted());
    expect(reloadPage).not.toHaveBeenCalled();
    el("save-btn").click();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(isOpen("ov")).toBe(true);
    expect(el("err-msg").textContent).toContain("reload the page");
    expect(el("nb").value).toBe("milk, eggs");
  });

  it("keeps the skeletons, not an empty notebook, until the notes arrive", () => {
    document.querySelector<HTMLElement>('.ni[data-filter="work"]')!.click();
    expect(el("grid").querySelector(".sk-card")).not.toBeNull();
    expect(el("grid").textContent).not.toContain("Nothing here yet");
    send(note());
    expect(cardIds()).toEqual(["n1"]);
  });

  describe("while the server can't be reached and nothing is cached", () => {
    const empty = () => el("grid").textContent!.includes("Your notebook is empty");

    it("doesn't call the notebook empty", () => {
      snapshot([], { fromCache: true });
      expect(el("grid").querySelector(".sk-card")).not.toBeNull();
      vi.advanceTimersByTime(12_000);
      expect(el("notes-retry")).not.toBeNull();
      snapshot([], { fromCache: true });
      expect(empty()).toBe(false);
      snapshot([]); // the server confirms it
      expect(empty()).toBe(true);
    });

    it("says so at once when offline, and still shows a note added there", () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      snapshot([], { fromCache: true });
      expect(el("grid").textContent).toContain("You're offline");
      snapshot([note()], { fromCache: true });
      expect(cardIds()).toEqual(["n1"]);
      snapshot([], { fromCache: true }); // and deleted again
      expect(empty()).toBe(true);
    });

    it("shows cached notes right away, and doesn't redraw them when only the sync state changes", () => {
      snapshot([note()], { fromCache: true });
      const card = document.querySelector(".card");
      snapshot([note()], { changes: 0 });
      expect(card).not.toBeNull();
      expect(document.querySelector(".card")).toBe(card);
    });
  });

  it("keeps the error and Reload when the list is re-rendered", () => {
    fail(new Error("permission-denied"));
    document.querySelector<HTMLElement>('.ni[data-filter="work"]')!.click();
    el("sort-btn").click();
    type("search-input", "x");
    vi.advanceTimersByTime(120);
    expect(el("grid").textContent).not.toContain("Your notebook is empty");
    expect(el("notes-retry")).not.toBeNull();
  });
});

describe("filters, search and sort", () => {
  beforeEach(() => {
    send(note({ id: "w", tag: "work" }), note({ id: "i", tag: "ideas", pinned: true }), note({ id: "p", tag: "personal" }));
  });

  it("filter from the sidebar or the mobile bar, and count each", () => {
    document.querySelector<HTMLElement>('.mn-btn[data-filter="ideas"]')!.click();
    expect(cardIds()).toEqual(["i"]);
    expect(el("ptitle").textContent).toBe("Ideas");
    expect(document.querySelector('.ni[data-filter="ideas"]')!.classList.contains("on")).toBe(true);
    document.querySelector<HTMLElement>('.ni[data-filter="pinned"]')!.click();
    expect(cardIds()).toEqual(["i"]);
    const count = (f: string) => document.querySelector(`[data-count="${f}"]`)!.textContent;
    expect([count("all"), count("pinned"), count("work"), count("ideas"), count("personal")]).toEqual(["3", "1", "1", "1", "1"]);
  });

  it("says nothing matches rather than inviting a first note", () => {
    type("search-input", "zzz");
    vi.advanceTimersByTime(120);
    expect(el("grid").textContent).toContain("Nothing here yet");
  });

  it("clears the search from its button or with Escape", () => {
    type("search-input", "zzz");
    el("search-clear").click();
    expect(el("search-input").value).toBe("");
    expect(cardIds()).toHaveLength(3);

    type("search-input", "zzz");
    el("search-input").focus();
    key(el("search-input"), { key: "Escape" });
    expect(el("search-input").value).toBe("");
    expect(cardIds()).toHaveLength(3);
  });

  it("show the list from the top", () => {
    const grid = el("grid");
    const scrolled = (act: () => void) => { grid.scrollTop = 500; act(); vi.advanceTimersByTime(120); return grid.scrollTop; };
    expect(scrolled(() => type("search-input", "a"))).toBe(0);
    expect(scrolled(() => el("search-clear").click())).toBe(0);
    expect(scrolled(() => el("sort-btn").click())).toBe(0);
    expect(scrolled(() => send(note()))).toBe(500); // not when notes sync
  });

  it("cycles Newest → Oldest → A–Z → Newest", () => {
    const labels = [el("sort-btn").textContent];
    for (let i = 0; i < 3; i++) { el("sort-btn").click(); labels.push(el("sort-btn").textContent); }
    expect(labels).toEqual(["↓ Newest", "↑ Oldest", "A–Z", "↓ Newest"]);
  });
});

describe("note view actions", () => {
  beforeEach(() => {
    send(note({ id: "a", title: "Alpha", body: "**hi**" }), note({ id: "b" }));
    document.querySelector<HTMLElement>('.card[data-id="a"]')!.click();
  });

  it("renders the note's Markdown", () => {
    expect(el("view-title").textContent).toBe("Alpha");
    expect(el("view-body").innerHTML).toContain("<strong>hi</strong>");
  });

  it("starts at the top, and stays put while other notes change", () => {
    send(note({ id: "a" }), note({ id: "b", body: "- b" }));
    const view = (id: string) => document.querySelector<HTMLElement>(`.card[data-id="${id}"]`)!.click();
    view("a");
    el("view-body").scrollTop = 900;
    key(document, { key: "Escape" });
    view("b");
    expect(el("view-body").scrollTop).toBe(0);
    const shown = el("view-body").firstChild;
    send(note({ id: "a", body: "changed" }), note({ id: "b", body: "- b" }));
    expect(el("view-body").firstChild).toBe(shown);
  });

  it("follows live changes and closes if the note is deleted elsewhere", () => {
    send(note({ id: "a", title: "Alpha 2", pinned: true }), note({ id: "b" }));
    expect(el("view-title").textContent).toBe("Alpha 2");
    expect(el("view-pin-badge").classList.contains("show")).toBe(true);
    send(note({ id: "b" }));
    expect(isOpen("ov-view")).toBe(false);
  });

  it("pins, edits and deletes the open note", () => {
    el("view-pin-btn").click();
    expect(updateDoc).toHaveBeenCalledWith({ id: "a" }, { pinned: true });
    el("view-edit").click();
    expect(isOpen("ov-view")).toBe(false);
    expect(isOpen("ov")).toBe(true);
    expect(el("nt").value).toBe("Alpha");
    key(el("nt"), { key: "Escape" });
    expect(isOpen("ov")).toBe(false);

    document.querySelector<HTMLElement>('.card[data-id="a"]')!.click();
    el("view-del-btn").click();
    expect(deleteDoc).toHaveBeenCalledWith({ id: "a" });
    expect(isOpen("ov-view")).toBe(false);
  });
});

describe("clicks just after a dialog opened", () => {
  const click = (id: string, detail: number) =>
    el(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  beforeEach(() => {
    send(note());
    document.querySelector<HTMLElement>(".card")!.click();
  });

  it("ignores a double-click's second click", () => {
    vi.advanceTimersByTime(600);
    click("view-del-btn", 2);
    expect(deleteDoc).not.toHaveBeenCalled();
    expect(isOpen("ov-view")).toBe(true);
  });

  it("ignores a second tap, and works again a moment later", () => {
    vi.advanceTimersByTime(250);
    click("view-edit", 1);
    expect(isOpen("ov-view")).toBe(true);
    vi.advanceTimersByTime(60);
    click("view-edit", 1);
    expect(isOpen("ov")).toBe(true);
    click("cancel-btn", 1); // the edit dialog has only just opened
    expect(isOpen("ov")).toBe(true);
  });

  it("lets the keyboard through", () => {
    click("view-del-btn", 0);
    expect(deleteDoc).toHaveBeenCalledOnce();
  });
});

describe("coming back to the page", () => {
  beforeEach(() => {
    vi.mocked(reloadPage).mockClear();
    send(note());
  });

  it("gets the notes again, unless something isn't saved yet", () => {
    vi.mocked(deleteDoc).mockReturnValue(new Promise(() => {}));
    resumeApp();
    expect(reloadPage).toHaveBeenCalledOnce();
    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nb", "milk, eggs");
    resumeApp();
    expect(el("err-msg").textContent).toBe("");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    el("cancel-btn").click();
    document.querySelector<HTMLElement>(".card-del")!.click();
    resumeApp();
    expect(reloadPage).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });
});

describe("coming back to a page that uses an old offline copy (Firestore stopped when it was left)", () => {
  beforeEach(() => {
    fb.cacheOnDevice = true;
    vi.mocked(reloadPage).mockClear();
    send(note());
  });
  afterEach(() => { fb.cacheOnDevice = false; });

  it("reloads, also over a note being read or an unchanged edit", () => {
    resumeApp();
    document.querySelector<HTMLElement>(".card")!.click();
    resumeApp();
    el("view-edit").click();
    resumeApp();
    expect(reloadPage).toHaveBeenCalledTimes(3);
  });

  it("reloads over a new note, whose text is a draft", () => {
    el("fab").click();
    type("nt", "Idea");
    resumeApp();
    expect(reloadPage).toHaveBeenCalledOnce();
    teardownApp();
    renderApp(root, alice);
    el("fab").click();
    expect(el("nt").value).toBe("Idea");
  });

  it("keeps unsaved edits on screen, says so, and reloads once they're dropped", () => {
    document.querySelector<HTMLElement>(".card-edit")!.click();
    type("nb", "milk, eggs");
    resumeApp();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(el("err-msg").textContent).toContain("Copy your text");
    el("save-btn").click();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(el("nb").value).toBe("milk, eggs");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    el("cancel-btn").click();
    expect(reloadPage).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it("keeps a new note on screen if its draft couldn't be stored", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    el("fab").click();
    type("nt", "Idea");
    resumeApp();
    expect(reloadPage).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("dialog and card buttons", () => {
  it("Cmd+Enter saves, a double press saves once", () => {
    el("fab").click();
    type("nt", "Quick");
    key(el("nt"), { key: "Enter", metaKey: true });
    key(el("nt"), { key: "Enter", metaKey: true });
    expect(addDoc).toHaveBeenCalledOnce();
    expect(addDoc).toHaveBeenCalledWith({}, expect.objectContaining({ uid: "alice", title: "Quick", body: "", createdAt: "SERVER_TS" }));
  });

  it("keeps the first line's indentation (a Markdown code block) but drops blank edges", () => {
    el("fab").click();
    type("nt", "  Snippet  ");
    type("nb", "\n\n    const x = 1;\n  \n");
    el("save-btn").click();
    expect(addDoc).toHaveBeenCalledWith({}, expect.objectContaining({ title: "Snippet", body: "    const x = 1;" }));

    el("fab").click();
    type("nb", " \n \t ");
    el("save-btn").click();
    expect(addDoc).toHaveBeenLastCalledWith({}, expect.objectContaining({ title: "Untitled", body: "" }));
  });

  it("takes typing at once where there's a mouse and keyboard", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("hover"), media: q }) as MediaQueryList);
    el("fab").click();
    expect(document.activeElement).toBe(el("nt"));
  });

  it("Cancel discards a new note's draft; Escape keeps it", () => {
    el("fab").click();
    type("nt", "keep me");
    key(el("nt"), { key: "Escape" });
    el("fab").click();
    expect(el("nt").value).toBe("keep me");
    el("cancel-btn").click();
    el("fab").click();
    expect(el("nt").value).toBe("");
  });

  it("forgets a draft that was emptied again", () => {
    el("fab").click();
    type("nt", "x");
    expect(drafts()).toHaveLength(1);
    type("nt", "  ");
    expect(drafts()).toEqual([]);
  });

  it("pins from the card and reports a failed delete", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send(note());
    document.querySelector<HTMLElement>(".card-pin")!.click();
    expect(updateDoc).toHaveBeenCalledWith({ id: "n1" }, { pinned: true });
    vi.mocked(deleteDoc).mockRejectedValueOnce(new Error("unavailable"));
    document.querySelector<HTMLElement>(".card-del")!.click();
    await flush();
    expect(toastText()).toBe("Couldn't delete — try again");
    vi.restoreAllMocks();
  });
});

describe("sync icon", () => {
  const state = () => el("sync").dataset.state;
  let online: boolean;
  const setOnline = (on: boolean) => { online = on; window.dispatchEvent(new Event(on ? "online" : "offline")); };
  beforeEach(() => { online = true; vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online); });
  afterEach(() => { vi.restoreAllMocks(); });
  function write(): { done: () => Promise<void>; fail: () => Promise<void> } {
    let res!: () => void, rej!: (e: Error) => void;
    vi.mocked(addDoc).mockReturnValueOnce(new Promise((a, b) => { res = a as () => void; rej = b; }) as never);
    el("fab").click();
    type("nt", "Idea");
    el("save-btn").click();
    return { done: async () => { res(); await flush(); }, fail: async () => { rej(new Error("x")); await flush(); } };
  }

  it("moves until the server has the note, for long enough to be seen", async () => {
    expect(state()).toBe("loading");
    send(note());
    expect(state()).toBe("saved");
    const w = write();
    expect(state()).toBe("saving");
    await w.done();
    expect(state()).toBe("saving");
    vi.advanceTimersByTime(900);
    expect([state(), el("sync").getAttribute("aria-label")]).toEqual(["saved", "All notes are saved"]);
  });

  it("says when nothing gets through, also if the browser thinks it's online", async () => {
    send(note());
    setOnline(false);
    expect(state()).toBe("offline");
    setOnline(true);
    const w = write();
    vi.advanceTimersByTime(8_000);
    expect(state()).toBe("waiting");
    await w.done();
    expect(state()).toBe("saved");
  });

  it("leads to a note that couldn't be saved, or isn't saved yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send(note());
    el("sync").click();
    expect(toastText()).toBe("All notes are saved");
    await write().fail();
    vi.advanceTimersByTime(900);
    expect(state()).toBe("failed");
    el("sync").click();
    expect(el("nt").value).toBe("Idea");
    el("cancel-btn").click();
    expect(state()).toBe("saved");
    el("fab").click();
    type("nt", "x");
    expect(state()).toBe("draft");
  });

  it("makes the browser ask before something is lost", async () => {
    const unsaved = vi.mocked(guardLeaving).mock.lastCall![0]!;
    send(note());
    expect(unsaved()).toBe(false);
    const w = write();
    expect(unsaved()).toBe(true);
    await w.done();
    expect(unsaved()).toBe(false);
    document.querySelector<HTMLElement>(".card-edit")!.click();
    expect(unsaved()).toBe(false);
    type("nb", "changed");
    expect(unsaved()).toBe(true);
    teardownApp();
    expect(guardLeaving).toHaveBeenLastCalledWith(null);
  });
});

describe("sign out", () => {
  // Tearing down is session.ts's job once Auth reports the sign-out.
  it("clears the draft, marks the sign-out for every tab and signs out", async () => {
    const { signOut } = await import("firebase/auth");
    el("fab").click();
    type("nt", "private");
    el("signout-btn").click();
    await flush();
    expect(drafts()).toEqual([]);
    expect(localStorage.getItem("signOutAt")).toMatch(/^\d+:alice$/);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("drops the mark again if signing out fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(signOut).mockRejectedValueOnce(new Error("x"));
    el("signout-btn").click();
    await flush();
    expect(localStorage.getItem("signOutAt")).toBeNull();
    expect(toastText()).toContain("Couldn't sign out");
    vi.restoreAllMocks();
  });
});

describe("mascot", () => {
  it("starts with the first quote of the active group", () => {
    expect(el("qb").textContent).toBe(QUOTES[0]);
  });

  it("rotates its quote every few seconds", () => {
    vi.advanceTimersByTime(4000 + 290);
    // A single personal phrase (from .env) just shows again.
    expect(el("qb").textContent).toBe(QUOTES[1 % QUOTES.length]);
    expect(el("fig").classList.contains("boing")).toBe(true);
    vi.advanceTimersByTime(600);
    expect(el("fig").classList.contains("boing")).toBe(false);
  });
});

describe("keyboard", () => {
  it("Escape closes the note view, then nothing else", () => {
    send(note());
    document.querySelector<HTMLElement>(".card")!.click();
    expect(isOpen("ov-view")).toBe(true);
    key(document, { key: "Escape" });
    expect(isOpen("ov-view")).toBe(false);
  });

  it("/ focuses search, but not from inside an open dialog", () => {
    key(document.body, { key: "/" });
    expect(document.activeElement).toBe(el("search-input"));

    el("search-input").blur();
    el("fab").click();
    const tag = el<HTMLSelectElement>("ntag");
    tag.focus();
    const handled = !key(tag, { key: "/" });
    expect(document.activeElement).toBe(tag);
    expect(handled).toBe(false);
  });

  it("Cmd/Ctrl+N opens a new note", () => {
    key(document, { key: "n", ctrlKey: true });
    expect(isOpen("ov")).toBe(true);
    expect(el("modal-title").textContent).toBe("New note");
  });

  it("Cmd/Ctrl+N works with Caps Lock on, but leaves Ctrl+Shift+N to the browser", () => {
    const shifted = key(document, { key: "N", ctrlKey: true, shiftKey: true });
    expect(shifted).toBe(true); // not prevented
    expect(isOpen("ov")).toBe(false);
    key(document, { key: "N", metaKey: true });
    expect(isOpen("ov")).toBe(true);
  });
});

describe("with site data blocked", () => {
  // Browsers with cookies/site data disabled throw on any localStorage access.
  beforeEach(() => {
    teardownApp();
    for (const s of ["localStorage", "sessionStorage"] as const) {
      vi.spyOn(window, s, "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    }
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("still starts, and saves a note", () => {
    expect(() => renderApp(root, alice)).not.toThrow();
    send(note());
    expect(cardIds()).toEqual(["n1"]);
    el("fab").click();
    type("nt", "Idea");
    el("save-btn").click();
    expect(addDoc).toHaveBeenCalledOnce();
    expect(isOpen("ov")).toBe(false);
  });
});

describe("teardownApp", () => {
  it("leaves no listener, timer or shortcut behind", () => {
    type("search-input", "milk"); // arms the search debounce
    teardownApp();
    expect(unsub).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    key(document, { key: "n", metaKey: true });
    expect(isOpen("ov")).toBe(false);
  });
});
