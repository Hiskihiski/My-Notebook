// Its own module so tests can mock it (jsdom can't reload).

let unsaved: (() => boolean) | null = null;

// The browser asks before the tab is closed or reloaded while `fn` says that
// something would be lost. Not all do (iOS); null: nothing to ask about.
export function guardLeaving(fn: (() => boolean) | null): void {
  unsaved = fn;
  if (fn) window.addEventListener("beforeunload", ask); else window.removeEventListener("beforeunload", ask);
}
function ask(e: BeforeUnloadEvent): void {
  if (unsaved?.()) { e.preventDefault(); e.returnValue = true; }
}

export function reloadPage(): void {
  guardLeaving(null);
  window.location.reload();
}
