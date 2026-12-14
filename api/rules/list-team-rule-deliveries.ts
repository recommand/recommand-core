import { type AuthenticatedTeamContext, type AuthenticatedUserContext, requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { Server, type Context } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import {
  decodeDeliveryCursor,
  encodeDeliveryCursor,
  listTeamRuleDeliveries,
} from "../../data/rules/team-deliveries";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import {
  listTeamRuleDeliveriesQuerySchema,
  teamIdParamSchema,
  teamRuleDeliveriesListResponseSchema,
} from "./shared";

const server = new Server();

const routeDescription = describeRoute({
  operationId: "listTeamRuleDeliveries",
  summary: "List Team Rule Deliveries",
  description:
    "List the webhook and email deliveries of all the team's rules, newest first, with filters on action type, rule, what the event was about and outcome. Pages follow each other by cursor.",
  tags: ["Rules"],
  responses: {
    ...describeSuccessResponse("Successfully retrieved deliveries", teamRuleDeliveriesListResponseSchema),
    ...describeErrorResponse(400, "Invalid cursor"),
    ...describeErrorResponse(500, "Failed to load deliveries"),
  },
});

type ListTeamRuleDeliveriesContext = Context<
  AuthenticatedUserContext & AuthenticatedTeamContext,
  string,
  {
    in: { query: z.input<typeof listTeamRuleDeliveriesQuerySchema> };
    out: { query: z.infer<typeof listTeamRuleDeliveriesQuerySchema> };
  }
>;

const _listTeamRuleDeliveriesMinimal = server.get(
  "/rule-deliveries",
  requireTeamAccess({ documentTeamHeader: true }),
  requirePermission("core.rules.read"),
  routeDescription,
  zodValidator("query", listTeamRuleDeliveriesQuerySchema),
  _implementation
);

const _listTeamRuleDeliveries = server.get(
  "/:teamId/rule-deliveries",
  requireTeamAccess(),
  requirePermission("core.rules.read"),
  describeRoute({ hide: true }),
  zodValidator("param", teamIdParamSchema),
  zodValidator("query", listTeamRuleDeliveriesQuerySchema),
  _implementation
);

async function _implementation(c: ListTeamRuleDeliveriesContext) {
  const query = c.req.valid("query");
  const before = query.cursor ? decodeDeliveryCursor(query.cursor) : null;
  if (query.cursor && !before) {
    return c.json(actionFailure("Invalid cursor"), 400);
  }

  try {
    const { deliveries, nextCursor } = await listTeamRuleDeliveries(
      c.var.team.id,
      {
        actionType: query.actionType,
        ruleId: query.ruleId,
        aggregate:
          query.aggregateType && query.aggregateId
            ? { type: query.aggregateType, id: query.aggregateId }
            : undefined,
        outcome: query.outcome,
        test: query.test,
      },
      { before, limit: query.limit }
    );
    return c.json(
      actionSuccess({
        deliveries: deliveries.map(({ cursor: _cursor, ...delivery }) => delivery),
        nextCursor: nextCursor ? encodeDeliveryCursor(nextCursor) : null,
      })
    );
  } catch (error) {
    console.error(error);
    return c.json(actionFailure("Could not load deliveries"), 500);
  }
}

export type ListTeamRuleDeliveries =
  | typeof _listTeamRuleDeliveries
  | typeof _listTeamRuleDeliveriesMinimal;

export default server;
