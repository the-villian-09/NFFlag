/**
 * Authentication: email + password with email confirmation, password reset, sessions, optional
 * two-step sign-in (emailed code or authenticator app, user's choice) and optional passkeys.
 * A role can be set to require an authenticator app (roles.requires_totp,
 * off by default) without a code change.
 *
 * Mounted at /api/auth/* (Vercel proxies the browser's /api/* to Cloud Run,
 * so cookies are first-party on APP_BASE_URL).
 *
 * BACKLOG — Google / Microsoft sign-in: add `socialProviders` here, e.g.
 *   socialProviders: {
 *     google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
 *     microsoft: { clientId: ..., clientSecret: ..., tenantId: "common" },
 *   }
 * gated by the `auth.google` / `auth.microsoft` feature flags in the UI.
 * Users, roles and MFA policy are unchanged: a provider login is one more
 * row in the `account` table for the same user.
 */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { captcha } from "better-auth/plugins/captcha";
import { twoFactor } from "better-auth/plugins/two-factor";
import { passkey } from "@better-auth/passkey";
import { eq } from "drizzle-orm";
import { env } from "../../config.js";
import { db } from "../../db/client.js";
import * as schema from "../../db/schema/index.js";
import { getEmailSender } from "../../lib/email.js";
import { takeEmailQuota } from "../../lib/email-quota.js";
import { templates } from "../../lib/email-templates.js";
import { logger } from "../../lib/logger.js";
import { AUTH_CAPTCHA_ENDPOINTS, allowedHostnames } from "../../lib/turnstile.js";
import { loadAccess } from "../platform/access.js";
import { publish } from "../platform/outbox.js";

const ONE_DAY = 60 * 60 * 24;

/** WebAuthn authenticator data: 32-byte RP ID hash, then a flags byte; bit 2 (0x04) = user verified. */
export function userVerified(authenticatorData: string | undefined) {
  if (typeof authenticatorData !== "string") return false;
  const bytes = Buffer.from(authenticatorData, "base64url");
  return bytes.length >= 37 && (bytes[32]! & 0x04) !== 0;
}

export const auth = betterAuth({
  appName: "NFFL",
  baseURL: env.APP_BASE_URL,
  basePath: "/api/auth",
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.APP_BASE_URL],

  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      twoFactor: schema.twoFactor,
      passkey: schema.passkey,
      rateLimit: schema.rateLimit,
    },
  }),

  user: {
    additionalFields: {
      status: { type: "string", required: false, defaultValue: "active", input: false },
      locale: { type: "string", required: false, defaultValue: "en", input: true },
    },
  },

  emailAndPassword: {
    enabled: true,
    // Families confirm their email before they can sign in (receipts and resets go there).
    requireEmailVerification: true,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    resetPasswordTokenExpiresIn: 60 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      if (!(await takeEmailQuota(user.email, "reset"))) return;
      await getEmailSender().send(templates.resetPassword(user.email, url));
    },
  },

  // Confirmation link sent at sign-up; signing in before confirming re-sends it.
  // Clicking the link confirms the address and signs the family in.
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: ONE_DAY,
    sendVerificationEmail: async ({ user, url }) => {
      if (!(await takeEmailQuota(user.email, "verify"))) return;
      await getEmailSender().send(templates.verifyEmail(user.email, url));
    },
  },

  session: {
    expiresIn: 7 * ONE_DAY,
    updateAge: ONE_DAY,
  },

  rateLimit: {
    enabled: env.NODE_ENV !== "test",
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 60, max: 3 },
      "/send-verification-email": { window: 60, max: 3 },
      "/two-factor/send-otp": { window: 60, max: 3 },
      "/two-factor/verify-otp": { window: 60, max: 5 },
      "/two-factor/verify-totp": { window: 60, max: 5 },
      "/two-factor/verify-backup-code": { window: 60, max: 5 },
      "/passkey/verify-authentication": { window: 60, max: 10 },
    },
  },

  advanced: {
    cookiePrefix: "nffl",
    useSecureCookies: env.NODE_ENV === "production",
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
  },

  plugins: [
    // Invisible "are you human" check on the endpoints that email whatever
    // address is typed in (see lib/turnstile.ts). Off without a secret key.
    // (Typed as an empty list so the other plugins' types, e.g. two-factor fields, still infer.)
    ...((env.TURNSTILE_SECRET_KEY
      ? [
          captcha({
            provider: "cloudflare-turnstile",
            secretKey: env.TURNSTILE_SECRET_KEY,
            endpoints: AUTH_CAPTCHA_ENDPOINTS,
            allowedHostnames: allowedHostnames(),
          }),
        ]
      : []) as []),
    // Optional passkeys (Face ID, fingerprint, Windows Hello, a phone or security key).
    // Tied to this site's domain (nfflag.com, staging.nfflag.com or localhost), so a
    // look-alike site can't use them. User verification (the face, fingerprint or device
    // PIN) is required when adding one and checked at every sign-in (hooks.before below), so a
    // passkey sign-in counts as two-step on its own and skips the code prompt; admins still
    // need an authenticator app set up on their account.
    passkey({
      rpID: new URL(env.APP_BASE_URL).hostname,
      rpName: "NFFL",
      origin: env.APP_BASE_URL.replace(/\/$/, ""),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    }),
    twoFactor({
      issuer: "NFFL",
      trustDeviceMaxAge: 30 * ONE_DAY,
      backupCodeOptions: { amount: 10, length: 10 },
      otpOptions: {
        period: 10, // minutes
        storeOTP: "hashed",
        allowedAttempts: 5,
        async sendOTP({ user, otp }) {
          // If one of the user's roles is set to require an authenticator app,
          // email codes are not accepted for that account.
          const access = await loadAccess(db, user.id);
          if (access.requiresTotp) {
            logger.warn({ userId: user.id }, "email code refused: role requires authenticator app");
            return;
          }
          if (!(await takeEmailQuota(user.email, "login_code"))) return;
          await getEmailSender().send(templates.loginCode(user.email, otp));
        },
      },
    }),
  ],

  hooks: {
    // Passkey sign-in counts as two-step, so the person must have proven it's them on the
    // device (face, fingerprint or device PIN). The "user verified" flag sits inside the
    // signed authenticator data, so it can't be switched on without breaking the signature
    // that the passkey plugin checks next.
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/passkey/verify-authentication") return;
      const data = (ctx.body as { response?: { response?: { authenticatorData?: string } } } | undefined)?.response?.response?.authenticatorData;
      if (!userVerified(data)) {
        throw new APIError("UNAUTHORIZED", { message: "Use your face, fingerprint or device PIN with your passkey, or sign in with your email and password." });
      }
    }),
  },

  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          await publish(db, {
            name: "user.registered",
            aggregateType: "user",
            aggregateId: user.id,
            dedupeKey: `user.registered:${user.id}`,
          });
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const [u] = await db
            .select({ status: schema.user.status })
            .from(schema.user)
            .where(eq(schema.user.id, session.userId))
            .limit(1);
          if (u?.status === "disabled") {
            throw new APIError("FORBIDDEN", { message: "This account is disabled. Contact the league office." });
          }
        },
      },
    },
  },
});

export type AuthSession = typeof auth.$Infer.Session;
