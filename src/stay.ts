import { setPersistence, browserLocalPersistence, browserSessionPersistence, indexedDBLocalPersistence } from "firebase/auth";
import { auth } from "./firebase";
import { storageBlocked, tabStore } from "./storage";

// "Stay signed in" on the login screen. Without it the session lives in
// sessionStorage, so it ends when the tab is closed. Sign-ins started
// afterwards use it; Firebase keeps the order, so there's no need to wait
// (Safari blocks popups that don't open right at the click).
export async function staySignedIn(stay: boolean): Promise<void> {
  if (storageBlocked()) return; // Firebase only has memory then
  const onDevice = typeof indexedDB === "undefined" ? browserLocalPersistence : indexedDBLocalPersistence;
  try { await setPersistence(auth, stay ? onDevice : browserSessionPersistence); }
  catch (err: unknown) { console.warn("Sign-in duration not set:", err); }
}

// Whether this tab's session ends with the tab (the SDK's storage key).
export function isTabSession(): boolean { return tabStore.keys("firebase:authUser:").length > 0; }
