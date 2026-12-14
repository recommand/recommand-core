import { requireTeamAccess } from "@core/lib/auth-middleware";
import { requirePermission } from "@core/lib/permissions/permission-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { listRuleDeliveryAttempts } from "../../data/rules/rules";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import {
  type DeliveryContext,
  deliveryParamSchema,
  deliveryParamSchemaWithTeamId,
  ruleDeliveryAttemptResponseSchema,
} from "./shared";

const server = new Server();

const listRuleDeliveryAttemptsRouteDescription = describeRoute({
  operationId: "listRuleDeliveryAttempts",
  summary: "List Rule Delivery Attempts",
  description:
    "List every attempt at a delivery, first to last, with the endpoint's HTTP status, the start of its response body and how long it took to answer.",
  tags: ["Rules"],
  responses: {
    ...describeSuccessResponse("Successfully retrieved delivery attempts", z.object({
      attempts: z.array(ruleDeliveryAttemptResponseSchema).openapi({ description: "The delivery's attempts, first to last." }),
    })),
    ...describeErrorResponse(404, "Rule delivery not found"),
    ...describeErrorResponse(500, "Failed to load delivery attempts"),
  },
});

const _listRuleDeliveryAttemptsMinimal = server.get(
  "/rules/:id/deliveries/:ruleActionDeliveryId/attempts",
  requireTeamAccess({ documentTeamHeader: true }),
  requirePermission("core.rules.read"),
  listRuleDeliveryAttemptsRouteDescription,
  zodValidator("param", deliveryParamSchema),
  _listRuleDeliveryAttemptsImplementation
);

const _listRuleDeliveryAttempts = server.get(
  "/:teamId/rules/:id/deliveries/:ruleActionDeliveryId/attempts",
  requireTeamAccess(),
  requirePermission("core.rules.read"),
  describeRoute({ hide: true }),
  zodValidator("param", deliveryParamSchemaWithTeamId),
  _listRuleDeliveryAttemptsImplementation
);

async function _listRuleDeliveryAttemptsImplementation(c: DeliveryContext) {
  try {
    const { id, ruleActionDeliveryId } = c.req.valid("param");
    const attempts = await listRuleDeliveryAttempts(c.var.team.id, id, ruleActionDeliveryId);
    if (!attempts) {
      return c.json(actionFailure("Rule delivery not found"), 404);
    }
    return c.json(actionSuccess({ attempts }));
  } catch (error) {
    console.error(error);
    return c.json(actionFailure("Could not load delivery attempts"), 500);
  }
}

export type ListRuleDeliveryAttempts =
  | typeof _listRuleDeliveryAttempts
  | typeof _listRuleDeliveryAttemptsMinimal;

export default server;
