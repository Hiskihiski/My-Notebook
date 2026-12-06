// Its own module so tests can mock it (jsdom can't reload).
export function reloadPage(): void { window.location.reload(); }
