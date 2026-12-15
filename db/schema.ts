import {
  bigint,
  boolean,
  foreignKey,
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
import type { ConsentResourceScope } from "@core/lib/permissions";
import { sql } from "drizzle-orm";
import { ulid } from "ulid";
import { autoUpdateTimestamp } from "@recommand/db/custom-types";

export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "usr_" + ulid()),
  email: text("email").notNull().unique(),
  // Null for a user who logs in with a passkey only, or who hasn't chosen how to log in yet
  passwordHash: text("password_hash"),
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

// How a session was signed in. A second factor is named after the password it came with
export const sessionAuthMethods = pgEnum("session_auth_methods", [
  "email_confirmation",
  "passkey",
  "password",
  "password_passkey",
  "password_recovery_code",
  "password_totp",
]);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ses_" + ulid()),
    // Null for a session from before this was recorded
    authMethod: sessionAuthMethods("auth_method"),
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

// An authenticator app of a user, whose codes are a second factor
export const totpAuthenticators = pgTable(
  "totp_authenticators",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "totp_" + ulid()),
    // The time step of the last code used, so a code signs in only once
    lastUsedStep: integer("last_used_step").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    name: text("name").notNull(),
    // Encrypted rather than hashed, since checking a code needs the secret itself
    secretEncrypted: text("secret_encrypted").notNull(),

    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("totp_authenticators_user_id_idx").on(table.userId)]
);

export const passkeys = pgTable(
  "passkeys",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "psk_" + ulid()),
    // The ID the authenticator gave the credential, in base64url
    credentialId: text("credential_id").notNull().unique(),
    // How often the authenticator says it was used; most passkeys always say zero
    counter: bigint("counter", { mode: "number" }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    name: text("name").notNull(),
    // COSE key, in base64url
    publicKey: text("public_key").notNull(),
    // How the browser can reach the authenticator, such as `internal` or `usb`
    transports: text("transports").notNull().array().notNull(),

    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("passkeys_user_id_idx").on(table.userId)]
);

// The codes a user can sign in with once each when they lost their other second factors.
// They are long and random, so a fast hash, salted with the user's ID, keeps them safe.
export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),

    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.codeHash] })]
);

export const authChallengeTypes = pgEnum("auth_challenge_types", [
  // A passkey confirms a change to how the user logs in
  "confirmation",
  // The password was right, and the second factor is still to come
  "login",
  "passkey_login",
  "passkey_setup",
  "totp_setup",
]);

// A step of signing in, or of setting up a second factor, that waits for the user's answer.
// Stored hashed and deleted once used, so an answer counts once.
export const authChallenges = pgTable(
  "auth_challenges",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The secret an authenticator app is being set up with
    totpSecretEncrypted: text("totp_secret_encrypted"),
    type: authChallengeTypes("type").notNull(),

    // Null for `passkey_login`, where the passkey says who the user is
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("auth_challenges_expires_at_idx").on(table.expiresAt),
    index("auth_challenges_user_id_idx").on(table.userId),
  ]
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
  // Members without a second factor can't act in the team until they set one up
  requireTwoFactor: boolean("require_two_factor").default(false).notNull(),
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

// A role is a named set of team permissions that belongs to one team. A member can hold several.
export const teamRoles = pgTable(
  "team_roles",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "role_" + ulid()),
    teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }).notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [uniqueIndex("team_roles_team_id_name_idx").on(table.teamId, sql`lower(${table.name})`)]
);

export const teamRolePermissions = pgTable(
  "team_role_permissions",
  {
    roleId: text("role_id").references(() => teamRoles.id, { onDelete: "cascade" }).notNull(),
    permissionId: text("permission_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })]
);

// The role has no `onDelete`, so a role that a member still holds can't be deleted
export const teamMemberRoles = pgTable(
  "team_member_roles",
  {
    teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }).notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
    roleId: text("role_id").references(() => teamRoles.id).notNull(),
    assignedByUserId: text("assigned_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId, table.roleId] }),
    index("team_member_roles_role_id_idx").on(table.roleId),
  ]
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
    // Written at most every few minutes, see `recordApiKeyUse`
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [index("api_keys_secret_hash_idx").using("hash", table.secretHash)]
);

export const principalTypes = pgEnum("principal_types", ["api_key", "oauth_grant"]);

// Which of the team's resources a granted permission reaches: `all` of them, or only the
// `selected` ones in `principal_permission_resource_scopes`
export const resourceScopeAccesses = pgEnum("resource_scope_accesses", ["all", "selected"]);

export const principalPermissions = pgTable(
  "principal_permissions",
  {
    principalType: principalTypes("principal_type").notNull(),
    principalId: text("principal_id").notNull(),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    permissionId: text("permission_id").notNull(),
    // Stated on every row, so a grant limited to selected resources never comes to reach the whole
    // team because its resources are gone: it then reaches nothing
    resourceScopeAccess: resourceScopeAccesses("resource_scope_access").default("all").notNull(),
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

// The resources a grant whose `resource_scope_access` is `selected` reaches, one row for each. The
// resources belong to other packages, so nothing here references them: the package that owns one
// removes its rows when the resource is deleted.
export const principalPermissionResourceScopes = pgTable(
  "principal_permission_resource_scopes",
  {
    principalType: principalTypes("principal_type").notNull(),
    principalId: text("principal_id").notNull(),
    teamId: text("team_id").notNull(),
    permissionId: text("permission_id").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.principalType,
        table.principalId,
        table.teamId,
        table.permissionId,
        table.resourceType,
        table.resourceId,
      ],
      name: "principal_permission_resource_scopes_pk",
    }),
    foreignKey({
      columns: [table.principalType, table.principalId, table.teamId, table.permissionId],
      foreignColumns: [
        principalPermissions.principalType,
        principalPermissions.principalId,
        principalPermissions.teamId,
        principalPermissions.permissionId,
      ],
      name: "principal_permission_resource_scopes_grant_fk",
    }).onDelete("cascade"),
    index("principal_permission_resource_scopes_resource_idx").on(table.resourceType, table.resourceId),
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
  // What the user limited the consent to, per team and kind of resource; whatever isn't listed is granted for the whole team
  resourceScopes: jsonb("resource_scopes").$type<ConsentResourceScope[]>().default([]).notNull(),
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

/**
 * The requests made to the API with an API key, kept for a limited time (see
 * `API_REQUEST_RETENTION_DAYS`). Bodies, headers and credentials are not kept.
 */
export const apiRequests = pgTable(
  "api_requests",
  {
    // The request ID returned in the `Recommand-Request-Id` header
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    // No foreign key: the entry outlives a deleted key
    apiKeyId: text("api_key_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    method: text("method").notNull(),
    // The route that answered, such as `/api/v1/documents/:documentId`
    route: text("route").notNull(),
    path: text("path").notNull(),
    // The query string without its `?`, when there was one
    query: text("query"),
    status: integer("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    // What the request was about, such as a document, when the route says so
    objectType: text("object_type"),
    objectId: text("object_id"),
    errorMessage: text("error_message"),
    // The body of a failed request, with secrets and attachments taken out, when it was small enough to keep
    requestBody: text("request_body"),
    // The size of a failed request's body as sent, in bytes, kept or not
    requestBodySize: integer("request_body_size"),
  },
  (table) => [
    // The trailing columns let the summary of a period be read from the index alone
    index("api_requests_team_occurred_at_idx").on(
      table.teamId,
      table.occurredAt.desc(),
      table.status,
      table.durationMs,
      table.apiKeyId,
      table.method
    ),
    index("api_requests_team_api_key_occurred_at_idx").on(table.teamId, table.apiKeyId, table.occurredAt.desc()),
    index("api_requests_team_object_idx").on(table.teamId, table.objectType, table.objectId),
    index("api_requests_occurred_at_idx").on(table.occurredAt),
  ]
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
