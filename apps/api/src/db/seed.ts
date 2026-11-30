/**
 * Idempotent seed: permission catalog, roles and default grants, feature flags.
 * `--sample` also adds a placeholder season + divisions for dev/staging only.
 *
 * Safe to re-run on every deploy: it inserts missing rows and never removes
 * grants an admin changed by hand.
 */
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLE_KEYS, type RoleKey } from "@nffl/shared";
import { inArray, sql } from "drizzle-orm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, pool, type DbOrTx } from "./client.js";
import { seedContent } from "../modules/content/routes.js";
import { seedCoachesHonor, seedLegacyForms } from "../modules/forms/service.js";
import { seedPaymentSettings } from "../modules/registration/settings.js";
import { divisions, featureFlags, permissions, rolePermissions, roles, seasons } from "./schema/index.js";

const ROLE_NAMES: Record<RoleKey, string> = {
  super_admin: "Super Admin",
  league_admin: "League Administrator",
  head_coach: "Head Coach",
  assistant_coach: "Assistant Coach",
  team_manager: "Team Mom / Manager",
  scorekeeper: "Scorekeeper",
  parent: "Parent / Guardian",
};

/** One flag per release capability; all off until that release is accepted. */
export const FEATURE_FLAGS: { key: string; description: string }[] = [
  { key: "r1b.registration", description: "Registration and Square checkout" },
  { key: "r2.waitlist_offers", description: "Waitlist: families join a full division and get timed offers" },
  { key: "r2.staff_applications", description: "Coach and team staff applications (Head Coach, Assistant Coach, Team Mom) and fees" },
  { key: "r3.teams_draft", description: "Teams and rosters for families and coaches: My team page, team and coach on registrations. Admins can set up teams and run the draft while it's off" },
  { key: "r3.practices", description: "Practices: coaches add practices; families see them. Admins can test while it's off" },
  { key: "r4.games", description: "Games: public schedule and standings, games on family and coach pages. Admins can enter games while it's off" },
  { key: "r4.announcements", description: "Announcements: coaches email their team. Admins can send while it's off" },
  { key: "r2.promo_codes", description: "Promo codes: families see 'Have a promo code?' at checkout. Admins can create codes while it's off" },
  { key: "r5.referees", description: "Referees: sign-up, game assignments and pay through Stripe. Admins can set up and test while it's off" },
  { key: "r6.documents", description: "Required uploads: each child's birth certificate, insurance card and headshot before paying; a headshot for coaches, team moms and referees. Needs the uploads bucket (infra/set-uploads.sh)" },
  { key: "r4.sms", description: "Text messages through Twilio: sending is built after carrier (A2P 10DLC) approval, so this has no effect yet. The Text alerts sign-up in My account already works and does not need this switch" },
  { key: "r6.team_chat", description: "Team spaces: each team's private feed, live chat, RSVPs and push alerts (My teams). Admins can use it while off" },
  { key: "r6.admin_alerts", description: "Admin phone alerts: notify admins when something needs them (registrations to review and more). Each admin picks types in the admin portal; registrations are on by default" },
  { key: "r5.playoffs", description: "Playoffs and brackets (not built yet; no effect)" },
  { key: "auth.google", description: "Sign in with Google (not built yet; no effect)" },
  { key: "auth.microsoft", description: "Sign in with Microsoft (not built yet; no effect)" },
];

/**
 * Retired switches, removed on the next deploy:
 * r2.refunds: always on (refunds ship with registration).
 * r4.tixflo_widget: dropped; tickets and season passes use TixFlo links (Nov 2).
 */
const RETIRED_FLAGS = ["r2.refunds", "r4.tixflo_widget"];

export async function seedPlatform(conn: DbOrTx = db) {
  await conn
    .insert(permissions)
    .values(PERMISSIONS.map((key) => ({ key })))
    .onConflictDoNothing();

  // Two-step sign-in is optional for every role by default (decision Oct 30).
  // An admin can later require an authenticator app for a role by setting
  // roles.requires_totp = true; re-seeding never overwrites that choice.
  await conn
    .insert(roles)
    .values(ROLE_KEYS.map((key) => ({ key, name: ROLE_NAMES[key], requiresTotp: false })))
    .onConflictDoUpdate({ target: roles.key, set: { name: sql`excluded.name` } });

  const grants = ROLE_KEYS.flatMap((roleKey) =>
    DEFAULT_ROLE_PERMISSIONS[roleKey].map((permissionKey) => ({ roleKey, permissionKey })),
  );
  if (grants.length) await conn.insert(rolePermissions).values(grants).onConflictDoNothing();

  // New switches start off; existing ones keep their on/off setting but get the current description.
  await conn
    .insert(featureFlags)
    .values(FEATURE_FLAGS)
    .onConflictDoUpdate({ target: featureFlags.key, set: { description: sql`excluded.description` } });
  await conn.delete(featureFlags).where(inArray(featureFlags.key, RETIRED_FLAGS));
  await seedContent(conn);
  // The original waivers become forms in the Waivers & forms library (first run only).
  await seedLegacyForms(conn);
  // The Coaches Honor sign-off for coaches & staff (first run only).
  await seedCoachesHonor(conn);
  await seedPaymentSettings(conn);
}

/** Placeholder data so dev/staging screens have something to show. Not for prod. */
export async function seedSample(conn: DbOrTx = db) {
  const existing = await conn.select({ id: seasons.id }).from(seasons).limit(1);
  if (existing.length) return;
  const [season] = await conn
    .insert(seasons)
    .values({
      name: "2027 Spring Season (sample)",
      year: 2027,
      status: "planning",
      isCurrent: "current",
      registrationOpensAt: new Date("2026-12-01T13:00:00Z"),
    })
    .returning();
  if (!season) throw new Error("season insert failed");
  await conn.insert(divisions).values([
    { seasonId: season.id, name: "Sample Division A", capacity: 60, priceCents: 10000, sortOrder: 1 },
    { seasonId: season.id, name: "Sample Division B", capacity: 60, priceCents: 10000, sortOrder: 2 },
  ]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const withSample = process.argv.includes("--sample");
  (async () => {
    await seedPlatform();
    if (withSample) await seedSample();
    console.log(`Seed complete${withSample ? " (with sample season)" : ""}`);
  })()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
