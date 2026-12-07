import {
  getRedirectResult, onAuthStateChanged,
  isSignInWithEmailLink, signInWithEmailLink,
} from "firebase/auth";
import { auth, cacheOnDevice } from "./firebase";
import { renderLanding } from "./landing";
import { renderLogin, showLoginError, clearLoginError } from "./login";
import { EMAIL_FOR_SIGN_IN_KEY, parseSignInEmail } from "./email-link";
import { linkSignInErrorMessage } from "./auth-errors";
import { renderApp, resumeApp, teardownApp } from "./app";
import {
  SIGNED_IN_KEY, PENDING_REDIRECT_KEY, SIGNED_OUT_KEY, SIGN_OUT_AT_KEY, NOTES_LEFT_KEY, setFlag, recentSignOut, type SignedOutScreen,
} from "./boot";
import { clearOfflineNotes, deleteLeftNotes } from "./offline-cache";
import { reloadPage } from "./page";
import { store } from "./storage";

// Only ever loaded via import() from main.ts, so it gets its own chunk:
// importing it starts Firebase (App Check first, see firebase.ts).

// The address a sign-in link was sent to (null if none, expired or blocked).
function rememberedEmail(): string | null {
  try { return parseSignInEmail(localStorage.getItem(EMAIL_FOR_SIGN_IN_KEY), Date.now()); }
  catch { return null; } // site data blocked
}

// Set before leaving for Google's sign-in page (login.ts).
function pendingRedirect(): boolean {
  try { return sessionStorage.getItem(PENDING_REDIRECT_KEY) === "1"; }
  catch { return false; } // site data blocked
}

function forgetEmail(): void {
  setFlag(() => localStorage, EMAIL_FOR_SIGN_IN_KEY, false); // removes the key; tolerates blocked storage
}

// Completes passwordless sign-in when the page is opened from an emailed link.
async function completeEmailLinkSignIn(): Promise<void> {
  const link = window.location.href;
  // Trimmed: mobile keyboards add a space after an autocompleted address.
  const askEmail = (): string | null => window.prompt("Confirm your email to finish signing in:")?.trim() || null;
  try {
    let email = rememberedEmail();
    if (!email) {
      // An old link opened again while signed in: don't ask for anything.
      await auth.authStateReady();
      if (auth.currentUser) return;
      // Opened on a different device/browser than the one that requested it.
      email = askEmail();
    } else {
      try {
        await signInWithEmailLink(auth, email, link);
        forgetEmail();
        return;
      } catch (err: unknown) {
        if ((err as { code?: string }).code !== "auth/invalid-email" || auth.currentUser) throw err;
        email = askEmail(); // the link was sent to another address than the last one used here
      }
    }
    if (!email) {
      showLoginError("Sign-in cancelled. Open the link in your email again to continue.");
      return;
    }
    await signInWithEmailLink(auth, email, link);
    forgetEmail();
  } catch (err: unknown) {
    // Already signed in (an old link opened again): nothing to report.
    if (!auth.currentUser) showLoginError(linkSignInErrorMessage(err));
  } finally {
    // Strip the oobCode etc. from the address bar either way.
    window.history.replaceState(null, "", window.location.pathname);
  }
}

// Signed out after having been signed in on this page. If the user chose to
// sign out (Sign out button in this or another tab, within the last minute),
// remove this account's offline copy of the notes from the device. A session
// that ended otherwise (revoked elsewhere) keeps it: once Auth has switched
// users, Firestore can no longer tell whether edits are still unsynced, and
// they would be lost. Then reload into the login screen.
async function leaveSession(root: HTMLElement): Promise<void> {
  showSpinner(root);
  if (recentSignOut(() => localStorage, Date.now())) {
    const done = await clearInTime();
    setFlag(() => localStorage, NOTES_LEFT_KEY, !done); // startSession keeps trying
    store.remove(SIGN_OUT_AT_KEY);
  }
  setFlag(() => sessionStorage, SIGNED_OUT_KEY, true);
  reloadPage();
}

function showSpinner(root: HTMLElement): void {
  root.innerHTML = `<div id="app-loading" style="background:var(--bg)"><span></span></div>`;
}

// Deleting the offline notes can wait forever on another tab; don't leave the
// user on the spinner.
const CLEAR_TIMEOUT_MS = 5000;
function clearInTime(): Promise<boolean> {
  return Promise.race([
    clearOfflineNotes(),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CLEAR_TIMEOUT_MS)),
  ]);
}

let started = false;

// Routes auth state to the screens. While signed out, the first render shows
// `firstSignedOutScreen`; every later one shows the login screen.
export function startSession(root: HTMLElement, firstSignedOutScreen: SignedOutScreen): void {
  if (started) return; // a second onAuthStateChanged listener would render twice
  started = true;

  let isFirstAuthLoad = firstSignedOutScreen === "landing";

  if (isSignInWithEmailLink(auth, window.location.href)) {
    // Route the signed-out state to the login screen (not the landing page)
    // so a failed link has somewhere to surface its error.
    isFirstAuthLoad = false;
    completeEmailLinkSignIn().catch(console.error);
  }

  // On web.app, browsers that isolate third-party storage lose the result of a
  // redirect via firebaseapp.com: it ends up null, without an error.
  const redirected = firstSignedOutScreen === "login" && pendingRedirect();
  getRedirectResult(auth)
    .then((result) => {
      if (redirected && !result && !auth.currentUser) {
        showLoginError("Google sign-in didn't finish. Allow pop-ups for this site, then try again.");
      }
    })
    .catch((err: unknown) => {
      console.error("getRedirectResult:", err);
      if (auth.currentUser) return;
      showLoginError("Sign-in was interrupted — please try again.");
      // The user was mid sign-in: show the error on the login screen rather
      // than behind the landing page's "Get started", like a failed email link.
      if (isFirstAuthLoad) isFirstAuthLoad = false;
      else if (root.querySelector(".landing")) renderLogin(root);
    })
    .finally(() => setFlag(() => sessionStorage, PENDING_REDIRECT_KEY, false));

  // The last sign-out couldn't delete the offline notes: try again. Nobody's
  // notes get in there meanwhile (firebase.ts).
  const notesLeft = (): boolean => store.get(NOTES_LEFT_KEY) === "1";
  if (notesLeft()) void deleteLeftNotes().then((done) => { if (done) store.remove(NOTES_LEFT_KEY); });

  let uidHere: string | null = null; // signed in on this page

  // Sign out was used in another tab, which now deletes the offline notes. That
  // stops Firestore here for good, and Auth's polling can miss the sign-out
  // altogether if someone signs in again soon (background tabs poll rarely), so
  // don't wait for it: start over with whoever is signed in by then.
  window.addEventListener("storage", (e) => {
    if (e.key !== SIGN_OUT_AT_KEY || !e.newValue || !uidHere) return;
    teardownApp();
    showSpinner(root);
    setFlag(() => sessionStorage, SIGNED_OUT_KEY, true);
    reloadPage();
  });

  window.addEventListener("pageshow", (e) => {
    if (e.persisted && uidHere) resumeApp(); // from the back/forward cache
  });

  onAuthStateChanged(auth, (user) => {
    teardownApp();
    // Another account, without a sign-out seen in between: Firestore may have
    // been stopped by the tab that switched (see above). Or another tab failed
    // to delete the offline notes since this page loaded (see firebase.ts).
    if (user && ((uidHere && user.uid !== uidHere) || (cacheOnDevice && notesLeft()))) {
      window.history.replaceState(null, "", window.location.pathname); // a used sign-in link
      showSpinner(root);
      reloadPage();
      return;
    }
    const wasSignedIn = uidHere !== null;
    uidHere = user?.uid ?? null;
    // Lets main.ts start Firebase right away on the next visit (and not at all
    // once signed out).
    setFlag(() => localStorage, SIGNED_IN_KEY, user !== null);
    // Signed in by any method: a remembered link address is no longer needed;
    // expired ones are dropped too so the address doesn't stay on the device.
    if (user || rememberedEmail() === null) forgetEmail();
    const firstLoad = isFirstAuthLoad;
    isFirstAuthLoad = false;
    if (!user && wasSignedIn) {
      void leaveSession(root);
      return;
    }
    if (user) {
      clearLoginError();
      renderApp(root, user);
    } else if (firstLoad) {
      renderLanding(root, () => renderLogin(root));
    } else {
      renderLogin(root);
    }
  });
}
