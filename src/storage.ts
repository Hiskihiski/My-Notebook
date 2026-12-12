// localStorage and sessionStorage throw on any access when the browser blocks
// site data (cookies disabled), and setItem throws when storage is full.
// Nothing the app keeps there is essential, so treat those cases as empty
// storage rather than letting startup or a save crash.
export function storageBlocked(): boolean {
  try { localStorage.getItem("theme"); return false; } catch { return true; }
}

// Takes a getter, as merely touching `localStorage` can throw.
function safeStore(storage: () => Storage) {
  return {
    get(key: string): string | null {
      try { return storage().getItem(key); } catch { return null; }
    },
    set(key: string, value: string): void {
      try { storage().setItem(key, value); } catch { /* blocked or full */ }
    },
    remove(key: string): void {
      try { storage().removeItem(key); } catch { /* blocked */ }
    },
    keys(prefix: string): string[] {
      try {
        const s = storage();
        return Array.from(s, (_, i) => s.key(i) ?? "").filter((k) => k.startsWith(prefix));
      } catch { return []; } // blocked
    },
  };
}

export const store    = safeStore(() => localStorage);
// Gone once the tab is closed; nothing about the notes is kept for longer.
export const tabStore = safeStore(() => sessionStorage);
