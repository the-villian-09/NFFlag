/**
 * "Needs attention" counts for the admin portal home and the admin phone
 * alerts (modules/admin/alerts.ts): one place, so both always agree.
 */
import type { Permission } from "@nffl/shared";
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  gameOfficials,
  games,
  refereeApplications,
  refereePayouts,
  registrations,
  seasons,
  teamMessageReports,
  volunteerApplications,
  withdrawalRequests,
} from "../../db/schema/index.js";
import { checkoutConfig } from "../payments/gateway.js";
import { FLAG, isEnabled } from "../platform/flags.js";

export interface Attention {
  key: string;
  count: number;
  /** Shown as dollars instead of a count. */
  cents?: number;
  label: string;
  href: string;
  tone: "warn" | "bad";
}

async function currentSeasonId() {
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.isCurrent, "current")).limit(1);
  return s?.id ?? null;
}

const count = (rows: { n: number }[]) => rows[0]?.n ?? 0;
const n = sql<number>`count(*)::int`;

/** Everything needing an admin, limited to what `may` allows. Problems first. */
export async function attentionItems(may: (p: Permission) => boolean): Promise<Attention[]> {
  const seasonId = await currentSeasonId();
  const items: Attention[] = [];
  const add = (a: Attention) => {
    if (a.count > 0 || (a.cents ?? 0) > 0) items.push(a);
  };
  const plural = (k: number, one: string, many: string) => (k === 1 ? one : many);

  if (may("payments.read") && (await isEnabled("r1b.registration")) && !(await checkoutConfig())) {
    add({ key: "payments_down", count: 1, label: "Online payments are unavailable: check the payment provider", href: "/admin/payments", tone: "bad" });
  }
  if (seasonId && may("registrations.read")) {
    const k = count(
      await db
        .select({ n })
        .from(registrations)
        .where(and(eq(registrations.seasonId, seasonId), eq(registrations.status, "paid"))),
    );
    add({ key: "registrations", count: k, label: plural(k, "registration to review", "registrations to review"), href: "/admin/registrations", tone: "warn" });
  }
  if (may("registrations.read")) {
    const k = count(await db.select({ n }).from(withdrawalRequests).where(eq(withdrawalRequests.status, "open")));
    add({
      key: "withdrawals",
      count: k,
      label: plural(k, "withdrawal request", "withdrawal requests"),
      href: "/admin/registrations?show=withdrawal",
      tone: "warn",
    });
  }
  if (seasonId && may("staff.applications.review")) {
    const k = count(
      await db
        .select({ n })
        .from(volunteerApplications)
        .where(and(eq(volunteerApplications.seasonId, seasonId), eq(volunteerApplications.status, "submitted"))),
    );
    add({ key: "staff", count: k, label: plural(k, "coach application to review", "coach applications to review"), href: "/admin/staff", tone: "warn" });
  }
  if (seasonId && may("referees.manage")) {
    const k = count(
      await db
        .select({ n })
        .from(refereeApplications)
        .where(and(eq(refereeApplications.seasonId, seasonId), eq(refereeApplications.status, "submitted"))),
    );
    add({ key: "referees", count: k, label: plural(k, "referee sign-up to review", "referee sign-ups to review"), href: "/admin/referees", tone: "warn" });
    if (await isEnabled("r5.referees")) {
      const active = sql<number>`(select count(*)::int from ${gameOfficials} where ${gameOfficials.gameId} = ${games.id} and ${gameOfficials.status} <> 'removed')`;
      const g = count(
        await db
          .select({ n })
          .from(games)
          .where(
            and(
              eq(games.seasonId, seasonId),
              eq(games.status, "scheduled"),
              gt(games.startsAt, new Date()),
              lt(games.startsAt, new Date(Date.now() + 7 * 86400_000)),
              sql`${active} < ${games.refereeSlots}`,
            ),
          ),
      );
      add({
        key: "games_refs",
        count: g,
        label: plural(g, "game this week needs referees", "games this week need referees"),
        href: "/admin/referees/games",
        tone: "warn",
      });
    }
  }
  if (may("referees.pay")) {
    const [owed] = await db
      .select({ cents: sql<number>`coalesce(sum(${gameOfficials.rateCents}), 0)::int`, k: n })
      .from(gameOfficials)
      .innerJoin(games, eq(games.id, gameOfficials.gameId))
      .where(
        and(inArray(gameOfficials.status, ["assigned", "worked"]), isNull(gameOfficials.payoutId), eq(games.status, "final"), gt(gameOfficials.rateCents, 0)),
      );
    add({ key: "ref_pay", count: 0, cents: owed?.cents ?? 0, label: "referee pay owed for final games", href: "/admin/referees/pay", tone: "warn" });
    const failed = count(await db.select({ n }).from(refereePayouts).where(eq(refereePayouts.status, "failed")));
    add({
      key: "ref_pay_failed",
      count: failed,
      label: plural(failed, "referee payment not sent", "referee payments not sent"),
      href: "/admin/referees/pay",
      tone: "bad",
    });
  }
  if (may("teams.manage") && (await isEnabled(FLAG.teamChat))) {
    const k = count(await db.select({ n }).from(teamMessageReports).where(isNull(teamMessageReports.resolvedAt)));
    add({
      key: "chat_reports",
      count: k,
      label: plural(k, "reported team chat message", "reported team chat messages"),
      href: "/admin/team-chat",
      tone: "warn",
    });
  }
  items.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "bad" ? -1 : 1));
  return items;
}
