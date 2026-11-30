/**
 * Admin phone alerts: the "Needs attention" items from the admin portal, sent
 * to admins' phones and computers (Web Push, same as team chat).
 *
 *   - Each pass of the worker (once a minute) works out the counts once, then
 *     tells each admin about types they may act on and have turned on.
 *   - Only when something NEW arrived (the count went up since we last told
 *     them). Several in a short time become one notification that updates in
 *     place: "5 registrations to review" without buzzing five times.
 *   - Registrations are on for every admin by default; the rest are opt-in.
 *   - Problems (payments down, a referee payment that failed) are urgent and
 *     come through Quiet overnight; the rest follow each admin's settings.
 */
import type { Permission } from "@nffl/shared";
import { eq, isNull } from "drizzle-orm";
import { Router, type Request } from "express";
import { z } from "zod";
import { db } from "../../db/client.js";
import { adminAlertPrefs, adminAlertState, userRoleAssignments } from "../../db/schema/index.js";
import { adminIdleTimeout, handler, requireAuth, requireMfa } from "../../http/context.js";
import { HttpError } from "../../http/errors.js";
import { logger } from "../../lib/logger.js";
import { loadAccess } from "../platform/access.js";
import { FLAG, isEnabled } from "../platform/flags.js";
import { pushReady, pushTo } from "../team-chat/push.js";
import { attentionItems, type Attention } from "./attention.js";

export interface AlertType {
  key: string;
  title: string;
  hint: string;
  permission: Permission;
  defaultOn: boolean;
  urgent: boolean;
}

export const ALERT_TYPES: AlertType[] = [
  { key: "registrations", title: "Registrations to review", hint: "A family paid and their registration is waiting for approval", permission: "registrations.read", defaultOn: true, urgent: false },
  { key: "withdrawals", title: "Withdrawal requests", hint: "A family asked to withdraw a player", permission: "registrations.read", defaultOn: false, urgent: false },
  { key: "staff", title: "Coach & team mom applications", hint: "A new application is waiting for review", permission: "staff.applications.review", defaultOn: false, urgent: false },
  { key: "referees", title: "Referee sign-ups", hint: "A new referee is waiting for approval", permission: "referees.manage", defaultOn: false, urgent: false },
  { key: "games_refs", title: "Games needing referees", hint: "A game this week doesn't have enough referees", permission: "referees.manage", defaultOn: false, urgent: false },
  { key: "ref_pay", title: "Referee pay to approve", hint: "Referees are owed for final games", permission: "referees.pay", defaultOn: false, urgent: false },
  { key: "ref_pay_failed", title: "Referee payment failed", hint: "A payment to a referee didn't go through (comes through Quiet overnight)", permission: "referees.pay", defaultOn: false, urgent: true },
  { key: "payments_down", title: "Online payments down", hint: "Families can't pay at checkout (comes through Quiet overnight)", permission: "payments.read", defaultOn: false, urgent: true },
  { key: "chat_reports", title: "Reported team chat messages", hint: "Someone reported a message on a team page", permission: "teams.manage", defaultOn: false, urgent: false },
];

/** A second notification within this long updates the first one quietly instead of buzzing again. */
export const QUIET_WINDOW_MS = 10 * 60_000;

const measure = (a: Attention) => (a.cents !== undefined ? a.cents : a.count);
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
/** "3 registrations to review", "$120 referee pay owed for final games", "Online payments are unavailable…" */
export const alertText = (a: Attention) => (a.key === "payments_down" ? a.label : a.cents !== undefined ? `${money(a.cents)} ${a.label}` : `${a.count} ${a.label}`);

/** People holding any league-wide admin permission (the admin portal's users). */
async function admins(): Promise<{ userId: string; may: Set<Permission> }[]> {
  const rows = await db.selectDistinct({ userId: userRoleAssignments.userId }).from(userRoleAssignments).where(isNull(userRoleAssignments.revokedAt));
  const out = [];
  for (const r of rows) {
    const access = await loadAccess(db, r.userId);
    if (access.leagueWide.size > 0) out.push({ userId: r.userId, may: access.leagueWide });
  }
  return out;
}

async function prefsFor(userId: string) {
  const rows = await db.select().from(adminAlertPrefs).where(eq(adminAlertPrefs.userId, userId));
  return new Map(rows.map((r) => [r.key, r.enabled]));
}

/** One worker pass: notify admins about anything new. Returns how many notifications went out. */
export async function checkAdminAlerts(now = new Date()): Promise<number> {
  if (!(await isEnabled(FLAG.adminAlerts))) return 0;
  const people = await admins();
  if (!people.length) return 0;
  // The counts don't depend on who's asking; each admin is then limited to their own permissions.
  const items = new Map((await attentionItems(() => true)).map((a) => [a.key, a]));
  const states = await db.select().from(adminAlertState);
  const stateOf = new Map(states.map((s) => [`${s.userId}:${s.key}`, s]));

  // Per type: who to buzz, who to update quietly.
  const sends = new Map<string, { buzz: string[]; quiet: string[] }>();
  for (const p of people) {
    const prefs = await prefsFor(p.userId);
    for (const t of ALERT_TYPES) {
      if (!p.may.has(t.permission) || !(prefs.get(t.key) ?? t.defaultOn)) continue;
      const item = items.get(t.key);
      const value = item ? measure(item) : 0;
      const st = stateOf.get(`${p.userId}:${t.key}`);
      const last = st?.lastCount ?? 0;
      if (value === last) continue;
      if (value < last) {
        // Things were handled: remember the lower number, say nothing.
        await saveState(p.userId, t.key, value, st?.lastBuzzAt ?? null);
        continue;
      }
      const buzz = !st?.lastBuzzAt || now.getTime() - st.lastBuzzAt.getTime() >= QUIET_WINDOW_MS;
      const s = sends.get(t.key) ?? { buzz: [], quiet: [] };
      (buzz ? s.buzz : s.quiet).push(p.userId);
      sends.set(t.key, s);
      await saveState(p.userId, t.key, value, buzz ? now : (st?.lastBuzzAt ?? null));
    }
  }

  let sent = 0;
  for (const [key, who] of sends) {
    const t = ALERT_TYPES.find((x) => x.key === key)!;
    const item = items.get(key)!;
    const msg = { title: t.urgent ? "NFFL admin: action needed" : "NFFL admin", body: alertText(item), url: item.href, tag: `admin-${key}` };
    if (who.buzz.length) await pushTo(who.buzz, null, { ...msg, renotify: true }, { urgent: t.urgent });
    if (who.quiet.length) await pushTo(who.quiet, null, { ...msg, renotify: false }, { urgent: t.urgent });
    sent += who.buzz.length + who.quiet.length;
  }
  if (sent) logger.info({ sent, types: [...sends.keys()] }, "admin alerts sent");
  return sent;
}

async function saveState(userId: string, key: string, lastCount: number, lastBuzzAt: Date | null) {
  await db
    .insert(adminAlertState)
    .values({ userId, key, lastCount, lastBuzzAt })
    .onConflictDoUpdate({ target: [adminAlertState.userId, adminAlertState.key], set: { lastCount, lastBuzzAt, updatedAt: new Date() } });
}

/* ---------------- settings (admin portal) ---------------- */

export const adminAlertsRouter = Router();
adminAlertsRouter.use(requireAuth, requireMfa, adminIdleTimeout);

const leagueWide = (req: Request) => req.ctx.access?.leagueWide ?? new Set<Permission>();

adminAlertsRouter.get(
  "/",
  handler(async (req, res) => {
    const may = leagueWide(req);
    if (!may.size) throw new HttpError(403, "FORBIDDEN", "Admins only.");
    const prefs = await prefsFor(req.ctx.auth!.user.id);
    res.set("cache-control", "no-store");
    res.json({
      on: await isEnabled(FLAG.adminAlerts),
      pushAvailable: pushReady(),
      types: ALERT_TYPES.filter((t) => may.has(t.permission)).map((t) => ({ key: t.key, title: t.title, hint: t.hint, urgent: t.urgent, enabled: prefs.get(t.key) ?? t.defaultOn })),
    });
  }),
);

adminAlertsRouter.put(
  "/:key",
  handler(async (req, res) => {
    const t = ALERT_TYPES.find((x) => x.key === req.params.key);
    if (!t || !leagueWide(req).has(t.permission)) throw new HttpError(404, "NOT_FOUND", "Not found.");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const userId = req.ctx.auth!.user.id;
    await db
      .insert(adminAlertPrefs)
      .values({ userId, key: t.key, enabled })
      .onConflictDoUpdate({ target: [adminAlertPrefs.userId, adminAlertPrefs.key], set: { enabled, updatedAt: new Date() } });
    // Turning a type on doesn't replay the backlog; only new items from here on.
    if (enabled) {
      const item = (await attentionItems((p) => p === t.permission)).find((a) => a.key === t.key);
      await saveState(userId, t.key, item ? measure(item) : 0, null);
    }
    res.json({ key: t.key, enabled });
  }),
);

/** For tests: which types an admin would get. */
export async function enabledTypes(userId: string) {
  const prefs = await prefsFor(userId);
  const access = await loadAccess(db, userId);
  return ALERT_TYPES.filter((t) => access.leagueWide.has(t.permission) && (prefs.get(t.key) ?? t.defaultOn)).map((t) => t.key);
}

