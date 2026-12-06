import { describe, it, expect } from "vitest";
import { authErrorMessage, linkSignInErrorMessage } from "./auth-errors";

// The SDK's messages in production builds.
const sdk = (code: string) => Object.assign(new Error(`Firebase: Error (${code}).`), { code });

describe("authErrorMessage", () => {
  it.each(["network-request-failed", "too-many-requests", "user-disabled", "invalid-email", "quota-exceeded"])(
    "explains auth/%s in words", (name) => {
      expect(authErrorMessage(sdk(`auth/${name}`))).not.toMatch(/firebase|auth\//i);
    });

  it("points to other sign-in methods when the daily quota is used up", () => {
    expect(authErrorMessage(sdk("auth/quota-exceeded"))).toMatch(/Google or your password/);
  });

  it("keeps the code of other errors, if there is one", () => {
    expect(authErrorMessage(sdk("auth/internal-error"))).toBe("Something went wrong. Please try again. (auth/internal-error)");
    for (const err of [new Error("x"), null, undefined]) expect(authErrorMessage(err)).toBe("Something went wrong. Please try again.");
  });
});

describe("linkSignInErrorMessage", () => {
  it("asks for a new link only when the old one is no good", () => {
    expect(linkSignInErrorMessage(sdk("auth/invalid-action-code"))).toMatch(/Request a new one/);
    expect(linkSignInErrorMessage(sdk("auth/expired-action-code"))).toMatch(/Request a new one/);
    expect(linkSignInErrorMessage(sdk("auth/network-request-failed"))).toMatch(/Open the link in your email again/);
    expect(linkSignInErrorMessage(sdk("auth/invalid-email"))).toMatch(/different email address/);
    expect(linkSignInErrorMessage(sdk("auth/user-disabled"))).toMatch(/disabled/);
  });
});
