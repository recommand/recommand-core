import type { RecommandApp } from "@recommand/lib/app";
import { Server } from "@recommand/lib/api";
import { Logger } from "@recommand/lib/logger";
import auth from "api/auth";
import apiKeys from "api/api-keys";
import oauth from "api/oauth";
import jwks from "./api/jwks";
import mcp from "./api/mcp";
import oauthMetadata from "./api/oauth/metadata";
import onboarding from "./api/onboarding";
import teamMembers from "./api/team-members";
import permissions from "./api/permissions";
import translations from "./api/translations";
import languages from "./api/languages";
import account from "./api/account";
import teamLogo from "./api/team-logo";
import manifest from "./api/manifest";
import rules from "./api/rules";
import installations from "./api/installations";
import events from "./api/events";
import notifications from "./api/notifications";
import { initializeApiKeyCronJobs } from "./data/api-key-cron";
import { initializeIdempotencyKeyCronJobs } from "./data/idempotency-keys-cron";
import { initializeOAuthClientCronJobs } from "./data/oauth-client-cron";
import { initializeNotificationCronJobs } from "./data/notifications/cron";
import { initializeEventDataOffloadCronJobs } from "./data/event-data-offload";
import { initializeRuleCronJobs } from "./data/rules/cron";
import { initializeMetricsServer } from "./lib/metrics";
import { ensureCliOAuthClient } from "./lib/oauth/cli-client";
import { forbidFraming } from "./lib/oauth/frame";

let logger: Logger;

const server = new Server();

export async function init(app: RecommandApp, server: Server) {
  logger = new Logger(app);
  logger.info("Initializing core app");
  await initializeIdempotencyKeyCronJobs(logger);
  await initializeRuleCronJobs(logger);
  await initializeEventDataOffloadCronJobs(logger);
  initializeNotificationCronJobs(logger);
  initializeApiKeyCronJobs(logger);
  initializeOAuthClientCronJobs(logger);
  await ensureCliOAuthClient();
  // The key set and the OAuth metadata live under `/.well-known/`, and the MCP server at `/mcp`,
  // outside the API's prefix
  server.route("/", jwks);
  server.route("/", mcp);
  server.route("/", oauthMetadata);
  // The consent screen is a page of the app, served after the packages initialize
  server.use("/oauth/authorize", forbidFraming);
}

export function start() {
  initializeMetricsServer(logger);
}

server.route("/", auth);
server.route("/", teamMembers);
server.route("/", apiKeys);
server.route("/", oauth);
server.route("/", onboarding);
server.route("/", permissions);
server.route("/", translations);
server.route("/", languages);
server.route("/", account);
server.route("/", teamLogo);
server.route("/", manifest);
server.route("/", rules);
server.route("/", installations);
server.route("/", events);
server.route("/", notifications);

export default server;
