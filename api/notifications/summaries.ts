import { NotificationInputError } from "@core/data/notifications/shared";
import { addSummary, changeSummary, listSummaries, removeSummary } from "@core/data/notifications/summaries";
import { sendTestSummary } from "@core/data/notifications/summary-deliveries";
import { isTeamMember } from "@core/data/team-members";
import { requireAuth, requireTeamAccess } from "@core/lib/auth-middleware";
import { rateLimit, withRateLimitHeaders, type RateLimit } from "@core/lib/rate-limit";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse } from "../../lib/api-docs";
import {
  NOTIFICATIONS_TAG,
  summariesParam,
  summariesResponse,
  summaryBody,
  summaryParam,
  summaryResponse,
} from "./schemas";

const server = new Server();

// A member's own summaries in one team. As with their other choices there, only
// a browser session reads or changes them, and an admin has them only in the
// teams they are a member of.

const testLimits: RateLimit[] = [
  { key: (c) => c.get("user").id, limit: 5, name: "notification-summary-test", windowMs: 10 * 60 * 1_000 },
];

const toResponse = ({ nextAt, ...summary }: Awaited<ReturnType<typeof listSummaries>>[number]) => ({
  ...summary,
  nextAt: nextAt.toISOString(),
});

const _listSummaries = server.get(
  "/account/teams/:teamId/notification-summaries",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "listNotificationSummaries",
    summary: "List my summaries in a team",
    description:
      "The summaries of their notifications in this team that the signed-in user set up. Each has its own schedule.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The summaries", summariesResponse),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(500, "Failed to load the summaries"),
    },
  }),
  zodValidator("param", summariesParam),
  async (c) => {
    const t = c.get("t");
    try {
      const { teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      return c.json(actionSuccess({ summaries: (await listSummaries(c.var.user.id, teamId)).map(toResponse) }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Could not load your summaries`), 500);
    }
  }
);

const _addSummary = server.post(
  "/account/teams/:teamId/notification-summaries",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "addNotificationSummary",
    summary: "Add a summary in a team",
    description: "Adds a summary of the signed-in user's notifications in this team. It has no notification kinds in it yet: those are chosen with the notification preferences.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The summary was added", summaryResponse),
      ...describeValidationErrorResponse("Not a valid name or schedule, or the user has the maximum number of summaries in this team"),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(500, "Failed to add the summary"),
    },
  }),
  zodValidator("param", summariesParam),
  zodValidator("json", summaryBody),
  async (c) => {
    const t = c.get("t");
    try {
      const { teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      const summary = await addSummary(c.var.user.id, teamId, c.req.valid("json"));
      return c.json(actionSuccess({ summary: toResponse(summary) }));
    } catch (error) {
      if (error instanceof NotificationInputError) {
        return c.json(actionFailure(t(error.message)), 400);
      }
      console.error(error);
      return c.json(actionFailure(t`Could not add the summary`), 500);
    }
  }
);

const _changeSummary = server.put(
  "/account/teams/:teamId/notification-summaries/:summaryId",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "changeNotificationSummary",
    summary: "Change a summary",
    description:
      "Sets the name and schedule of one of the signed-in user's summaries. At another time it still covers everything since the previous one.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The summary was saved", summaryResponse),
      ...describeValidationErrorResponse("Not a valid name or schedule"),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(404, "The user has no such summary in this team"),
      ...describeErrorResponse(500, "Failed to save the summary"),
    },
  }),
  zodValidator("param", summaryParam),
  zodValidator("json", summaryBody),
  async (c) => {
    const t = c.get("t");
    try {
      const { summaryId, teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      const summary = await changeSummary(c.var.user.id, teamId, summaryId, c.req.valid("json"));
      if (!summary) {
        return c.json(actionFailure(t`This summary no longer exists`), 404);
      }
      return c.json(actionSuccess({ summary: toResponse(summary) }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Could not save the summary`), 500);
    }
  }
);

const _removeSummary = server.delete(
  "/account/teams/:teamId/notification-summaries/:summaryId",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "removeNotificationSummary",
    summary: "Remove a summary",
    description:
      "Removes one of the signed-in user's summaries, with the choice of kinds in it and what was waiting for it. Notifications that come right away stay as they are.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The summary was removed"),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(404, "The user has no such summary in this team"),
      ...describeErrorResponse(500, "Failed to remove the summary"),
    },
  }),
  zodValidator("param", summaryParam),
  async (c) => {
    const t = c.get("t");
    try {
      const { summaryId, teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      if (!(await removeSummary(c.var.user.id, teamId, summaryId))) {
        return c.json(actionFailure(t`This summary no longer exists`), 404);
      }
      return c.json(actionSuccess());
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Could not remove the summary`), 500);
    }
  }
);

const _sendTest = server.post(
  "/account/teams/:teamId/notification-summaries/:summaryId/test",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  rateLimit(testLimits, (c) => actionFailure(c.get("t")`You sent several tests already. Try again in a few minutes.`)),
  describeRoute({
    operationId: "sendTestNotificationSummary",
    summary: "Send me a test of a summary",
    description:
      "Emails the signed-in user what waits for one of their summaries, or that nothing does. The next one still has all of it.",
    tags: [NOTIFICATIONS_TAG],
    responses: withRateLimitHeaders(testLimits, {
      ...describeSuccessResponse("The test was sent"),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(404, "The user has no such summary in this team"),
      ...describeErrorResponse(429, "Too many tests"),
      ...describeErrorResponse(500, "Failed to send the test"),
    }),
  }),
  zodValidator("param", summaryParam),
  async (c) => {
    const t = c.get("t");
    try {
      const { summaryId, teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      if (!(await sendTestSummary(c.var.user.id, teamId, summaryId))) {
        return c.json(actionFailure(t`This summary no longer exists`), 404);
      }
      return c.json(actionSuccess());
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`The test could not be sent. Try again.`), 500);
    }
  }
);

export type NotificationSummaries =
  | typeof _listSummaries
  | typeof _addSummary
  | typeof _changeSummary
  | typeof _removeSummary
  | typeof _sendTest;

export default server;
