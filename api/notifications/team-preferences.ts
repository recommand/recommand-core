import {
  getTeamNotificationPreferences,
  listTeamsWithNotificationsOn,
  setTeamNotificationPreference,
} from "@core/data/notifications/preferences";
import { NotificationInputError } from "@core/data/notifications/shared";
import { isTeamMember } from "@core/data/team-members";
import { requireAuth, requireTeamAccess } from "@core/lib/auth-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse } from "../../lib/api-docs";
import {
  NOTIFICATIONS_TAG,
  notifiedTeamsResponse,
  preferenceBody,
  preferencesResponse,
  teamPreferenceParam,
  teamPreferencesParam,
} from "./schemas";

const server = new Server();

// A member's own choices in one team. An API key acts for the team rather than
// the person, so only a browser session reads or changes them. An admin can
// open every team, but only has choices in the teams they are a member of.

const _listNotifiedTeams = server.get(
  "/account/teams/notification-preferences",
  requireAuth({ browserSessionOnly: true }),
  withTranslation(),
  describeRoute({
    operationId: "listTeamsWithNotificationsOn",
    summary: "List the teams I get notifications from",
    description: "The teams where the signed-in user turned on at least one notification kind that is set per team.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The teams", notifiedTeamsResponse),
      ...describeErrorResponse(401, "Not signed in"),
      ...describeErrorResponse(403, "Not a browser session"),
      ...describeErrorResponse(500, "Failed to load the preferences"),
    },
  }),
  async (c) => {
    const t = c.get("t");
    try {
      return c.json(actionSuccess({ teamIds: await listTeamsWithNotificationsOn(c.var.user.id) }));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Could not load notification preferences`), 500);
    }
  }
);

const _getTeamPreferences = server.get(
  "/account/teams/:teamId/notification-preferences",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "getTeamNotificationPreferences",
    summary: "Get my notification preferences in a team",
    description:
      "Every notification kind that is set per team, grouped, with the channels the signed-in user gets it through in this team. Leaves out the kinds that need a permission the user does not have.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The preferences", preferencesResponse),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(500, "Failed to load the preferences"),
    },
  }),
  zodValidator("param", teamPreferencesParam),
  async (c) => {
    const t = c.get("t");
    try {
      const { teamId } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      return c.json(actionSuccess(await getTeamNotificationPreferences(c.var.user.id, teamId, t)));
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Could not load notification preferences`), 500);
    }
  }
);

const _setTeamPreference = server.put(
  "/account/teams/:teamId/notification-preferences/:kind",
  requireAuth({ browserSessionOnly: true }),
  requireTeamAccess(),
  withTranslation(),
  describeRoute({
    operationId: "setTeamNotificationPreference",
    summary: "Set my channels for a notification kind in a team",
    description:
      "Chooses the channels the signed-in user gets one kind through in this team. An empty list turns the kind off. Other teams keep their own choice.",
    tags: [NOTIFICATIONS_TAG],
    responses: {
      ...describeSuccessResponse("The preference was saved"),
      ...describeValidationErrorResponse("Unknown channel, or a kind the user cannot set in this team"),
      ...describeErrorResponse(401, "Not signed in, or no access to the team"),
      ...describeErrorResponse(403, "Not a browser session, or not a member of the team"),
      ...describeErrorResponse(500, "Failed to save the preference"),
    },
  }),
  zodValidator("param", teamPreferenceParam),
  zodValidator("json", preferenceBody),
  async (c) => {
    const t = c.get("t");
    try {
      const { teamId, kind } = c.req.valid("param");
      if (!(await isTeamMember(teamId, c.var.user.id))) {
        return c.json(actionFailure(t`You are not a member of this team`), 403);
      }
      await setTeamNotificationPreference(c.var.user.id, teamId, kind, c.req.valid("json").channels);
      return c.json(actionSuccess());
    } catch (error) {
      if (error instanceof NotificationInputError) {
        return c.json(actionFailure(t(error.message)), 400);
      }
      console.error(error);
      return c.json(actionFailure(t`Could not save the notification preference`), 500);
    }
  }
);

export type NotificationTeamPreferences =
  | typeof _listNotifiedTeams
  | typeof _getTeamPreferences
  | typeof _setTeamPreference;

export default server;
