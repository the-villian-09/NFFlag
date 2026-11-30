/** Admin phone alerts: who gets what, only when something new arrives, and batching. */
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client.js";
import { adminAlertState, divisions, featureFlags, households, players, registrations, seasons, user, userRoleAssignments } from "../src/db/schema/index.js";
import { resetFlagCache } from "../src/modules/platform/flags.js";
import { agent, signUp, uniqueEmail, type Agent } from "./helpers.js";

const sent: { userIds: string[]; body: string; renotify?: boolean; urgent?: boolean }[] = [];
vi.mock("../src/modules/team-chat/push.js", async (orig) => ({
  ...(await orig<typeof import("../src/modules/team-chat/push.js")>()),
  pushReady: () => true,
  pushTo: async (userIds: string[], _team: string | null, msg: { body: string; renotify?: boolean }, opts: { urgent?: boolean } = {}) => {
    sent.push({ userIds, body: msg.body, renotify: msg.renotify, urgent: opts.urgent });
  },
}));
const { checkAdminAlerts, enabledTypes, QUIET_WINDOW_MS } = await import("../src/modules/admin/alerts.js");

let seasonId: string;
let divisionId: string;
let previousCurrent: string | null = null;
const people: Record<string, { a: Agent; id: string }> = {};

async function person(name: string, role?: "super_admin" | "league_admin" | "scorekeeper") {
  const a = agent();
  const email = uniqueEmail(name.toLowerCase());
  await signUp(a, email, `${name} Admin`);
  const [u] = await db.select().from(user).where(eq(user.email, email));
  if (role) await db.insert(userRoleAssignments).values({ userId: u!.id, roleKey: role });
  return { a, id: u!.id };
}

async function paidRegistration(n: number) {
  const [h] = await db.insert(households).values({ displayName: `Alert family ${n}` }).returning();
  const [p] = await db.insert(players).values({ householdId: h!.id, firstName: `Kid${n}`, lastName: "Alert", birthDate: "2017-01-01", gender: "boy" }).returning();
  await db.insert(registrations).values({ seasonId, divisionId, playerId: p!.id, householdId: h!.id, status: "paid", priceCents: 0, totalCents: 0, paidAt: new Date() });
}

const forUser = (id: string) => sent.filter((s) => s.userIds.includes(id));

beforeAll(async () => {
  const [cur] = await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.isCurrent, "current"));
  previousCurrent = cur?.id ?? null;
  await db.update(seasons).set({ isCurrent: null });
  const [s] = await db.insert(seasons).values({ name: "Alert Season", year: 2032, status: "registration_open", isCurrent: "current" }).returning();
  seasonId = s!.id;
  const [d] = await db.insert(divisions).values({ seasonId, name: "Alert 10U", genderPolicy: "coed", capacity: 50, priceCents: 0, status: "open" }).returning();
  divisionId = d!.id;
  people.boss = await person("Boss", "super_admin");
  people.league = await person("League", "league_admin");
  people.scorer = await person("Scorer", "scorekeeper");
  people.parent = await person("Parent");
  await db.insert(featureFlags).values({ key: "r6.admin_alerts", enabled: true }).onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
  resetFlagCache();
  // Start from a clean slate: whatever was pending before this test counts as already told.
  await checkAdminAlerts();
});

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  await db.update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, "r6.admin_alerts"));
  await db.update(seasons).set({ isCurrent: null });
  if (previousCurrent) await db.update(seasons).set({ isCurrent: "current" }).where(eq(seasons.id, previousCurrent));
  else await db.update(seasons).set({ isCurrent: "current" }).where(like(seasons.name, "%(sample)"));
  for (const p of Object.values(people)) await db.update(userRoleAssignments).set({ revokedAt: new Date() }).where(eq(userRoleAssignments.userId, p.id));
  resetFlagCache();
});

describe("admin alerts", () => {
  it("registrations are on for every admin by default; the rest are opt-in; non-admins get nothing", async () => {
    expect(await enabledTypes(people.boss!.id)).toEqual(["registrations"]);
    expect(await enabledTypes(people.league!.id)).toEqual(["registrations"]);
    expect(await enabledTypes(people.scorer!.id)).toEqual([]);
    expect(await enabledTypes(people.parent!.id)).toEqual([]);
  });

  it("a new paid registration notifies admins once; nothing new means nothing sent", async () => {
    await paidRegistration(1);
    await checkAdminAlerts();
    const boss = forUser(people.boss!.id);
    expect(boss).toHaveLength(1);
    expect(boss[0]).toMatchObject({ renotify: true, urgent: false });
    expect(boss[0]!.body).toMatch(/registrations? to review$/);
    expect(forUser(people.league!.id)).toHaveLength(1);
    expect(forUser(people.scorer!.id)).toHaveLength(0);
    sent.length = 0;
    await checkAdminAlerts();
    expect(sent).toHaveLength(0);
  });

  it("more within 10 minutes update the same notification quietly; after that the phone buzzes again", async () => {
    await paidRegistration(2);
    await paidRegistration(3);
    await checkAdminAlerts();
    expect(forUser(people.boss!.id)[0]).toMatchObject({ renotify: false });
    sent.length = 0;
    await paidRegistration(4);
    await checkAdminAlerts(new Date(Date.now() + QUIET_WINDOW_MS + 1000));
    expect(forUser(people.boss!.id)[0]).toMatchObject({ renotify: true });
  });

  it("an admin can turn a type off, and turning one on doesn't replay what's already waiting", async () => {
    const off = await people.league!.a.put("/api/v1/admin/alerts/registrations").send({ enabled: false });
    expect(off.status).toBe(200);
    await paidRegistration(5);
    await checkAdminAlerts();
    expect(forUser(people.league!.id)).toHaveLength(0);
    expect(forUser(people.boss!.id)).toHaveLength(1);
    sent.length = 0;
    await people.league!.a.put("/api/v1/admin/alerts/registrations").send({ enabled: true });
    await checkAdminAlerts();
    expect(forUser(people.league!.id)).toHaveLength(0);
  });

  it("the settings list only shows types the admin may act on; others can't change them", async () => {
    const r = await people.boss!.a.get("/api/v1/admin/alerts");
    expect(r.body.types.map((t: { key: string }) => t.key)).toContain("registrations");
    expect(r.body.types.find((t: { key: string }) => t.key === "registrations").enabled).toBe(true);
    expect((await people.parent!.a.get("/api/v1/admin/alerts")).status).toBe(403);
    expect((await people.scorer!.a.put("/api/v1/admin/alerts/registrations").send({ enabled: true })).status).toBe(404);
  });

  it("handled items lower the count quietly, and nothing goes out while the switch is off", async () => {
    await db.update(registrations).set({ status: "approved" }).where(eq(registrations.seasonId, seasonId));
    await checkAdminAlerts();
    expect(sent).toHaveLength(0);
    const [st] = await db.select().from(adminAlertState).where(eq(adminAlertState.userId, people.boss!.id));
    expect(st!.lastCount).toBe(0);
    await db.update(featureFlags).set({ enabled: false }).where(eq(featureFlags.key, "r6.admin_alerts"));
    resetFlagCache();
    await paidRegistration(6);
    expect(await checkAdminAlerts()).toBe(0);
    await db.update(featureFlags).set({ enabled: true }).where(eq(featureFlags.key, "r6.admin_alerts"));
    resetFlagCache();
  });
});
