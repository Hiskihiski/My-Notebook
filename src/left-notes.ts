import { NOTES_LEFT_KEY } from "./boot";
import { store } from "./storage";

// The offline copy of the notes that a sign-out couldn't delete. Free of
// Firebase, so that main.ts can try again on any visit.

export const PROJECT_ID = "my-notebook-web";

export function notesLeft(): boolean { return store.get(NOTES_LEFT_KEY) === "1"; }

// Deletes it once no tab holds on to it any more. Nobody's notes get in there
// meanwhile (firebase.ts).
export function deleteLeftNotes(): void {
  if (!notesLeft()) return;
  try {
    const req = indexedDB.deleteDatabase(`firestore/[DEFAULT]/${PROJECT_ID}/main`); // the SDK's name for it
    req.onsuccess = () => { removeTabState(); store.remove(NOTES_LEFT_KEY); };
  } catch { /* IndexedDB blocked */ }
}

// Firestore's multi-tab bookkeeping.
export function removeTabState(): void { store.keys("firestore_").forEach(store.remove); }
