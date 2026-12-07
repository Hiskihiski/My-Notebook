import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { deleteLeftNotes } from "./left-notes";

describe("deleteLeftNotes", () => {
  let req: { onsuccess?: () => void };
  const deleteDatabase = vi.fn(() => (req = {}));
  beforeEach(() => { localStorage.clear(); deleteDatabase.mockClear(); vi.stubGlobal("indexedDB", { deleteDatabase }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("leaves the notes alone unless a sign-out couldn't delete them", () => {
    deleteLeftNotes();
    expect(deleteDatabase).not.toHaveBeenCalled();
  });

  it("deletes them, and remembers until that's done", () => {
    localStorage.setItem("offlineNotesLeft", "1");
    localStorage.setItem("firestore_clients_x", "{}");
    localStorage.setItem("theme", "dark");
    deleteLeftNotes();
    expect(deleteDatabase).toHaveBeenCalledWith("firestore/[DEFAULT]/my-notebook-web/main");
    expect(localStorage.getItem("offlineNotesLeft")).toBe("1");
    req.onsuccess!();
    expect({ ...localStorage }).toEqual({ theme: "dark" });
  });

  it("doesn't stop the app from starting when IndexedDB is blocked", () => {
    localStorage.setItem("offlineNotesLeft", "1");
    vi.stubGlobal("indexedDB", { deleteDatabase: () => { throw new DOMException("denied", "SecurityError"); } });
    expect(deleteLeftNotes).not.toThrow();
  });
});
