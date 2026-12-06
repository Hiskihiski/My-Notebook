// What to tell the user about a failed sign-in. The SDK's own messages are only
// codes ("Firebase: Error (auth/network-request-failed)."). No Firebase imports,
// so it can be unit-tested.
const MESSAGES: Record<string, string> = {
  "auth/network-request-failed": "No connection. Check your internet and try again.",
  "auth/too-many-requests":      "Too many attempts. Wait a few minutes, then try again.",
  "auth/user-disabled":          "This account has been disabled.",
  "auth/invalid-email":          "That email address isn't valid.",
  "auth/quota-exceeded":         "No more sign-in emails can be sent today. Continue with Google or your password instead, or try again tomorrow.",
};

const codeOf = (err: unknown): string => (err as { code?: string } | null)?.code ?? "";

export function authErrorMessage(err: unknown): string {
  const code = codeOf(err);
  if (Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
  return `Something went wrong. Please try again.${code ? ` (${code})` : ""}`;
}

// For an emailed sign-in link that didn't work.
export function linkSignInErrorMessage(err: unknown): string {
  switch (codeOf(err)) {
    case "auth/invalid-action-code":
    case "auth/expired-action-code":
      return "This sign-in link has expired or was already used. Request a new one.";
    case "auth/network-request-failed":
      return "No connection. Open the link in your email again once you're online.";
    case "auth/invalid-email":
      return "The link was sent to a different email address. Open it again and enter that one.";
    default:
      return authErrorMessage(err);
  }
}
