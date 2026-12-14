import { type AuthenticatedTeamContext, type AuthenticatedUserContext, requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { Server, type Context } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { getLastRuleDeliveries, listRules } from "../../data/rules/rules";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import { listRulesQuerySchema, ruleListItemResponseSchema, teamIdParamSchema } from "./shared";

const server = new Server();

const listRulesRouteDescription = describeRoute({
  operationId: "listRules",
  summary: "List Rules",
  description: "List automation rules for the current team, each with its most recent delivery.",
  tags: ["Rules"],
  responses: {
    ...describeSuccessResponse("Successfully retrieved rules", z.object({
      rules: z.array(ruleListItemResponseSchema).openapi({ description: "The team's automation rules." }),
    })),
    ...describeErrorResponse(500, "Failed to load rules"),
  },
});

type ListRulesContext = Context<
  AuthenticatedUserContext & AuthenticatedTeamContext,
  string,
  {
    in: {
      query: z.input<typeof listRulesQuerySchema>;
      param: z.input<typeof teamIdParamSchema>;
    };
    out: {
      query: z.infer<typeof listRulesQuerySchema>;
      param: z.infer<typeof teamIdParamSchema>;
    };
  }
>;

const _listRulesMinimal = server.get(
  "/rules",
  requireTeamAccess({ documentTeamHeader: true }),
  requirePermission("core.rules.read"),
  listRulesRouteDescription,
  zodValidator("query", listRulesQuerySchema),
  _listRulesImplementation
);

const _listRules = server.get(
  "/:teamId/rules",
  requireTeamAccess(),
  requirePermission("core.rules.read"),
  describeRoute({ hide: true }),
  zodValidator("param", teamIdParamSchema),
  zodValidator("query", listRulesQuerySchema),
  _listRulesImplementation
);

async function _listRulesImplementation(c: ListRulesContext) {
  try {
    const { actionType, enabled, eventType } = c.req.valid("query");
    const rules = await listRules(c.var.team.id, { actionType, enabled, eventType });
    const lastDeliveries = await getLastRuleDeliveries(
      c.var.team.id,
      rules.map((rule) => rule.id)
    );

    return c.json(
      actionSuccess({
        rules: rules.map((rule) => ({ ...rule, lastDelivery: lastDeliveries.get(rule.id) ?? null })),
      })
    );
  } catch (error) {
    console.error(error);
    return c.json(actionFailure("Could not load rules"), 500);
  }
}

export type ListRules = typeof _listRules | typeof _listRulesMinimal;

export default server;
