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

export const principalTypes = pgEnum("principal_types", ["api_key", "oauth_grant", "installation"]);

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

// A principal's global permissions, which apply in no team in particular. The
// primary key starts with the principal, so it serves the lookups by principal.
export const principalGlobalPermissions = pgTable(
  "principal_global_permissions",
  {
    principalType: principalTypes("principal_type").notNull(),
    principalId: text("principal_id").notNull(),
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
        table.permissionId,
      ],
    }),
  ]
);

export const oauthClientKinds = pgEnum("oauth_client_kinds", ["dynamic", "first_party"]);

export const DYNAMIC_CLIENT_ID_PREFIX = "dcr_";

export const oauthClients = pgTable("oauth_clients", {
  // A metadata document's URL, or the ID this server gives a registered client:
  // it can't choose one, so none looks like a URL or like a client this server
  // knows from elsewhere
  id: text("id")
    .primaryKey()
    .$defaultFn(() => DYNAMIC_CLIENT_ID_PREFIX + ulid()),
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

// ---------------------------------------------------------------------------
// Event log: the log itself and who may read it. Installations and their
// tokens are how a consumer on another deployment authenticates against this
// log. Written by the deployment that publishes events; a standalone consumer
// deployment has these tables but leaves them empty.
// ---------------------------------------------------------------------------

export const installations = pgTable(
  "installations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ins_" + ulid()),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("installations_team_idx").on(table.teamId)]
);

export const installationTokens = pgTable(
  "installation_tokens",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "it_" + ulid()),
    installationId: text("installation_id")
      .references(() => installations.id, { onDelete: "cascade" })
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("installation_tokens_installation_idx").on(table.installationId)]
);

export const eventDataLocations = pgEnum("event_data_locations", [
  "none",
  "db",
  "s3",
]);

export const events = pgTable(
  "events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ev_" + ulid()),
    seq: integer("seq").notNull(),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    streamId: text("stream_id").notNull().default(""),
    type: text("type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    correlationId: text("correlation_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").notNull(),
    // Point-in-time snapshot captured when the event was published. Written
    // inline in the same transaction as the event row; large snapshots are
    // moved to S3 by a background worker (see data/event-data-offload.ts).
    // Null when dataLocation is "none" (no snapshot) or "s3" (offloaded).
    data: jsonb("data"),
    dataLocation: eventDataLocations("data_location").notNull().default("none"),
    dataS3Key: text("data_s3_key"),
    dataSizeBytes: integer("data_size_bytes"),
    dataOffloadClaimedAt: timestamp("data_offload_claimed_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("events_team_seq_idx").on(table.teamId, table.seq),
    uniqueIndex("events_team_idempotency_idx").on(table.teamId, table.idempotencyKey),
    index("events_team_stream_seq_idx").on(table.teamId, table.streamId, table.seq),
    index("events_data_offload_idx").on(
      table.dataLocation,
      table.dataSizeBytes,
      table.createdAt,
      table.dataOffloadClaimedAt
    ),
  ]
);

// ---------------------------------------------------------------------------
// Consumer progress: how far one consumer has come through the log. In-repo
// consumers write these from their tracker in their own database, whether the
// log they follow is local or remote. An external consumer keeps only its
// cursor, at the source, through the event-cursors API. Data access lives in
// data/event-consumer/.
// ---------------------------------------------------------------------------

export const eventCursors = pgTable(
  "event_cursors",
  {
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    consumerId: text("consumer_id").notNull(),
    lastSeq: integer("last_seq").notNull().default(0),
    retryCount: integer("retry_count").notNull().default(0),
    lockedBy: text("locked_by"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.consumerId] })]
);

// One row per projection a consumer has bootstrapped from a current-state
// snapshot. Events at or below as_of_seq are already in the snapshot, so the
// projection skips them when the log is replayed.
export const eventProjectionBootstraps = pgTable(
  "event_projection_bootstraps",
  {
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    consumerId: text("consumer_id").notNull(),
    projectionKey: text("projection_key").notNull(),
    asOfSeq: integer("as_of_seq").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.consumerId, table.projectionKey] }),
  ]
);

// Items a bootstrap skipped because they failed, one row per item. The
// projection is recorded as complete without them; the rows make that visible
// and are cleared when the projection bootstraps again.
export const eventProjectionBootstrapFailures = pgTable(
  "event_projection_bootstrap_failures",
  {
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    consumerId: text("consumer_id").notNull(),
    projectionKey: text("projection_key").notNull(),
    itemId: text("item_id").notNull(),
    error: text("error").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "event_projection_bootstrap_failures_pk",
      columns: [table.teamId, table.consumerId, table.projectionKey, table.itemId],
    }),
  ]
);

export const eventDeadLetters = pgTable(
  "event_dead_letters",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "edl_" + ulid()),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    consumerId: text("consumer_id").notNull(),
    streamId: text("stream_id").notNull().default(""),
    eventId: text("event_id").notNull(),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    eventOccurredAt: timestamp("event_occurred_at", { withTimezone: true }).notNull(),
    event: jsonb("event").notNull(),
    error: text("error").notNull(),
    attempts: integer("attempts").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("event_dead_letters_consumer_event_idx").on(
      table.teamId,
      table.consumerId,
      table.streamId,
      table.eventId
    ),
    index("event_dead_letters_team_idx").on(table.teamId, table.createdAt),
  ]
);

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
  idempotencyKey: text("idempotency_key").notNull(),
  payload: jsonb("payload").notNull(),
  status: ruleDeliveryStatusEnum("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastError: text("last_error"),
  lastResponseStatus: integer("last_response_status"),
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
