"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ErrorAlert, useAction } from "@/components/form";
import { ApiError, authApi } from "@/lib/api";
import { PasswordInput } from "@/components/password-input";
import { passkeysSupported, signInWithPasskey } from "@/lib/passkey";

export default function SignInPage() {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [resentTo, setResentTo] = useState<string | null>(null);
  const [canPasskey, setCanPasskey] = useState(false);

  // Saved passkeys show up in the email box's suggestions on browsers that support it.
  useEffect(() => {
    if (!passkeysSupported()) return;
    setCanPasskey(true);
    signInWithPasskey({ autofill: true })
      .then((ok) => ok && router.push("/dashboard"))
      .catch(() => {});
  }, [router]);

  async function passkey() {
    setResentTo(null);
    await run(async () => {
      if (await signInWithPasskey()) router.push("/dashboard");
    });
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email"));
    setResentTo(null);
    try {
      const res = await authApi.signIn({ email, password: String(f.get("password")) });
      // Two-step sign-in turned on → code step. Otherwise straight in.
      router.push(res.twoFactorRedirect ? "/two-factor" : "/dashboard");
    } catch (err) {
      // Email not confirmed yet: the API has just re-sent the link.
      if (err instanceof ApiError && err.status === 403 && err.code === "EMAIL_NOT_VERIFIED") {
        setResentTo(email);
        return;
      }
      await run(() => Promise.reject(err));
    }
  }

  return (
    <div className="auth-wrap">
      <div className="card">
        <h1>Sign in</h1>
        <form className="stack" onSubmit={onSubmit}>
          <ErrorAlert error={error} />
          {resentTo && (
            <div className="alert ok" role="status">
              Please confirm your email first. We've sent a new confirmation link to <strong>{resentTo}</strong>.
            </div>
          )}
          <label>
            Email
            <input type="email" name="email" autoComplete="username webauthn" required />
          </label>
          <label>
            Password
            <PasswordInput name="password" autoComplete="current-password" required />
          </label>
          <button className="btn" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        {canPasskey && (
          <>
            <div className="or-line" aria-hidden="true">
              <span>or</span>
            </div>
            <button type="button" className="btn ghost passkey-btn" disabled={busy} onClick={() => void passkey()}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="9" cy="8" r="4" />
                <path d="M2 21c0-3.9 3.1-7 7-7 1.3 0 2.5.3 3.5.9" />
                <circle cx="17.5" cy="14.5" r="2.5" />
                <path d="M17.5 17v4.5M17.5 19.5h2" />
              </svg>
              Sign in with a passkey
            </button>
          </>
        )}
        <p className="muted" style={{ marginTop: 16 }}>
          <Link href="/forgot-password">Forgot password?</Link> · <Link href="/sign-up">Create an account</Link>
        </p>
      </div>
    </div>
  );
}
