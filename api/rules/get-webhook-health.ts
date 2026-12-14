import { requireTeamAccess } from "@core/lib/auth-middleware";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import "zod-openapi/extend";
import { getWebhookHealth } from "../../data/rules/webhook-health";
import { describeErrorResponse, describeSuccessResponse } from "../../lib/api-docs";
import { teamIdParamSchema } from "./shared";
import { requirePermission } from "@core/lib/permissions/permission-middleware";

const server = new Server();

const failingWebhookResponse = z
  .object({
    ruleId: z.string().openapi({ description: "The rule the webhook belongs to." }),
    ruleName: z.string(),
    actionIndex: z.number().openapi({ description: "The webhook's position among the rule's actions, from 0." }),
    url: z.string().openapi({ description: "The endpoint the webhook posts to." }),
    failingSince: z.string().datetime().openapi({
      description: "The first failed delivery since the last successful one.",
    }),
    lastResponseStatus: z.number().nullable().openapi({
      description: "The endpoint's HTTP status on the last attempt; null when it did not answer.",
    }),
    lastError: z.string().nullable(),
  })
  .openapi({ ref: "FailingWebhook" });

export const webhookHealthResponse = z
  .object({
    webhooks: z.number().openapi({ description: "The webhook actions of the team's enabled rules." }),
    failing: z.array(failingWebhookResponse).openapi({
      description: "The webhooks whose most recent delivery failed.",
    }),
  })
  .openapi({ ref: "WebhookHealth" });

const _getWebhookHealth = server.get(
  "/:teamId/rules/webhook-health",
  requireTeamAccess(),
  requirePermission("core.rules.read"),
  describeRoute({
    hide: true,
    operationId: "getWebhookHealth",
    summary: "Get Webhook Health",
    description:
      "Tells which of the team's webhooks are failing: those whose most recent delivery failed, with when the failures started and the endpoint's last answer.",
    tags: ["Rules"],
    responses: {
      ...describeSuccessResponse("Successfully retrieved webhook health", z.object({ health: webhookHealthResponse })),
      ...describeErrorResponse(500, "Failed to load webhook health"),
    },
  }),
  zodValidator("param", teamIdParamSchema),
  async (c) => {
    try {
      const health = await getWebhookHealth(c.var.team.id);
      return c.json(
        actionSuccess({
          health: {
            webhooks: health.webhooks,
            failing: health.failing.map((webhook) => ({
              ...webhook,
              failingSince: webhook.failingSince.toISOString(),
            })),
          },
        })
      );
    } catch (error) {
      console.error(error);
      return c.json(actionFailure("Could not load webhook health"), 500);
    }
  }
);

export type GetWebhookHealth = typeof _getWebhookHealth;

export default server;
