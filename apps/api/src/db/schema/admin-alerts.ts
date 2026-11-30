/**
 * Admin phone alerts (Nov 29): each admin's choice per type, and what they were
 * last told, so a pass only notifies when something new arrived.
 */
import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth.js";

/** An admin's own choice for one alert type (no row = the type's default). */
export const adminAlertPrefs = pgTable(
  "admin_alert_prefs",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** The count (or cents) an admin was last told about, and when their phone last buzzed for it. */
export const adminAlertState = pgTable(
  "admin_alert_state",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    lastCount: integer("last_count").notNull().default(0),
    lastBuzzAt: timestamp("last_buzz_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);
