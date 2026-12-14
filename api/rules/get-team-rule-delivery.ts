import { type AuthenticatedTeamContext, type AuthenticatedUserContext, requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { Server, type Context } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { getTeamRuleDelivery } from "../../data/rules/team-deliveries";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import {
  ruleDeliveryAttemptResponseSchema,
  ruleDeliveryOutcomeSchema,
  ruleDeliveryResponseSchema,
  teamIdParamSchema,
} from "./shared";

const server = new Server();

const paramSchema = z.object({
  ruleActionDeliveryId: z.string().openapi({ description: "The rule action delivery ID." }),
});

const responseSchema = z.object({
  delivery: ruleDeliveryResponseSchema.extend({ ruleName: z.string(), outcome: ruleDeliveryOutcomeSchema }),
  webhookBody: z.unknown().openapi({
    description: "For a webhook, the JSON body it posts for this delivery; null for an email.",
  }),
  attempts: z.array(ruleDeliveryAttemptResponseSchema).openapi({ description: "Every attempt kept, first to last." }),
});

const routeDescription = describeRoute({
  operationId: "getTeamRuleDelivery",
  summary: "Get Rule Delivery",
  description:
    "Fetch one webhook or email delivery of the team: the event it carried, the body a webhook posts for it, and its attempts with their responses.",
  tags: ["Rules"],
  responses: {
    ...describeSuccessResponse("Successfully retrieved the delivery", responseSchema),
    ...describeErrorResponse(404, "Rule delivery not found"),
    ...describeErrorResponse(500, "Failed to load the delivery"),
  },
});

type GetTeamRuleDeliveryContext = Context<
  AuthenticatedUserContext & AuthenticatedTeamContext,
  string,
  {
    in: { param: z.input<typeof paramSchema> };
    out: { param: z.infer<typeof paramSchema> };
  }
>;

async function implementation(c: GetTeamRuleDeliveryContext) {
  try {
    const result = await getTeamRuleDelivery(c.var.team.id, c.req.valid("param").ruleActionDeliveryId);
    if (!result) {
      return c.json(actionFailure("Rule delivery not found"), 404);
    }
    return c.json(actionSuccess(result));
  } catch (error) {
    console.error(error);
    return c.json(actionFailure("Could not load the delivery"), 500);
  }
}

const _getTeamRuleDeliveryMinimal = server.get(
  "/rule-deliveries/:ruleActionDeliveryId",
  requireTeamAccess({ documentTeamHeader: true }),
  requirePermission("core.rules.read"),
  routeDescription,
  zodValidator("param", paramSchema),
  implementation
);

const _getTeamRuleDelivery = server.get(
  "/:teamId/rule-deliveries/:ruleActionDeliveryId",
  requireTeamAccess(),
  requirePermission("core.rules.read"),
  describeRoute({ hide: true }),
  zodValidator("param", paramSchema.merge(teamIdParamSchema)),
  implementation
);

export type GetTeamRuleDelivery = typeof _getTeamRuleDelivery | typeof _getTeamRuleDeliveryMinimal;

export default server;
