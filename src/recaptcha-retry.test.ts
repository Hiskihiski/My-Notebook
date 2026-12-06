import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { retryRecaptchaScript } from "./recaptcha-retry";

const SRC = "https://www.google.com/recaptcha/enterprise.js";
const scripts = () => [...document.querySelectorAll<HTMLScriptElement>("script")];
const onload = vi.fn();

// What the App Check SDK does; jsdom doesn't fetch scripts by default.
beforeEach(() => {
  vi.useFakeTimers();
  onload.mockClear();
  document.head.innerHTML = "";
  const s = document.createElement("script");
  s.src = SRC;
  s.onload = onload;
  document.head.append(s);
  retryRecaptchaScript();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const failScript = () => scripts()[0].dispatchEvent(new Event("error"));

describe("retryRecaptchaScript", () => {
  it("leaves a script that loads alone", () => {
    const [first] = scripts();
    first.dispatchEvent(new Event("load"));
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(600_000);
    expect(scripts()).toEqual([first]);
  });

  it("fetches a failed script again once online, and tells the SDK when it loads", () => {
    const [first] = scripts();
    failScript();
    window.dispatchEvent(new Event("online"));
    const [second, ...more] = scripts();
    expect(more).toEqual([]);
    expect(second).not.toBe(first);
    expect(second.src).toBe(SRC);
    second.dispatchEvent(new Event("load"));
    expect(onload).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(600_000); // the timer was cancelled too
    expect(scripts()).toEqual([second]);
  });

  it("keeps trying, less and less often", () => {
    const [first] = scripts();
    failScript();
    vi.advanceTimersByTime(5_000);
    const [second] = scripts();
    expect(second).not.toBe(first);
    failScript();
    vi.advanceTimersByTime(9_999);
    expect(scripts()[0]).toBe(second);
    vi.advanceTimersByTime(1);
    expect(scripts()[0]).not.toBe(second);
    expect(scripts()).toHaveLength(1);
  });

  it("does nothing without the script (App Check already loaded it)", () => {
    document.head.innerHTML = "";
    expect(() => retryRecaptchaScript()).not.toThrow();
  });
});
