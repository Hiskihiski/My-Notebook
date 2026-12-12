import { NOTES_LEFT_KEY } from "./boot";
import { store } from "./storage";

// Until 2.1.9 Firestore kept an offline copy of the notes on the device. Now
// they are only on the server, so a copy that is still there gets deleted,
// after edits that never got there are uploaded (session.ts). Free of Firebase:
// main.ts looks for a copy on every visit.

export const PROJECT_ID = "my-notebook-web";
const DB_NAME = `firestore/[DEFAULT]/${PROJECT_ID}/main`; // the SDK's name for it

// A copy is to be deleted no matter what's in it (after a sign-out).
export function notesLeft(): boolean { return store.get(NOTES_LEFT_KEY) === "1"; }

// True once checkOldCopy found edits to upload: firebase.ts then opens the copy
// one more time.
let toUpload = false;
export function uploadOldCopy(): boolean { return toUpload; }

// Opening can hang (Chrome, while a frozen tab blocks deleting it).
const CHECK_TIMEOUT_MS = 3000;
let checked: Promise<void> | null = null;
export function checkOldCopy(): Promise<void> {
  checked ??= Promise.race([check(), new Promise<void>((resolve) => setTimeout(resolve, CHECK_TIMEOUT_MS))]);
  return checked;
}

async function check(): Promise<void> {
  if (notesLeft()) { deleteOldCopy(); return; }
  const waiting = await waitingEdits();
  if (waiting) toUpload = true;
  else if (waiting === 0) deleteOldCopy();
}

// How many edits in the copy (of one user, or all) haven't reached the server;
// null if there is no copy.
export async function waitingEdits(uid?: string): Promise<number | null> {
  try {
    if (indexedDB.databases && !(await indexedDB.databases()).some((d) => d.name === DB_NAME)) return null;
    return await new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME);
      req.onupgradeneeded = () => { req.transaction?.abort(); }; // there's none: don't create it
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const idb = req.result;
        const done = (n: number): void => { idb.close(); resolve(n); };
        try {
          const edits = idb.transaction("mutations").objectStore("mutations");
          const count = uid === undefined ? edits.count()
            : edits.index("userMutationsIndex").count(IDBKeyRange.bound([uid], [uid, []])); // [uid, number]
          count.onsuccess = () => done(count.result);
          count.onerror   = () => done(0);
        } catch { done(0); } // store missing: Firestore never got to use it
      };
    });
  } catch { return null; } // IndexedDB blocked
}

// Finishes once no tab holds on to it any more; until then every visit tries again.
function deleteOldCopy(): void {
  try {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => { removeTabState(); store.remove(NOTES_LEFT_KEY); };
  } catch { /* IndexedDB blocked */ }
}

// Firestore's multi-tab bookkeeping.
export function removeTabState(): void { store.keys("firestore_").forEach(store.remove); }
