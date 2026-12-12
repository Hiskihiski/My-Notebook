import {
  getRedirectResult, onAuthStateChanged,
  isSignInWithEmailLink, signInWithEmailLink, signOut,
} from "firebase/auth";
import { auth, cacheOnDevice } from "./firebase";
import { renderLanding } from "./landing";
import { renderLogin, showLoginError, clearLoginError } from "./login";
import { EMAIL_FOR_SIGN_IN_KEY, parseSignInEmail, parseSignInStay } from "./email-link";
import { isTabSession, staySignedIn } from "./stay";
import { dropAllTexts } from "./draft-store";
import { linkSignInErrorMessage } from "./auth-errors";
import { renderApp, resumeApp, teardownApp } from "./app";
import {
  SIGNED_IN_KEY, PENDING_REDIRECT_KEY, STAY_KEY, SIGNED_OUT_KEY, SIGN_OUT_AT_KEY, NOTES_LEFT_KEY, setFlag, recentSignOut, type SignedOutScreen,
} from "./boot";
import { clearOfflineNotes, uploadWaitingEdits } from "./offline-cache";
import { notesLeft } from "./old-copy";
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
    const stay = parseSignInStay(store.get(EMAIL_FOR_SIGN_IN_KEY));
    if (!email) {
      // An old link opened again while signed in: don't ask for anything.
      await auth.authStateReady();
      if (auth.currentUser) return;
      // Opened on a different device/browser than the one that requested it.
      email = askEmail();
    } else {
      try {
        await auth.authStateReady();
        if (!auth.currentUser) await staySignedIn(stay);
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

// Signed out after having been signed in on this page. Reloading into the login
// screen clears the notes from memory. If Firestore used an old offline copy
// (old-copy.ts) and the user chose to sign out (Sign out button in this or
// another tab, within the last minute), that goes first. A session that ended
// otherwise (revoked elsewhere) keeps it until the next sign-in, as it has
// edits that aren't on the server.
async function leaveSession(root: HTMLElement): Promise<void> {
  showSpinner(root);
  if (recentSignOut(() => localStorage, Date.now())) {
    dropAllTexts(); // here too: Auth can be quicker than the storage event below
    if (cacheOnDevice) await clearInTime();
    store.remove(SIGN_OUT_AT_KEY);
  }
  setFlag(() => sessionStorage, SIGNED_OUT_KEY, true);
  reloadPage();
}

// Before notes are shown: gets rid of the old offline copy. If its edits can't
// be uploaded now, the app uses it until the next start.
async function replaceOldCopy(uid: string): Promise<boolean> {
  if (!(await uploadWaitingEdits(uid)) || auth.currentUser?.uid !== uid) return false;
  await clearInTime();
  reloadPage();
  return true;
}

function showSpinner(root: HTMLElement): void {
  root.innerHTML = `<div id="app-loading" style="background:var(--bg)"><span></span></div>`;
}

// Deleting the offline notes can wait forever on another tab; don't leave the
// user on the spinner.
const CLEAR_TIMEOUT_MS = 5000;
async function clearInTime(): Promise<void> {
  setFlag(() => localStorage, NOTES_LEFT_KEY, true); // first: the tab may be closed meanwhile (main.ts then tries again)
  const done = await Promise.race([
    clearOfflineNotes(),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CLEAR_TIMEOUT_MS)),
  ]);
  if (done) store.remove(NOTES_LEFT_KEY);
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
    .finally(() => {
      setFlag(() => sessionStorage, PENDING_REDIRECT_KEY, false);
      setFlag(() => sessionStorage, STAY_KEY, false);
    });

  let uidHere: string | null = null; // signed in on this page

  // Sign out was used for this account in another tab. Auth's polling can miss
  // that if someone signs in again soon (background tabs poll rarely), so don't
  // wait for it: start over with whoever is signed in by then. Only if the two
  // tabs had separate sessions (stay.ts) does this one have to sign out itself.
  window.addEventListener("storage", (e) => {
    if (e.key !== SIGN_OUT_AT_KEY || !e.newValue || !uidHere) return;
    const [, uid, tabOnly] = e.newValue.split(":");
    if (uid !== undefined && uid !== uidHere) return;
    uidHere = null;
    dropAllTexts();
    teardownApp();
    showSpinner(root);
    setFlag(() => sessionStorage, SIGNED_OUT_KEY, true);
    void (tabOnly || isTabSession() ? signOut(auth).catch(console.error) : Promise.resolve()).then(reloadPage);
  });

  window.addEventListener("pageshow", (e) => {
    if (e.persisted && uidHere) resumeApp(); // from the back/forward cache
  });

  onAuthStateChanged(auth, (user) => {
    teardownApp();
    // Another account, without a sign-out seen in between: start clean. Or
    // another tab wants the old offline copy this page uses deleted.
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
    const own = isTabSession();
    setFlag(() => sessionStorage, SIGNED_IN_KEY, own);
    if (!own) setFlag(() => localStorage, SIGNED_IN_KEY, user !== null);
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
      if (!cacheOnDevice) { renderApp(root, user); return; }
      showSpinner(root);
      void replaceOldCopy(user.uid).then((done) => {
        if (!done && auth.currentUser?.uid === user.uid) renderApp(root, user);
      });
    } else if (firstLoad) {
      renderLanding(root, () => renderLogin(root));
    } else {
      renderLogin(root);
    }
  });
}
