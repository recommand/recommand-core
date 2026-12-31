import { Server } from "@recommand/lib/api";
import actionLinks, { type NotificationActionLinks } from "./action-links";
import preferences, { type NotificationPreferences } from "./preferences";
import summaries, { type NotificationSummaries } from "./summaries";
import teamPreferences, { type NotificationTeamPreferences } from "./team-preferences";

export type NotificationsApi =
  | NotificationActionLinks
  | NotificationPreferences
  | NotificationSummaries
  | NotificationTeamPreferences;

const server = new Server();

server.route("/", actionLinks);
server.route("/", preferences);
server.route("/", teamPreferences);
server.route("/", summaries);

export default server;
