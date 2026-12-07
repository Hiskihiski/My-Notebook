import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const startSession = vi.hoisted(() => vi.fn());
vi.mock("./session", () => ({ startSession }));

describe("a slow start", () => {
  let root: HTMLElement;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q }) as MediaQueryList);
    localStorage.setItem("signedIn", "1");
    document.body.innerHTML = `<div id="app"><div id="app-loading"><span></span></div></div>`;
    root = document.getElementById("app")!;
    await import("./main");
    await vi.waitFor(() => expect(startSession).toHaveBeenCalled());
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it("is explained after a few seconds, with a way to reload", () => {
    vi.advanceTimersByTime(7_000);
    expect(root.textContent).toBe("");
    vi.advanceTimersByTime(1_500);
    expect(root.textContent).toContain("Still connecting");
    expect(root.querySelector("button")!.textContent).toBe("Reload");
  });

  it("isn't mentioned once the app is up", () => {
    root.innerHTML = `<div class="app"></div>`;
    vi.advanceTimersByTime(10_000);
    expect(root.textContent).toBe("");
  });
});
