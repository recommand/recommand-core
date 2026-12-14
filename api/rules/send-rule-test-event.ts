import { requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { RuleTestError, sendRuleTestEvent } from "../../data/rules/test-events";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import {
  type RuleContext,
  ruleDeliveryAttemptResponseSchema,
  ruleDeliverySummaryResponseSchema,
  ruleIdParamSchema,
  ruleIdParamSchemaWithTeamId,
} from "./shared";

const server = new Server();

const testEventResponseSchema = z.object({
  event: z.object({
    id: z.string(),
    type: z.string(),
    aggregateType: z.string(),
    aggregateId: z.string(),
    payload: z.unknown(),
    test: z.literal(true),
  }).openapi({ description: "The sample event that was sent.", ref: "RuleTestEvent" }),
  deliveries: z.array(
    ruleDeliverySummaryResponseSchema.extend({
      attempt: ruleDeliveryAttemptResponseSchema.nullable().openapi({ description: "What the action's endpoint or mail service answered." }),
    })
  ).openapi({ description: "One delivery per action of the rule, in the rule's order." }),
});

const routeDescription = describeRoute({
  operationId: "sendRuleTestEvent",
  summary: "Send Rule Test Event",
  description:
    "Send a sample event of the rule's event type through each of its actions now, whatever its condition, and return the outcome of each. The webhook body has `\"test\": true` and the request an `X-Test-Event: true` header; an email says it is a test. Test deliveries are not retried and do not count toward webhook health.",
  tags: ["Rules"],
  responses: {
    ...describeSuccessResponse("Test event sent", testEventResponseSchema),
    ...describeErrorResponse(404, "Rule not found"),
    ...describeErrorResponse(422, "The rule's event type has no sample event"),
    ...describeErrorResponse(500, "Failed to send the test event"),
  },
});

const _sendRuleTestEventMinimal = server.post(
  "/rules/:id/test",
  requireTeamAccess({ documentTeamHeader: true }),
  requirePermission("core.rules.write"),
  routeDescription,
  zodValidator("param", ruleIdParamSchema),
  _implementation
);

const _sendRuleTestEvent = server.post(
  "/:teamId/rules/:id/test",
  requireTeamAccess(),
  requirePermission("core.rules.write"),
  describeRoute({ hide: true }),
  zodValidator("param", ruleIdParamSchemaWithTeamId),
  _implementation
);

async function _implementation(c: RuleContext) {
  try {
    const result = await sendRuleTestEvent(c.var.team.id, c.req.valid("param").id);
    if (!result) {
      return c.json(actionFailure("Rule not found"), 404);
    }
    return c.json(actionSuccess(result));
  } catch (error) {
    if (error instanceof RuleTestError) {
      return c.json(actionFailure(error.message), 422);
    }
    console.error(error);
    return c.json(actionFailure("Could not send the test event"), 500);
  }
}

export type SendRuleTestEvent = typeof _sendRuleTestEvent | typeof _sendRuleTestEventMinimal;

export default server;
