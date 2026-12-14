import "zod-openapi/extend";
import { Server } from "@recommand/lib/api";
import createRuleServer, { type CreateRule } from "./create-rule";
import deleteRuleServer, { type DeleteRule } from "./delete-rule";
import getEventTypeServer, { type GetEventType } from "./get-event-type";
import getRuleServer, { type GetRule } from "./get-rule";
import getWebhookHealthServer, { type GetWebhookHealth } from "./get-webhook-health";
import listRuleDeliveriesServer, { type ListRuleDeliveries } from "./list-rule-deliveries";
import listRuleDeliveryAttemptsServer, { type ListRuleDeliveryAttempts } from "./list-rule-delivery-attempts";
import listEventTypesServer, { type ListEventTypes } from "./list-event-types";
import listRulesServer, { type ListRules } from "./list-rules";
import listTeamRuleDeliveriesServer, { type ListTeamRuleDeliveries } from "./list-team-rule-deliveries";
import getTeamRuleDeliveryServer, { type GetTeamRuleDelivery } from "./get-team-rule-delivery";
import retryRuleDeliveryServer, { type RetryRuleDelivery } from "./retry-rule-delivery";
import sendRuleTestEventServer, { type SendRuleTestEvent } from "./send-rule-test-event";
import updateRuleServer, { type UpdateRule } from "./update-rule";

export type RulesApi =
  | ListRules
  | CreateRule
  | GetRule
  | UpdateRule
  | DeleteRule
  | ListRuleDeliveries
  | ListRuleDeliveryAttempts
  | ListTeamRuleDeliveries
  | GetTeamRuleDelivery
  | RetryRuleDelivery
  | SendRuleTestEvent
  | ListEventTypes
  | GetEventType
  | GetWebhookHealth;

const server = new Server();

server.route("/", listRulesServer);
server.route("/", createRuleServer);
// Before getRule, whose /:teamId/rules/:id would take "webhook-health" for a rule id.
server.route("/", getWebhookHealthServer);
server.route("/", getRuleServer);
server.route("/", updateRuleServer);
server.route("/", deleteRuleServer);
server.route("/", listRuleDeliveriesServer);
server.route("/", listRuleDeliveryAttemptsServer);
server.route("/", listTeamRuleDeliveriesServer);
server.route("/", getTeamRuleDeliveryServer);
server.route("/", retryRuleDeliveryServer);
server.route("/", sendRuleTestEventServer);
server.route("/", listEventTypesServer);
server.route("/", getEventTypeServer);

export default server;
