/**
 * Express app. Modules mount their routers here; adding a release usually
 * means one new `app.use("/api/v1/...", router)` line.
 */
import { toNodeHandler } from "better-auth/node";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { errorHandler, HttpError } from "./http/errors.js";
import { loadSession, requestContext } from "./http/context.js";
import { logger } from "./lib/logger.js";
import { accountsRouter } from "./modules/accounts/routes.js";
import { adminRouter } from "./modules/admin/routes.js";
import { auth } from "./modules/auth/auth.js";
import { adminContentRouter, publicContentRouter } from "./modules/content/routes.js";
import { leagueRouter } from "./modules/league/routes.js";
import { platformRouter } from "./modules/platform/routes.js";
import { adminLeagueRouter } from "./modules/registration/admin-routes.js";
import { registrationRouter } from "./modules/registration/routes.js";
import { adminPaymentsRouter, squareCallbackRouter, squareWebhook } from "./modules/square/routes.js";
import { stripeWebhook } from "./modules/stripe/routes.js";
import { adminStaffRouter, staffRouter } from "./modules/staff/routes.js";
import { adminTeamsRouter, myTeamsRouter } from "./modules/teams/routes.js";
import { adminScheduleRouter, scheduleRouter } from "./modules/schedule/routes.js";
import { adminPromoRouter } from "./modules/promo/routes.js";
import { adminRefereeRouter, refereeRouter } from "./modules/referees/routes.js";
import { adminPortalRouter } from "./modules/admin/portal.js";
import { documentsRouter } from "./modules/documents/routes.js";
import { adminSiteRouter, publicSiteRouter } from "./modules/content/site.js";
import { smsRouter } from "./modules/sms/routes.js";
import { adminFormsRouter, myFormsRouter } from "./modules/forms/routes.js";
import { httpLogSerializers } from "./lib/http-log.js";
import { websiteOnly } from "./http/website-only.js";
import { tickRouter } from "./modules/platform/tick.js";
import { adminTeamChatRouter, teamChatRouter } from "./modules/team-chat/routes.js";
import { adminAlertsRouter } from "./modules/admin/alerts.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // Cloud Run sits behind Google's front end, and Vercel proxies in front of that.
  // websiteOnly (below) rewrites X-Forwarded-For to the single visitor IP the
  // website vouches for, so req.ip is that address and can't be supplied by a caller.
  app.set("trust proxy", true);

  app.use(websiteOnly);
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).ctx?.requestId ?? "",
      // Method, path and status only: never cookies, Set-Cookie, query strings or tokens.
      serializers: httpLogSerializers,
      autoLogging: { ignore: (req) => req.url === "/api/v1/health" },
    }),
  );
  app.use(helmet());

  // Cloud Scheduler's once-a-minute worker run (Google-signed token; not under /api).
  app.use(tickRouter);

  // Better Auth reads the raw body itself, so it mounts before express.json().
  app.all("/api/auth/{*splat}", toNodeHandler(auth));

  // Webhooks that need the raw body mount here, before express.json().
  app.post("/api/v1/webhooks/square", ...squareWebhook);
  app.post("/api/v1/webhooks/stripe", ...stripeWebhook);

  app.use(express.json({ limit: "100kb" }));
  app.use(loadSession);

  app.use("/api/v1", platformRouter);
  app.use("/api/v1", leagueRouter);
  app.use("/api/v1", accountsRouter);
  app.use("/api/v1", smsRouter);
  app.use("/api/v1", myFormsRouter);
  app.use("/api/v1", publicContentRouter);
  app.use("/api/v1", publicSiteRouter);
  app.use("/api/v1", registrationRouter);
  app.use("/api/v1", squareCallbackRouter);
  app.use("/api/v1", staffRouter);
  app.use("/api/v1/admin/staff", adminStaffRouter);
  app.use("/api/v1", myTeamsRouter);
  app.use("/api/v1/admin/teams", adminTeamsRouter);
  app.use("/api/v1", scheduleRouter);
  app.use("/api/v1", refereeRouter);
  app.use("/api/v1", documentsRouter);
  app.use("/api/v1", teamChatRouter);
  app.use("/api/v1/admin/referees", adminRefereeRouter);
  app.use("/api/v1/admin/schedule", adminScheduleRouter);
  app.use("/api/v1/admin/promo-codes", adminPromoRouter);
  app.use("/api/v1/admin/content", adminSiteRouter);
  app.use("/api/v1/admin/content", adminContentRouter);
  app.use("/api/v1/admin/forms", adminFormsRouter);
  app.use("/api/v1/admin/team-chat", adminTeamChatRouter);
  app.use("/api/v1/admin/alerts", adminAlertsRouter);
  app.use("/api/v1/admin/league", adminLeagueRouter);
  app.use("/api/v1/admin/payments", adminPaymentsRouter);
  app.use("/api/v1/admin", adminRouter);
  app.use("/api/v1/admin", adminPortalRouter);

  app.use((_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "Not found.")));
  app.use(errorHandler);
  return app;
}
