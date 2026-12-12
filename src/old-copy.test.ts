import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// What Firestore's old database holds: edits per uid that aren't uploaded yet.
let edits: Record<string, number> | null;
type Req = { result?: unknown; transaction?: { abort: () => void }; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
const later = (req: Req, run: (r: Req) => void): Req => { queueMicrotask(() => run(req)); return req; };
const deleteDatabase = vi.fn(() => later({}, (r) => { edits = null; r.onsuccess?.(); }));
const count = (n: number) => later({ result: n }, (r) => r.onsuccess?.());
const open = vi.fn(() => later({}, (r) => {
  if (!edits) { r.transaction = { abort: () => r.onerror?.() }; r.onupgradeneeded?.(); return; }
  const all = edits;
  r.result = { close: () => {}, transaction: () => ({ objectStore: () => ({
    count: () => count(Object.values(all).reduce((a, b) => a + b, 0)),
    index: () => ({ count: ([uid]: string[]) => count(all[uid] ?? 0) }),
  }) }) };
  r.onsuccess?.();
}));
const NAME = "firestore/[DEFAULT]/my-notebook-web/main";

async function load() { vi.resetModules(); return import("./old-copy"); }
async function check() { const m = await load(); await m.checkOldCopy(); await Promise.resolve(); return m.uploadOldCopy(); }

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal("indexedDB", { open, deleteDatabase, databases: () => Promise.resolve(edits ? [{ name: NAME }] : []) });
  vi.stubGlobal("IDBKeyRange", { bound: (lower: string[]) => lower });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("checkOldCopy", () => {
  it("touches nothing when there's no copy, also in browsers that can't list databases", async () => {
    edits = null;
    expect(await check()).toBe(false);
    expect(open).not.toHaveBeenCalled();
    vi.stubGlobal("indexedDB", { open, deleteDatabase });
    expect(await check()).toBe(false);
    expect(deleteDatabase).not.toHaveBeenCalled();
  });

  it("deletes a copy without edits to upload", async () => {
    edits = {};
    localStorage.setItem("firestore_clients_x", "{}");
    localStorage.setItem("theme", "dark");
    expect(await check()).toBe(false);
    expect(deleteDatabase).toHaveBeenCalledWith(NAME);
    expect({ ...localStorage }).toEqual({ theme: "dark" });
  });

  it("keeps one with edits for session.ts to upload", async () => {
    edits = { alice: 2 };
    expect(await check()).toBe(true);
    expect(deleteDatabase).not.toHaveBeenCalled();
  });

  it("deletes one that a sign-out left behind, and remembers until that's done", async () => {
    edits = { alice: 2 };
    localStorage.setItem("offlineNotesLeft", "1");
    deleteDatabase.mockReturnValueOnce({}); // blocked by another tab
    expect(await check()).toBe(false);
    expect(localStorage.getItem("offlineNotesLeft")).toBe("1");
    expect(await check()).toBe(false);
    expect(edits).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it("doesn't stop the app from starting when IndexedDB is blocked or hangs", async () => {
    const denied = () => { throw new DOMException("denied", "SecurityError"); };
    vi.stubGlobal("indexedDB", { open: denied, deleteDatabase: denied });
    expect(await check()).toBe(false);
    localStorage.setItem("offlineNotesLeft", "1");
    expect(await check()).toBe(false);
    vi.useFakeTimers();
    localStorage.clear();
    vi.stubGlobal("indexedDB", { open: () => ({}) });
    const m = await load();
    const done = vi.fn();
    void m.checkOldCopy().then(done);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toHaveBeenCalled();
  });
});

describe("waitingEdits", () => {
  it("counts one user's", async () => {
    edits = { alice: 2, bob: 1 };
    const { waitingEdits } = await load();
    expect(await waitingEdits("alice")).toBe(2);
    expect(await waitingEdits("carol")).toBe(0);
    expect(await waitingEdits()).toBe(3);
  });
});
