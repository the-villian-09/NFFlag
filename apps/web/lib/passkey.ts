"use client";

/**
 * Passkeys in the browser: Face ID, fingerprint, Windows Hello, a phone or a
 * security key. Optional; email + password always keeps working.
 */
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { authApi } from "./api";

export const passkeysSupported = () => typeof window !== "undefined" && browserSupportsWebAuthn();

/** The person closed the prompt or it timed out: not an error to show. */
function cancelled(err: unknown) {
  const name = (err as { name?: string })?.name;
  return name === "NotAllowedError" || name === "AbortError";
}

/**
 * Sign in with a passkey. autofill = offer saved passkeys in the email box's
 * suggestions (waits quietly until the person picks one).
 * Returns true when signed in, false when the person backed out.
 */
export async function signInWithPasskey({ autofill = false } = {}): Promise<boolean> {
  if (autofill && !(await browserSupportsWebAuthnAutofill())) return false;
  const optionsJSON = await authApi.passkeySignInOptions();
  let response;
  try {
    // Ask for face / fingerprint / PIN up front; the server refuses a sign-in without it.
    response = await startAuthentication({ optionsJSON: { ...optionsJSON, userVerification: "required" } as never, useBrowserAutofill: autofill });
  } catch (err) {
    if (cancelled(err)) return false;
    throw new Error("That passkey didn't work. Try again, or sign in with your email and password.");
  }
  await authApi.passkeySignIn(response);
  return true;
}

/** A sensible default name for a new passkey, from the device it's made on. */
export function deviceName() {
  const ua = navigator.userAgent;
  if (/iphone/i.test(ua)) return "iPhone";
  if (/ipad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "iPad";
  if (/android/i.test(ua)) return "Android phone";
  if (/macintosh/i.test(ua)) return "Mac";
  if (/windows/i.test(ua)) return "Windows computer";
  return "This device";
}

/** Adds a passkey to the signed-in account. Returns false when the person backed out. */
export async function addPasskey(name: string): Promise<boolean> {
  const optionsJSON = await authApi.passkeyAddOptions();
  let response;
  try {
    response = await startRegistration({ optionsJSON: optionsJSON as never });
  } catch (err) {
    if ((err as { name?: string })?.name === "InvalidStateError") throw new Error("This device already has a passkey for your account.");
    if (cancelled(err)) return false;
    throw new Error("Couldn't create the passkey. Try again.");
  }
  await authApi.passkeyAdd(response, name);
  return true;
}
