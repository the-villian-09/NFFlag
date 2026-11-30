/**
 * Admin portal helpers:
 *   GET /api/v1/admin/summary   → "Needs attention" counts, only for what the admin may see
 *   GET /api/v1/admin/search?q= → people (players, families, coaches, referees) by name or email
 */
import type { Permission } from "@nffl/shared";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { Router, type Request } from "express";
import { z } from "zod";
import { db } from "../../db/client.js";
import {
  divisions,
  gameOfficials,
  games,
  householdMembers,
  households,
  players,
  refereeApplications,
  refereePayouts,
  registrations,
  seasons,
  user,
  volunteerApplications,
  withdrawalRequests,
} from "../../db/schema/index.js";
import { adminIdleTimeout, handler, requireAuth, requireMfa } from "../../http/context.js";
import { HttpError } from "../../http/errors.js";
import { attentionItems } from "./attention.js";
import { isEnabled } from "../platform/flags.js";
import { ROLE_LABELS, type VolunteerRole } from "../staff/service.js";

export const adminPortalRouter = Router();
adminPortalRouter.use(requireAuth, requireMfa, adminIdleTimeout);

const may = (req: Request, p: Permission) => !!req.ctx.access?.leagueWide.has(p);
const isPortalUser = (req: Request) => !!req.ctx.access && req.ctx.access.leagueWide.size > 0;

async function currentSeasonId() {
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.isCurrent, "current")).limit(1);
  return s?.id ?? null;
}

const count = (rows: { n: number }[]) => rows[0]?.n ?? 0;
const n = sql<number>`count(*)::int`;

export type { Attention } from "./attention.js";

adminPortalRouter.get(
  "/summary",
  handler(async (req, res) => {
    if (!isPortalUser(req)) throw new HttpError(403, "FORBIDDEN", "Admins only.");
    res.json({ items: await attentionItems((p) => may(req, p)) });
  }),
);

export interface SearchResult {
  type: "player" | "family" | "coach" | "referee";
  id: string;
  label: string;
  detail: string;
  href: string;
}

const REG_LABEL: Record<string, string> = {
  pending_payment: "Awaiting payment",
  processing: "Confirming payment",
  paid: "Needs review",
  approved: "Approved",
  rejected: "Not accepted",
  expired: "Expired",
  cancelled: "Cancelled",
};
const APP_LABEL: Record<string, string> = {
  pending_payment: "Awaiting fee",
  processing: "Confirming payment",
  submitted: "Needs review",
  approved: "Approved",
  rejected: "Not approved",
  withdrawn: "Withdrawn",
  revoked: "Approval removed",
};

adminPortalRouter.get(
  "/search",
  handler(async (req, res) => {
    if (!isPortalUser(req)) throw new HttpError(403, "FORBIDDEN", "Admins only.");
    const { q } = z.object({ q: z.string().trim().min(2).max(80) }).parse(req.query);
    // Wildcards typed by the admin are matched literally.
    const esc = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
    const like = `%${esc(q)}%`;
    const words = q.split(/\s+/).filter(Boolean).slice(0, 3);
    const seasonId = await currentSeasonId();
    const out: SearchResult[] = [];

    if (may(req, "registrations.read")) {
      // Players: "first last" in either order, each word matching first or last name.
      const nameMatch = and(...words.map((w) => or(ilike(players.firstName, `%${esc(w)}%`), ilike(players.lastName, `%${esc(w)}%`))));
      const regs = await db
        .select({
          id: registrations.id,
          status: registrations.status,
          first: players.firstName,
          last: players.lastName,
          division: divisions.name,
          season: seasons.name,
          isCurrent: seasons.isCurrent,
        })
        .from(registrations)
        .innerJoin(players, eq(players.id, registrations.playerId))
        .innerJoin(divisions, eq(divisions.id, registrations.divisionId))
        .innerJoin(seasons, eq(seasons.id, registrations.seasonId))
        .where(nameMatch)
        .orderBy(desc(seasons.isCurrent), desc(registrations.createdAt))
        .limit(8);
      for (const r of regs) {
        out.push({
          type: "player",
          id: r.id,
          label: `${r.first} ${r.last}`,
          detail: `${r.division} · ${REG_LABEL[r.status] ?? r.status}${r.isCurrent ? "" : ` · ${r.season}`}`,
          href: `/admin/registrations/${r.id}`,
        });
      }
      // Families: family name, or a parent's name or email.
      const fams = await db
        .selectDistinct({ id: households.id, name: households.displayName, phone: households.phone })
        .from(households)
        .leftJoin(householdMembers, eq(householdMembers.householdId, households.id))
        .leftJoin(user, eq(user.id, householdMembers.userId))
        .where(or(ilike(households.displayName, like), ilike(user.name, like), ilike(user.email, like)))
        .orderBy(asc(households.displayName))
        .limit(6);
      for (const f of fams) {
        out.push({ type: "family", id: f.id, label: f.name, detail: "Family · their registrations", href: `/admin/registrations?q=${encodeURIComponent(f.name)}` });
      }
    }
    if (may(req, "staff.applications.review")) {
      const apps = await db
        .select({ id: volunteerApplications.id, roleKey: volunteerApplications.roleKey, status: volunteerApplications.status, name: user.name, email: user.email })
        .from(volunteerApplications)
        .innerJoin(user, eq(user.id, volunteerApplications.userId))
        .where(and(or(ilike(user.name, like), ilike(user.email, like)), seasonId ? eq(volunteerApplications.seasonId, seasonId) : undefined, ne(volunteerApplications.status, "withdrawn")))
        .orderBy(asc(user.name))
        .limit(6);
      for (const a of apps) {
        out.push({ type: "coach", id: a.id, label: a.name, detail: `${ROLE_LABELS[a.roleKey as VolunteerRole] ?? a.roleKey} · ${APP_LABEL[a.status] ?? a.status}`, href: `/admin/staff/${a.id}` });
      }
    }
    if (may(req, "referees.manage")) {
      const refs = await db
        .select({ id: refereeApplications.id, status: refereeApplications.status, name: user.name })
        .from(refereeApplications)
        .innerJoin(user, eq(user.id, refereeApplications.userId))
        .where(and(or(ilike(user.name, like), ilike(user.email, like)), seasonId ? eq(refereeApplications.seasonId, seasonId) : undefined, ne(refereeApplications.status, "withdrawn")))
        .orderBy(asc(user.name))
        .limit(6);
      for (const r of refs) {
        out.push({ type: "referee", id: r.id, label: r.name, detail: `Referee · ${APP_LABEL[r.status] ?? r.status}`, href: `/admin/referees/${r.id}` });
      }
    }
    res.json({ items: out });
  }),
);
