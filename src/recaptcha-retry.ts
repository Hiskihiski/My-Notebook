// The App Check SDK adds reCAPTCHA's script tag once and only handles its
// load event. If that one request fails (started offline, a network hiccup),
// the App Check token never arrives, and every Auth and Firestore request
// waits for it until the page is reloaded: notes silently stop syncing.
// So fetch the script again when the connection returns, or after a while
// (navigator.onLine can be wrong), and hand it to the SDK's load handler.
const SCRIPT = 'script[src^="https://www.google.com/recaptcha/enterprise.js"]';
const FIRST_DELAY_MS = 5_000;
const MAX_DELAY_MS   = 300_000;

// Call right after initializeAppCheck, before the script can have failed.
export function retryRecaptchaScript(): void {
  const script = document.querySelector<HTMLScriptElement>(SCRIPT);
  if (script) watch(script, FIRST_DELAY_MS);
}

function watch(script: HTMLScriptElement, delay: number): void {
  script.addEventListener("error", () => {
    const retry = (): void => {
      clearTimeout(timer);
      window.removeEventListener("online", retry);
      const next = document.createElement("script");
      next.src = script.src;
      next.onload = script.onload;
      watch(next, Math.min(delay * 2, MAX_DELAY_MS));
      script.replaceWith(next);
    };
    const timer = setTimeout(retry, delay);
    window.addEventListener("online", retry);
  }, { once: true });
}
