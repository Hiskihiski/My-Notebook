import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import {
  initializeFirestore, memoryLocalCache, persistentLocalCache, persistentMultipleTabManager,
} from "firebase/firestore";
import {
  initializeAuth, browserLocalPersistence, browserPopupRedirectResolver, browserSessionPersistence, indexedDBLocalPersistence,
  GoogleAuthProvider,
} from "firebase/auth";
import { retryRecaptchaScript } from "./recaptcha-retry";
import { storageBlocked, tabStore } from "./storage";
import { uploadOldCopy, PROJECT_ID } from "./old-copy";
import { PENDING_REDIRECT_KEY, STAY_KEY } from "./boot";

// This config is public by design — security is enforced by Firestore rules
// and Firebase Auth, not by hiding these identifiers. The API key is read from
// an env var so the (rotated, restricted) key lives in a gitignored .env rather
// than in source control.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: "my-notebook-web.firebaseapp.com",
  projectId: PROJECT_ID,
  storageBucket: "my-notebook-web.firebasestorage.app",
  messagingSenderId: "774734979683",
  appId: "1:774734979683:web:137ae2206e6b0f59560e56",
  measurementId: "G-B8HHF0C91C",
};

// reCAPTCHA Enterprise site key (public). Its allowed domains are the two
// production hosts only — never localhost.
const RECAPTCHA_SITE_KEY = "6LdQQNYtAAAAALWqxc2O8UrAVw55rUvGiTWTYJ8S";

const fbApp = initializeApp(firebaseConfig);

// App Check must start before any other Firebase service so every request
// carries a token. `npm run dev` uses a debug token instead of reCAPTCHA: the
// SDK prints one to the console on first run — register it in the Firebase
// console (App Check → Apps → Manage debug tokens), or pin one via
// VITE_APPCHECK_DEBUG_TOKEN. Production builds never set a debug token.
if (import.meta.env.DEV) {
  self.FIREBASE_APPCHECK_DEBUG_TOKEN = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || true;
}
initializeAppCheck(fbApp, {
  provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
  isTokenAutoRefreshEnabled: true,
});
retryRecaptchaScript();

// Notes are only kept in memory, so nothing stays on the device. The exception
// is an offline copy from an older version with edits to upload (old-copy.ts);
// the multi-tab cache needs localStorage.
export const cacheOnDevice = uploadOldCopy() && !storageBlocked();
export const db = initializeFirestore(fbApp, {
  localCache: cacheOnDevice
    ? persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    : memoryLocalCache(),
});

// Where the session is looked for; a new one goes to the first place, which is
// this tab only unless "Stay signed in" is ticked (stay.ts). That's forgotten
// while away on Google's sign-in page, hence STAY_KEY.
const onDevice = [indexedDBLocalPersistence, browserLocalPersistence];
const stay     = tabStore.get(PENDING_REDIRECT_KEY) === "1" && tabStore.get(STAY_KEY) === "1";
export const auth = initializeAuth(fbApp, {
  persistence: stay ? [...onDevice, browserSessionPersistence] : [browserSessionPersistence, ...onDevice],
  popupRedirectResolver: browserPopupRedirectResolver,
});
export const gProvider = new GoogleAuthProvider();
