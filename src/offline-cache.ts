import { terminate, clearIndexedDbPersistence, waitForPendingWrites } from "firebase/firestore";
import { db } from "./firebase";
import { removeTabState, waitingEdits } from "./old-copy";

// True once every write has reached the server; false if some are still
// pending after `timeoutMs` (typically offline).
export async function pendingWritesSynced(timeoutMs = 3000): Promise<boolean> {
  try {
    return await Promise.race([
      waitForPendingWrites(db).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
  } catch { return false; } // also when a stopped Firestore throws right away
}

// While Firestore uses an old offline copy (see old-copy.ts): uploads this
// user's edits from it. False if that takes too long.
const UPLOAD_TIMEOUT_MS = 10_000;
export async function uploadWaitingEdits(uid: string): Promise<boolean> {
  waitForPendingWrites(db).catch(() => {}); // starts Firestore, which then sends them
  for (const end = Date.now() + UPLOAD_TIMEOUT_MS; Date.now() < end && navigator.onLine;) {
    if (!(await waitingEdits(uid))) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

// Terminates Firestore and deletes the old offline copy; true if it was deleted.
// The page must reload afterwards: `db` is a module singleton that can't be
// used once terminated. Deleting waits, possibly forever, while another tab
// keeps the copy open (a suspended one can't let go), so callers need a timeout.
export async function clearOfflineNotes(): Promise<boolean> {
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (err: unknown) {
    console.warn("Offline notes not cleared:", err);
    return false;
  }
  removeTabState();
  return true;
}
