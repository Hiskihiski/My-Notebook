import { describe, it, expect, vi, afterEach } from "vitest";
import { store, storageBlocked } from "./storage";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("store", () => {
  it("reads, writes and removes like localStorage", () => {
    expect(store.get("k")).toBeNull();
    store.set("k", "v");
    expect(store.get("k")).toBe("v");
    store.remove("k");
    expect(localStorage.getItem("k")).toBeNull();
  });

  it("lists the keys with a prefix", () => {
    for (const k of ["a:1", "b:1", "a:2"]) store.set(k, "v");
    expect(store.keys("a:").sort()).toEqual(["a:1", "a:2"]);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    expect(store.keys("a:")).toEqual([]);
  });

  it("acts empty when the browser blocks site data", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    expect(() => store.set("k", "v")).not.toThrow();
    expect(store.get("k")).toBeNull();
    expect(() => store.remove("k")).not.toThrow();
  });

  it("tells whether site data is blocked", () => {
    expect(storageBlocked()).toBe(false);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    expect(storageBlocked()).toBe(true);
  });

  it("ignores a write when storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    expect(() => store.set("k", "v")).not.toThrow();
    expect(store.get("k")).toBeNull();
  });
});
