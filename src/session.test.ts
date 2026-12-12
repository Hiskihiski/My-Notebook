import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { User } from "firebase/auth";
import { serializeSignInEmail } from "./email-link";

// session.ts keeps a module-level "started" flag, so every dependency that
// would start Firebase is mocked and the module is re-imported per test.
const m = vi.hoisted(() => ({
  auth: { currentUser: null as unknown, authStateReady: () => Promise.resolve() },
  isSignInWithEmailLink: vi.fn(), signInWithEmailLink: vi.fn(),
  getRedirectResult: vi.fn(), onAuthStateChanged: vi.fn(),
  renderApp: vi.fn(), resumeApp: vi.fn(), teardownApp: vi.fn(), renderLanding: vi.fn(),
  renderLogin: vi.fn(), showLoginError: vi.fn(), clearLoginError: vi.fn(),
  clearOfflineNotes: vi.fn(), uploadWaitingEdits: vi.fn(), reloadPage: vi.fn(), cacheOnDevice: false,
  signOut: vi.fn(), staySignedIn: vi.fn(), isTabSession: vi.fn(),
}));
vi.mock("./page", () => ({ reloadPage: m.reloadPage }));
vi.mock("./firebase", () => ({ auth: m.auth, get cacheOnDevice() { return m.cacheOnDevice; } }));
vi.mock("./landing", () => ({ renderLanding: m.renderLanding }));
vi.mock("./app", () => ({ renderApp: m.renderApp, resumeApp: m.resumeApp, teardownApp: m.teardownApp }));
vi.mock("./login", () => ({
  renderLogin: m.renderLogin, showLoginError: m.showLoginError, clearLoginError: m.clearLoginError,
}));
vi.mock("./offline-cache", () => ({ clearOfflineNotes: m.clearOfflineNotes, uploadWaitingEdits: m.uploadWaitingEdits }));
vi.mock("./stay", () => ({ staySignedIn: m.staySignedIn, isTabSession: m.isTabSession }));
vi.mock("firebase/auth", () => ({
  isSignInWithEmailLink: m.isSignInWithEmailLink, signInWithEmailLink: m.signInWithEmailLink,
  getRedirectResult: m.getRedirectResult, onAuthStateChanged: m.onAuthStateChanged, signOut: m.signOut,
}));

const LINK = "/?apiKey=k&oobCode=abc&mode=signIn";
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const rememberEmail = (email: string) => localStorage.setItem("emailForSignIn", serializeSignInEmail(email, Date.now()));
let authChanged: (user: User | null) => void;
let root: HTMLElement;

async function start(url = "/", screen: "landing" | "login" = "landing"): Promise<void> {
  history.replaceState(null, "", url);
  vi.resetModules();
  const { startSession } = await import("./session");
  startSession(root, screen);
  await flush();
}

// session.ts listens on window for the life of the page; drop those listeners
// again so one test's session doesn't react to the next test's events.
const added: [string, EventListener][] = [];
const signIn = (uid: string) => { m.auth.currentUser = { uid }; authChanged({ uid } as User); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  m.auth.currentUser = null;
  document.body.innerHTML = `<div id="app"></div>`;
  root = document.getElementById("app")!;
  m.isSignInWithEmailLink.mockImplementation((_a: unknown, href: string) => href.includes("oobCode="));
  m.signInWithEmailLink.mockResolvedValue({});
  m.getRedirectResult.mockResolvedValue(null);
  m.clearOfflineNotes.mockResolvedValue(true);
  m.uploadWaitingEdits.mockResolvedValue(true);
  m.signOut.mockResolvedValue(undefined);
  m.isTabSession.mockReturnValue(false);
  m.cacheOnDevice = false;
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type: string, fn: unknown) => {
    added.push([type, fn as EventListener]);
    add(type, fn as EventListener);
  });
  m.onAuthStateChanged.mockImplementation((_a: unknown, cb: typeof authChanged) => { authChanged = cb; });
});
afterEach(() => {
  added.splice(0).forEach(([type, fn]) => window.removeEventListener(type, fn));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("screen routing", () => {
  it("shows the landing page first, then the app, clearing an old login error", async () => {
    await start();
    authChanged(null);
    expect(m.renderLanding).toHaveBeenCalledOnce();
    authChanged({ uid: "alice" } as User);
    expect(m.clearLoginError).toHaveBeenCalledOnce();
    expect(m.renderApp).toHaveBeenCalledWith(root, { uid: "alice" });
    expect(m.teardownApp).toHaveBeenCalledTimes(2);
  });

  it("starts on the login screen when asked to", async () => {
    await start("/", "login");
    authChanged(null);
    expect(m.renderLogin).toHaveBeenCalledOnce();
    expect(m.renderLanding).not.toHaveBeenCalled();
  });

  it("goes straight to the login screen when opened from a sign-in link", async () => {
    m.signInWithEmailLink.mockReturnValue(new Promise(() => {})); // still completing
    rememberEmail("ada@example.com");
    await start(LINK);
    authChanged(null);
    expect(m.renderLogin).toHaveBeenCalledOnce();
    expect(m.renderLanding).not.toHaveBeenCalled();
  });

  it("shows a failed Google redirect on the login screen, not the landing page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.getRedirectResult.mockRejectedValue(new Error("redirect failed"));
    await start();
    authChanged(null);
    expect(m.renderLogin).toHaveBeenCalledOnce();
    expect(m.renderLanding).not.toHaveBeenCalled();
  });

  it("switches from the landing page when the redirect fails after it's shown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let reject!: (e: Error) => void;
    m.getRedirectResult.mockReturnValue(new Promise((_r, rj) => { reject = rj; }));
    m.renderLanding.mockImplementation((r: HTMLElement) => { r.innerHTML = `<div class="landing"></div>`; });
    await start();
    authChanged(null);
    expect(m.renderLanding).toHaveBeenCalledOnce();
    reject(new Error("redirect failed"));
    await flush();
    expect(m.renderLogin).toHaveBeenCalledWith(root);
  });

  it("says so when a Google redirect comes back without a result", async () => {
    await start("/", "login");
    expect(m.showLoginError).not.toHaveBeenCalled(); // no redirect happened
    sessionStorage.setItem("pendingGoogleRedirect", "1");
    await start("/", "login");
    expect(m.showLoginError).toHaveBeenCalledWith(expect.stringMatching(/Allow pop-ups/));
    expect(sessionStorage.getItem("pendingGoogleRedirect")).toBeNull();
  });

  it("reports an interrupted redirect sign-in only to a signed-out user", async () => {
    m.getRedirectResult.mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await start();
    expect(m.showLoginError).toHaveBeenCalledWith("Sign-in was interrupted — please try again.");

    m.showLoginError.mockClear();
    m.auth.currentUser = { uid: "alice" };
    await start();
    expect(m.showLoginError).not.toHaveBeenCalled();
  });
});

describe("an old offline copy with edits to upload", () => {
  const left = () => localStorage.getItem("offlineNotesLeft");
  beforeEach(() => { m.cacheOnDevice = true; });

  it("is uploaded and deleted before the notes are shown", async () => {
    await start();
    signIn("alice");
    expect(root.childElementCount).toBe(1); // the spinner
    await flush();
    expect(m.uploadWaitingEdits).toHaveBeenCalledWith("alice");
    expect(m.clearOfflineNotes).toHaveBeenCalledOnce();
    expect(left()).toBeNull();
    expect(m.reloadPage).toHaveBeenCalledOnce();
    expect(m.renderApp).not.toHaveBeenCalled();
  });

  it("is used until the next start if that doesn't work now", async () => {
    m.uploadWaitingEdits.mockResolvedValue(false);
    await start();
    signIn("alice");
    await flush();
    expect(m.renderApp).toHaveBeenCalledOnce();
    expect(m.clearOfflineNotes).not.toHaveBeenCalled();
    expect(m.reloadPage).not.toHaveBeenCalled();
  });

  it("is deleted on Sign out, without waiting forever for another tab to let go of it", async () => {
    vi.useFakeTimers();
    m.uploadWaitingEdits.mockResolvedValue(false);
    m.clearOfflineNotes.mockReturnValue(new Promise(() => {}));
    await start();
    signIn("alice");
    localStorage.setItem("signOutAt", `${Date.now()}:alice`);
    authChanged(null);
    expect(left()).toBe("1"); // from the start, in case the tab is closed meanwhile
    await vi.advanceTimersByTimeAsync(4_999);
    expect(m.reloadPage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(m.reloadPage).toHaveBeenCalledOnce();
    expect(left()).toBe("1");
    expect(localStorage.getItem("signOutAt")).toBeNull();
  });

  it("isn't touched when the session ended by itself", async () => {
    m.uploadWaitingEdits.mockResolvedValue(false);
    await start();
    signIn("alice");
    localStorage.setItem("signOutAt", `${Date.now() - 61_000}:alice`);
    authChanged(null);
    await flush();
    expect(m.clearOfflineNotes).not.toHaveBeenCalled();
    expect(left()).toBeNull();
  });

  it("isn't used for a sign-in once another tab wants it deleted", async () => {
    await start();
    authChanged(null);
    localStorage.setItem("offlineNotesLeft", "1");
    signIn("bob");
    expect(m.uploadWaitingEdits).not.toHaveBeenCalled();
    expect(m.reloadPage).toHaveBeenCalledOnce();
  });
});

describe("leaving a session", () => {
  const signOutElsewhere = (value: string | null = `${Date.now()}:alice`) =>
    window.dispatchEvent(new StorageEvent("storage", { key: "signOutAt", newValue: value }));

  it("reloads into the login screen after Sign out, leaving no text behind", async () => {
    await start();
    signIn("alice");
    sessionStorage.setItem("noteDraft:alice:x", "{}");
    localStorage.setItem("signOutAt", `${Date.now()}:alice`);
    authChanged(null);
    await flush();
    expect(m.clearOfflineNotes).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
    expect({ ...sessionStorage }).toEqual({ justSignedOut: "1" });
    expect(m.reloadPage).toHaveBeenCalledOnce();
  });

  it("starts over at once when Sign out is used in another tab", async () => {
    await start();
    signIn("alice");
    sessionStorage.setItem("noteDraft:alice:x", "{}");
    signOutElsewhere();
    await flush();
    expect(m.reloadPage).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("justSignedOut")).toBe("1");
    expect(sessionStorage.getItem("noteDraft:alice:x")).toBeNull();
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it("signs out too if the tabs had separate sessions, but only of the same account", async () => {
    await start();
    signIn("alice");
    signOutElsewhere(`${Date.now()}:bob:tab`);
    await flush();
    expect(m.reloadPage).not.toHaveBeenCalled();
    signOutElsewhere(`${Date.now()}:alice:tab`);
    await flush();
    expect(m.signOut).toHaveBeenCalledOnce();
    expect(m.reloadPage).toHaveBeenCalledOnce();
  });

  it("remembers the session where it lives: on the device, or in this tab", async () => {
    await start();
    signIn("alice");
    expect([localStorage.getItem("signedIn"), sessionStorage.getItem("signedIn")]).toEqual(["1", null]);
    localStorage.clear();
    m.isTabSession.mockReturnValue(true);
    signIn("alice");
    expect([localStorage.getItem("signedIn"), sessionStorage.getItem("signedIn")]).toEqual([null, "1"]);
  });

  it("ignores other storage changes, and sign-outs while signed out", async () => {
    await start();
    signOutElsewhere();
    signIn("alice");
    signOutElsewhere(null); // the marker being removed again
    window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: "dark" }));
    expect(m.reloadPage).not.toHaveBeenCalled();
  });

  it("reloads rather than showing another account on the old Firestore", async () => {
    await start();
    signIn("alice");
    signIn("bob");
    expect(m.reloadPage).toHaveBeenCalledOnce();
    expect(m.renderApp).toHaveBeenCalledOnce();
  });

  it("resumes the app when the page comes back from the back/forward cache", async () => {
    const show = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    await start();
    show(true); // signed out
    signIn("alice");
    show(false); // a normal load
    expect(m.resumeApp).not.toHaveBeenCalled();
    show(true);
    expect(m.resumeApp).toHaveBeenCalledOnce();
  });
});

describe("email sign-in link", () => {
  it("completes with the address saved on this device, then forgets it and cleans the URL", async () => {
    rememberEmail("ada@example.com");
    await start(LINK);
    expect(m.signInWithEmailLink).toHaveBeenCalledWith(m.auth, "ada@example.com", `${location.origin}${LINK}`);
    expect(m.staySignedIn).toHaveBeenCalledWith(false);
    expect(localStorage.getItem("emailForSignIn")).toBeNull();
    expect(location.search).toBe("");
  });

  it("trims the address typed on another device", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("  ada@example.com ");
    await start(LINK);
    expect(m.signInWithEmailLink).toHaveBeenCalledWith(m.auth, "ada@example.com", expect.any(String));
  });

  it("reports a cancelled or blank prompt without trying to sign in", async () => {
    vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("   ");
    await start(LINK);
    await start(LINK);
    expect(m.signInWithEmailLink).not.toHaveBeenCalled();
    expect(m.showLoginError).toHaveBeenCalledTimes(2);
    expect(m.showLoginError).toHaveBeenLastCalledWith(expect.stringMatching(/cancelled/));
  });

  it("reports a failed link and still cleans the URL", async () => {
    rememberEmail("ada@example.com");
    m.signInWithEmailLink.mockRejectedValue(Object.assign(new Error("x"), { code: "auth/invalid-action-code" }));
    await start(LINK);
    expect(m.showLoginError).toHaveBeenCalledWith("This sign-in link has expired or was already used. Request a new one.");
    expect(localStorage.getItem("emailForSignIn")).not.toBeNull();
    expect(location.search).toBe("");
  });

  it("asks which address the link was for when it wasn't the last one used here", async () => {
    rememberEmail("second@example.com");
    m.signInWithEmailLink.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "auth/invalid-email" }));
    const ask = vi.spyOn(window, "prompt").mockReturnValue("first@example.com");
    await start(LINK);
    expect(ask).toHaveBeenCalledOnce();
    expect(m.signInWithEmailLink).toHaveBeenLastCalledWith(m.auth, "first@example.com", `${location.origin}${LINK}`);
    expect(m.showLoginError).not.toHaveBeenCalled();
  });

  it("doesn't ask for an address when an old link is opened while signed in", async () => {
    m.auth.currentUser = { uid: "alice" };
    const ask = vi.spyOn(window, "prompt").mockReturnValue(null);
    await start(LINK);
    expect(ask).not.toHaveBeenCalled();
    expect(m.showLoginError).not.toHaveBeenCalled();
    expect(location.search).toBe("");
  });

  it("stays quiet about a failed link when someone is already signed in", async () => {
    rememberEmail("ada@example.com");
    m.auth.currentUser = { uid: "alice" };
    m.signInWithEmailLink.mockRejectedValue(new Error("expired"));
    await start(LINK);
    expect(m.showLoginError).not.toHaveBeenCalled();
  });
});
