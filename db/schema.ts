import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { ulid } from "ulid";
import { autoUpdateTimestamp } from "@recommand/db/custom-types";
import type { RuleDeliveryAttemptDetails } from "../lib/rules/types";

export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "usr_" + ulid()),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  emailVerificationToken: text("email_verification_token"),
  emailVerificationExpires: timestamp("email_verification_expires"),
  resetToken: text("reset_token"),
  resetTokenExpires: timestamp("reset_token_expires"),
  isAdmin: boolean("is_admin").default(false).notNull(),
  language: text("language").default("en").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ses_" + ulid()),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    userAgent: text("user_agent"),

    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)]
);

export const userPermissions = pgTable("user_permissions", {
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }).notNull(),
  permissionId: text("permission_id").notNull(),
  grantedByUserId: text("granted_by_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
}, (table) => [primaryKey({ columns: [table.userId, table.teamId, table.permissionId] })]);

export const userGlobalPermissions = pgTable("user_global_permissions", {
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  permissionId: text("permission_id").notNull(),
  grantedByUserId: text("granted_by_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
}, (table) => [primaryKey({ columns: [table.userId, table.permissionId] })]);

export const teams = pgTable("teams", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "team_" + ulid()),
  name: text("name").notNull(),
  teamDescription: text("team_description").notNull().default("-"),
  logoUrl: text("logo_url"),
  clientAssertionJwks: text("client_assertion_jwks"),
  language: text("language").default("en").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
});

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })]
);

export const apiKeyTypes = pgEnum("api_key_types", ["basic", "jwt"]);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "key_" + ulid()),
    name: text("name").notNull(),
    type: apiKeyTypes("type").default("basic").notNull(),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id")
      .references(() => users.id)
      .notNull(),
    secretHash: text("secret_hash").notNull(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("api_keys_secret_hash_idx").using("hash", table.secretHash)]
);

export const principalTypes = pgEnum("principal_types", ["api_key", "oauth_grant"]);

export const principalPermissions = pgTable(
  "principal_permissions",
  {
    principalType: principalTypes("principal_type").notNull(),
    principalId: text("principal_id").notNull(),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    permissionId: text("permission_id").notNull(),
    grantedByUserId: text("granted_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.principalType,
        table.principalId,
        table.teamId,
        table.permissionId,
      ],
    }),
    index("principal_permissions_principal_idx").on(
      table.principalType,
      table.principalId,
      table.teamId
    ),
  ]
);

export const oauthClientKinds = pgEnum("oauth_client_kinds", ["dynamic"]);

export const oauthClients = pgTable("oauth_clients", {
  // A metadata document's URL, or the ID this server gives a registered client:
  // it can't choose one, so none looks like a URL or like a client this server
  // knows from elsewhere
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "dcr_" + ulid()),
  // Null: every permission a client of this kind may be granted
  allowedPermissions: text("allowed_permissions").array(),
  // When a user first authorized the client, after which a registered client is never deleted
  authorizedAt: timestamp("authorized_at", { withTimezone: true }),
  clientUri: text("client_uri"),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  grantTypes: text("grant_types").notNull().array().notNull(),
  kind: oauthClientKinds("kind").notNull(),
  logoUri: text("logo_uri"),
  // When the stored copy was last checked against the client's metadata document
  metadataFetchedAt: timestamp("metadata_fetched_at", { withTimezone: true }),
  // How long, in seconds, that copy may be used: the document's own cache lifetime, within limits
  metadataMaxAge: integer("metadata_max_age"),
  name: text("name"),
  redirectUris: text("redirect_uris").notNull().array().notNull(),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull(),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
});

// One row per key and time window. The key is a hash rather than the address, which keeps
// addresses out of plain sight, though a hash of an address can be guessed
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("rate_limit_buckets_expires_at_idx").on(table.expiresAt)]
);

// A code is stored hashed and used once; the grant is only made when it is
// exchanged, so consent that is never completed leaves no grant behind
export const oauthAuthorizationCodes = pgTable("oauth_authorization_codes", {
  codeHash: text("code_hash").primaryKey(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  permissionIds: text("permission_ids").notNull().array().notNull(),
  redirectUri: text("redirect_uri").notNull(),
  resources: text("resources").notNull().array().notNull(),
  // Set when a code is presented again before its grant was recorded
  reusedAt: timestamp("reused_at", { withTimezone: true }),
  teamIds: text("team_ids").notNull().array().notNull(),
  // A used code is kept, so presenting it again deletes the grant it was
  // exchanged for
  usedAt: timestamp("used_at", { withTimezone: true }),

  clientId: text("client_id")
    .references(() => oauthClients.id, { onDelete: "cascade" })
    .notNull(),
  grantId: text("grant_id").references(() => oauthGrants.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Who a grant acts for: the user who consented
export const oauthGrantPrincipalTypes = pgEnum("oauth_grant_principal_types", ["user"]);

// The teams and permissions of a grant are its `principal_permissions` rows
export const oauthGrants = pgTable("oauth_grants", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "grt_" + ulid()),
  // When the client last used the grant, written at most every ten minutes
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  principalType: oauthGrantPrincipalTypes("principal_type").notNull(),

  // Null for the JWT bearer flow (RFC 7523), where a team's own key signs the assertion
  clientId: text("client_id").references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
});

// Tokens are stored hashed. An access token lasts an hour at most, and is checked
// against this table on every request, so revoking its grant ends it at once.
export const oauthAccessTokens = pgTable(
  "oauth_access_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resources: text("resources").notNull().array().notNull(),

    grantId: text("grant_id")
      .references(() => oauthGrants.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("oauth_access_tokens_grant_id_idx").on(table.grantId)]
);

// A refresh token is replaced on every use; `used_at` keeps the replaced ones,
// so presenting one again is recognized as a stolen token
export const oauthRefreshTokens = pgTable(
  "oauth_refresh_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resources: text("resources").notNull().array().notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),

    grantId: text("grant_id")
      .references(() => oauthGrants.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("oauth_refresh_tokens_grant_id_idx").on(table.grantId)]
);

export const auditEvents = pgTable("audit_events", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "aud_" + ulid()),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
  action: text("action").notNull(),
  subsystem: text("subsystem").notNull(),
  outcome: text("outcome").notNull().default("allowed"),
  actorUserId: text("actor_user_id"),
  actorApiKeyId: text("actor_api_key_id"),
  actorIp: text("actor_ip"),
  actorUserAgent: text("actor_user_agent"),
  teamId: text("team_id"),
  objectType: text("object_type"),
  objectId: text("object_id"),
  reasonCode: text("reason_code"),
  requestId: text("request_id"),
  before: jsonb("before"),
  after: jsonb("after"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("audit_events_occurred_at_idx").on(table.occurredAt),
  index("audit_events_actor_user_idx").on(table.actorUserId),
  index("audit_events_team_idx").on(table.teamId),
  index("audit_events_object_idx").on(table.objectType, table.objectId),
  index("audit_events_action_idx").on(table.action),
  index("audit_events_outcome_idx").on(table.outcome),
]);

export const completedOnboardingSteps = pgTable(
  "completed_onboarding_steps",
  {
    userId: text("user_id")
      .references(() => users.id)
      .notNull(),
    teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.teamId, table.stepId] }),
  ]
);

export const ruleDeliveryStatusEnum = pgEnum("rule_delivery_status", [
  "pending",
  "in_flight",
  "succeeded",
  "failed",
  "giving_up",
]);

export const rules = pgTable("rules", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "rul_" + ulid()),
  teamId: text("team_id")
    .references(() => teams.id, { onDelete: "cascade" })
    .notNull(),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  eventType: text("event_type").notNull(),
  condition: jsonb("condition"),
  actions: jsonb("actions").notNull(),
  schemaVersion: integer("schema_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
}, (table) => [
  index("rules_team_event_idx").on(table.teamId, table.eventType, table.enabled),
]);

export const ruleActionDeliveries = pgTable("rule_action_deliveries", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "rad_" + ulid()),
  ruleId: text("rule_id")
    .references(() => rules.id, { onDelete: "cascade" })
    .notNull(),
  actionIndex: integer("action_index").notNull(),
  actionType: text("action_type").notNull(),
  actionVersion: integer("action_version").notNull(),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  teamId: text("team_id").notNull(),
  // What the event is about, such as a document, copied from the event so its
  // deliveries can be looked up without reading every payload.
  // What the event is about, such as `peppol.document`; null for deliveries made
  // before it was recorded whose event did not say.
  aggregateType: text("aggregate_type"),
  aggregateId: text("aggregate_id"),
  // Where the delivery goes: the webhook URL or the email addresses, as the latest
  // attempt used them (or the action had them when the delivery was queued).
  // Null only for deliveries queued before this was recorded whose action is gone.
  target: text("target"),
  // Sent from "Send test event" with a sample event, not by a real one. Test
  // deliveries are listed, but do not count toward a webhook's health.
  isTest: boolean("is_test").notNull().default(false),
  idempotencyKey: text("idempotency_key").notNull(),
  payload: jsonb("payload").notNull(),
  status: ruleDeliveryStatusEnum("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastError: text("last_error"),
  lastResponseStatus: integer("last_response_status"),
  lastDurationMs: integer("last_duration_ms"),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
}, (table) => [
  uniqueIndex("rule_action_deliveries_idem").on(
    table.eventId,
    table.ruleId,
    table.actionIndex
  ),
  index("rule_action_deliveries_ready_idx").on(table.status, table.retryAt),
  // An action's deliveries in order, to tell whether its endpoint is failing (see
  // data/rules/webhook-health) without reading the team's whole history. Read
  // backwards, it gives the newest delivery first.
  index("rule_action_deliveries_action_created_idx").on(
    table.ruleId,
    table.actionIndex,
    table.createdAt
  ),
  // A team's deliveries newest first, paged by (created_at, id).
  index("rule_action_deliveries_team_created_idx").on(table.teamId, table.createdAt, table.id),
  // The deliveries made for one document (or other aggregate), newest last.
  index("rule_action_deliveries_aggregate_idx").on(
    table.teamId,
    table.aggregateType,
    table.aggregateId,
    table.createdAt
  ),
]);

/**
 * One try at a delivery: what was sent where, and what came back. A delivery that
 * is retried, or sent again by hand, has one attempt per try; the delivery row
 * keeps the outcome of the latest.
 */
export const ruleActionDeliveryAttempts = pgTable("rule_action_delivery_attempts", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "rda_" + ulid()),
  deliveryId: text("delivery_id")
    .references(() => ruleActionDeliveries.id, { onDelete: "cascade" })
    .notNull(),
  teamId: text("team_id").notNull(),
  /** 1 for the first try, counting on across retries and redeliveries. */
  attempt: integer("attempt").notNull(),
  /** Where this attempt went: the webhook URL or the email addresses. */
  target: text("target").notNull(),
  succeeded: boolean("succeeded").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  /** Until the endpoint answered with its status, or until the email was handed over. */
  durationMs: integer("duration_ms").notNull(),
  /** The webhook endpoint's HTTP status; null for an email or when there was no answer. */
  responseStatus: integer("response_status"),
  /** The start of the endpoint's answer, cut off at a few kilobytes. */
  responseBody: text("response_body"),
  responseBodyTruncated: boolean("response_body_truncated").notNull().default(false),
  error: text("error"),
  /** What the kind of action adds, such as an email's message id (see RuleDeliveryAttemptDetails). */
  details: jsonb("details").$type<RuleDeliveryAttemptDetails>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("rule_action_delivery_attempts_delivery_idx").on(table.deliveryId, table.attempt),
  // Attempts past the retention period are deleted oldest first (data/rules/retention).
  index("rule_action_delivery_attempts_created_idx").on(table.createdAt),
]);

export const idempotencyKeyStatusEnum = pgEnum("idempotency_key_status", ["in_progress", "completed", "outcome_unknown"]);

export const idempotencyKeys = pgTable("idempotency_keys", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "idk_" + ulid()),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  fingerprint: text("fingerprint").notNull(),
  key: text("key").notNull(),
  responseBody: text("response_body"),
  responseContentType: text("response_content_type"),
  responseStatus: integer("response_status"),
  scope: text("scope").notNull(),
  status: idempotencyKeyStatusEnum("status").notNull().default("in_progress"),

  teamId: text("team_id")
    .references(() => teams.id, { onDelete: "cascade" })
    .notNull(),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
}, (table) => [
  uniqueIndex("idempotency_keys_team_scope_key_idx").on(table.teamId, table.scope, table.key),
  index("idempotency_keys_expires_at_idx").on(table.expiresAt),
]);
