import { zodValidator } from "@recommand/lib/zod-validator";
import { z } from "zod";
import { checkBasicAuth, createUser, getCurrentUser, getUsers, type UserWithoutPassword } from "@core/data/users";
import { createSession, deleteSession, revokeUserSessions } from "@core/lib/session";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server } from "@recommand/lib/api";
import { db } from "@recommand/db";
import { users, userGlobalPermissions, userPermissions } from "@core/db/schema";
import { eq, inArray, and, sql } from "drizzle-orm";
import bcrypt from "bcrypt";
import { createTeam, getUserTeams, updateTeam, deleteTeam, resolveTeamLogoUrl } from "@core/data/teams";
import { isS3Enabled, isTeamLogoEnabled } from "@core/lib/s3";
import { requireAdmin, requireAuth, requireTeamAccess } from "@core/lib/auth-middleware";
import { listRequestTeams, requirePermission } from "@core/lib/permissions/permission-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { getCompletedOnboardingSteps } from "@core/data/onboarding";
import { deleteUserGrants } from "@core/data/oauth-grants";
import { sendEmail } from "@core/lib/email";
import { getEmailTemplate } from "@core/emails";
import { randomBytes } from "crypto";
import { describeRoute } from "hono-openapi";
import { describeErrorResponse, describeSuccessResponse, resourceScopeSchema } from "@core/lib/api-docs";
import { createServerT, resolveSupportedLanguage, toSupportedLanguage } from "@core/lib/translations-server";
import { audit, hashAuditIdentifier } from "@core/lib/audit";
import { isPublicSignupEnabled } from "@core/lib/signup";
import { rateLimit } from "@core/lib/rate-limit";
import type { Context } from "hono";

const server = new Server();

// Generate cryptographically secure random token
function generateSecureToken(): string {
  return randomBytes(32).toString("hex"); // 64 character hex string
}

const login = server.post(
  "/auth/login",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      email: z.string().email(),
      password: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const data = c.req.valid("json");

      // Check if user exists and password is correct
      const userInfo = await checkBasicAuth(data.email, data.password);
      if (!userInfo.passwordMatch) {
        await audit(c, {
          action: "authenticate",
          subsystem: "core.auth",
          outcome: "denied",
          objectType: "core.user",
          reasonCode: "invalid_credentials",
          metadata: { emailHash: hashAuditIdentifier(data.email) },
        });
        return c.json(actionFailure(t`Incorrect password`), 401);
      }
      if (!userInfo.emailVerified) {
        await audit(c, {
          action: "authenticate",
          subsystem: "core.auth",
          outcome: "denied",
          objectType: "core.user",
          reasonCode: "email_not_verified",
          metadata: { emailHash: hashAuditIdentifier(data.email) },
        });
        return c.json(actionFailure(t`Please confirm your email address before logging in`), 401);
      }
      if (!userInfo.user) {
        await audit(c, {
          action: "authenticate",
          subsystem: "core.auth",
          outcome: "denied",
          objectType: "core.user",
          reasonCode: "user_not_found",
          metadata: { emailHash: hashAuditIdentifier(data.email) },
        });
        return c.json(actionFailure(t`User not found`), 404);
      }

      const user = userInfo.user;

      // Create session
      await createSession(c, user);
      await audit(c, {
        action: "authenticate",
        subsystem: "core.auth",
        actorUserId: user.id,
        objectType: "core.user",
        objectId: user.id,
      });

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const signup = server.post(
  "/auth/signup",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      email: z.string().email(),
      password: z
        .string()
        .min(8, { message: "Password must be at least 8 characters" }),
    })
  ),
  async (c) => {
    const t = c.get("t");
    if (!isPublicSignupEnabled()) {
      return c.json(
        actionFailure(t`Public signup is disabled. Ask an existing user to invite you.`),
        403
      );
    }
    try {
      const data = c.req.valid("json");

      // Create user with email verification token, using the detected language.
      // Accept-Language can name a language we ship no translations for; storing
      // it would leave the account stuck on an option the picker cannot show.
      const language = await resolveSupportedLanguage(c.get("language"));
      const user = await createUser({ ...data, language });
      await audit(c, {
        action: "create",
        subsystem: "core.auth",
        objectType: "core.user",
        objectId: user.id,
        metadata: { emailHash: hashAuditIdentifier(data.email) },
      });

      // Generate email verification token
      const verificationToken = generateSecureToken();

      // Update user with verification token and expiration (24 hours from now)
      await db
        .update(users)
        .set({
          emailVerificationToken: verificationToken,
          emailVerificationExpires: sql`CURRENT_TIMESTAMP + INTERVAL '24 hours'`,
        })
        .where(eq(users.id, user.id));
      await audit(c, {
        action: "update",
        subsystem: "core.auth",
        objectType: "core.user",
        objectId: user.id,
        after: { emailVerificationToken: "changed" },
        metadata: { changedFields: ["emailVerificationToken", "emailVerificationExpires"], reason: "resend_confirmation" },
      });

      // Send confirmation email in the browser's language
      const confirmationUrl = `${process.env.BASE_URL}/email-confirmation/${verificationToken}`;
      const signupEmail = await getEmailTemplate("signup-confirmation");
      const emailProps = { firstName: null, confirmationUrl, t };
      await sendEmail({
        to: data.email,
        subject: signupEmail.subject(emailProps),
        email: signupEmail.render(emailProps),
      });

      return c.json(
        actionSuccess({
          message:
            t`Account created successfully. Please check your email to confirm your account.`,
        })
      );
    } catch (e) {
      console.error(e);

      if (e instanceof Error && e.message === "User already exists") {
        return c.json(actionFailure(t`User already exists`), 409);
      }

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const logout = server.post(
  "/auth/logout",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      await deleteSession(c);
      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const me = server.get(
  "/auth/me",
  describeRoute({ hide: true }),
  requireAuth(),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const user = await getCurrentUser(c);
      if (!user) {
        return c.json(actionFailure(t`User not found`), 404);
      }
      const completedOnboardingSteps = await getCompletedOnboardingSteps(user.id);

      // Fetch all scoped permissions for the authenticated user
      const teamIds = user.teams?.filter(tm => tm.isMember).map(tm => tm.id) ?? [];
      let teamPermissions: Record<string, string[]> = {};
      let globalPermissions: string[] = [];

      if (teamIds.length > 0) {
        const permissions = await db
          .select({
            teamId: userPermissions.teamId,
            permissionId: userPermissions.permissionId,
          })
          .from(userPermissions)
          .where(
            and(
              eq(userPermissions.userId, user.id),
              inArray(userPermissions.teamId, teamIds),
            )
          );

        // Group permissions by team
        for (const perm of permissions) {
          if (!teamPermissions[perm.teamId]) {
            teamPermissions[perm.teamId] = [];
          }
          teamPermissions[perm.teamId].push(perm.permissionId);
        }
      }

      const globalPermissionRows = await db
        .select({ permissionId: userGlobalPermissions.permissionId })
        .from(userGlobalPermissions)
        .where(eq(userGlobalPermissions.userId, user.id));

      globalPermissions = globalPermissionRows.map((permission) => permission.permissionId);

      return c.json(
        actionSuccess({
          data: {
            ...user,
            teams: user.teams?.map(resolveTeamLogoUrl),
            completedOnboardingSteps,
            teamPermissions,
            globalPermissions,
            features: {
              s3Enabled: isS3Enabled(),
              teamLogoEnabled: isTeamLogoEnabled(),
            },
          },
        })
      );
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const teams = server.get(
  "/auth/teams",
  describeRoute({ hide: true }),
  requireAuth(),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }
      const userTeams = await getUserTeams(userId);
      return c.json(actionSuccess({ data: userTeams.map(resolveTeamLogoUrl) }));
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const getUsersEndpoint = server.get(
  "/auth/users",
  describeRoute({ hide: true }),
  requireAdmin(),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const usersWithoutPassword: UserWithoutPassword[] = await getUsers();
      return c.json(actionSuccess({ usersWithoutPassword }));
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

// A key belongs to a team, so it can't create one: a new team would reach
// beyond the team the key was made for
const createTeamEndpoint = server.post(
  "/auth/teams",
  requireAuth({ browserSessionOnly: true }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      name: z.string().min(1, { message: "Team name is required" }),
      teamDescription: z.string().optional(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const data = c.req.valid("json");
      const user = c.get("user");
      if (!user?.id) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }
      const team = await createTeam(user.id, {
        name: data.name,
        teamDescription: data.teamDescription,
      });
      await audit(c, {
        action: "create",
        subsystem: "core.team",
        objectType: "core.team",
        objectId: team.id,
        teamId: team.id,
        after: {
          name: team.name,
          teamDescription: team.teamDescription,
        },
      });

      return c.json(actionSuccess({ data: resolveTeamLogoUrl(team) }));
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const requestPasswordReset = server.post(
  "/auth/request-password-reset",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      email: z.string().email(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { email } = c.req.valid("json");
      const normalizedEmail = email.toLowerCase().trim();

      // Find user
      const matchingUsers = await db
        .select({
          id: users.id,
          email: users.email,
          language: users.language,
        })
        .from(users)
        .where(eq(users.email, normalizedEmail));

      const user = matchingUsers[0];
      if (!user) {
        // Don't reveal if user exists or not
        return c.json(actionSuccess());
      }

      // Generate reset token
      const resetToken = generateSecureToken();

      // Store reset token in database with expiration (1 hour from now)
      await db
        .update(users)
        .set({
          resetToken,
          resetTokenExpires: sql`CURRENT_TIMESTAMP + INTERVAL '1 hour'`,
        })
        .where(eq(users.id, user.id));
      await audit(c, {
        action: "update",
        subsystem: "core.auth",
        objectType: "core.user",
        objectId: user.id,
        after: { resetToken: "changed" },
        metadata: { changedFields: ["resetToken", "resetTokenExpires"] },
      });

      // Send reset email in the user's preferred language
      const emailT = await createServerT(user.language);
      const resetLink = `${process.env.BASE_URL}/reset-password/${resetToken}`;
      const passwordResetEmail = await getEmailTemplate("password-reset-email");
      const resetEmailProps = { firstName: null, resetPasswordLink: resetLink, t: emailT };
      await sendEmail({
        to: normalizedEmail,
        subject: passwordResetEmail.subject(resetEmailProps),
        email: passwordResetEmail.render(resetEmailProps),
      });

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const confirmEmail = server.post(
  "/auth/confirm-email",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      token: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { token } = c.req.valid("json");

      // Find user with valid email verification token
      const matchingUsers = await db
        .select({
          id: users.id,
          email: users.email,
          emailVerified: users.emailVerified,
        })
        .from(users)
        .where(
          sql`${users.emailVerificationToken} = ${token} AND ${users.emailVerificationExpires} > CURRENT_TIMESTAMP`
        );

      const user = matchingUsers[0];
      if (!user) {
        return c.json(
          actionFailure(t`Invalid or expired confirmation token`),
          400
        );
      }

      if (user.emailVerified) {
        return c.json(actionFailure(t`Email already verified`), 400);
      }

      // Mark email as verified and clear verification token
      await db
        .update(users)
        .set({
          emailVerified: true,
          emailVerificationToken: null,
          emailVerificationExpires: null,
        })
        .where(eq(users.id, user.id));
      await audit(c, {
        action: "update",
        subsystem: "core.auth",
        objectType: "core.user",
        objectId: user.id,
        before: { emailVerified: false },
        after: { emailVerified: true, emailVerificationToken: "cleared" },
        metadata: { changedFields: ["emailVerified", "emailVerificationToken", "emailVerificationExpires"] },
      });

      // Create default team after email verification. The user names it in
      // the first onboarding step.
      await createTeam(
        user.id,
        { name: "My Team" },
        { askForName: true }
      );

      // Create session for the user
      await createSession(c, { id: user.id, isAdmin: false });
      await audit(c, {
        action: "authenticate",
        subsystem: "core.auth",
        actorUserId: user.id,
        objectType: "core.user",
        objectId: user.id,
        metadata: { reason: "email_confirmation" },
      });

      return c.json(
        actionSuccess({
          message: t`Email confirmed successfully. You are now logged in.`,
        })
      );
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const resendConfirmationLimits = [
  {
    key: (c: Context) => (c.req.valid as (target: "json") => { email: string })("json").email.toLowerCase().trim(),
    limit: 1,
    name: "auth.resend_confirmation.email",
    windowMs: 60 * 1_000,
  },
];

const resendConfirmationEmail = server.post(
  "/auth/resend-confirmation",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      email: z.string().email(),
    })
  ),
  rateLimit(resendConfirmationLimits, (c) => actionFailure(c.get("t")`Wait a minute before requesting another confirmation email.`)),
  async (c) => {
    const t = c.get("t");
    try {
      const { email } = c.req.valid("json");
      const normalizedEmail = email.toLowerCase().trim();

      // Find user
      const matchingUsers = await db
        .select({
          id: users.id,
          email: users.email,
          emailVerified: users.emailVerified,
          language: users.language,
        })
        .from(users)
        .where(eq(users.email, normalizedEmail));

      const user = matchingUsers[0];
      if (!user) {
        // Don't reveal if user exists or not
        return c.json(
          actionSuccess({
            message:
              t`If an account with that email exists and is not verified, a confirmation email has been sent.`,
          })
        );
      }

      if (user.emailVerified) {
        return c.json(actionFailure(t`Email is already verified`), 400);
      }

      // Generate new verification token
      const verificationToken = generateSecureToken();

      // Update user with new verification token and expiration (24 hours from now)
      await db
        .update(users)
        .set({
          emailVerificationToken: verificationToken,
          emailVerificationExpires: sql`CURRENT_TIMESTAMP + INTERVAL '24 hours'`,
        })
        .where(eq(users.id, user.id));

      // Send confirmation email in the user's preferred language
      const emailT = await createServerT(user.language);
      const confirmationUrl = `${process.env.BASE_URL}/email-confirmation/${verificationToken}`;
      const signupEmail = await getEmailTemplate("signup-confirmation");
      const emailProps = { firstName: null, confirmationUrl, t: emailT };
      await sendEmail({
        to: normalizedEmail,
        subject: signupEmail.subject(emailProps),
        email: signupEmail.render(emailProps),
      });

      return c.json(
        actionSuccess({
          message:
            t`If an account with that email exists and is not verified, a confirmation email has been sent.`,
        })
      );
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const resetPassword = server.post(
  "/auth/reset-password",
  describeRoute({ hide: true, security: [] }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      token: z.string(),
      password: z
        .string()
        .min(8, { message: "Password must be at least 8 characters" }),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const { token, password } = c.req.valid("json");

      // Find user with valid reset token
      const matchingUsers = await db
        .select({
          id: users.id,
        })
        .from(users)
        .where(
          sql`${users.resetToken} = ${token} AND ${users.resetTokenExpires} > CURRENT_TIMESTAMP`
        );

      const user = matchingUsers[0];
      if (!user) {
        return c.json(actionFailure(t`Invalid or expired reset token`), 400);
      }

      // Hash new password
      const passwordHash = await bcrypt.hash(password, 10);

      // Update password and clear reset token, also set emailVerified to true and clear emailVerificationToken and emailVerificationExpires
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            passwordHash,
            resetToken: null,
            resetTokenExpires: null,
            emailVerified: true,
            emailVerificationToken: null,
            emailVerificationExpires: null,
          })
          .where(eq(users.id, user.id));
        // Whoever reset the password may not be whoever was signed in, so every
        // session ends, and so does every app's access
        await revokeUserSessions(user.id, { executor: tx });
        await deleteUserGrants(user.id, tx);
      });
      await audit(c, {
        action: "update",
        subsystem: "core.auth",
        objectType: "core.user",
        objectId: user.id,
        before: { passwordHash: "changed", resetToken: "present" },
        after: { passwordHash: "changed", resetToken: "cleared", emailVerified: true },
        metadata: { changedFields: ["passwordHash", "resetToken", "resetTokenExpires", "emailVerified", "emailVerificationToken", "emailVerificationExpires"] },
      });

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const updateTeamEndpoint = server.put(
  "/auth/teams/:teamId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      name: z.string().min(1, { message: "Team name is required" }).optional(),
      teamDescription: z.string().optional(),
      language: z.string().min(1).max(10).optional(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const data = c.req.valid("json");
      const team = c.get("team");

      // updateTeam() re-checks this, but throws; catching it here keeps the
      // response a clean 400 with a translated message.
      if (data.language !== undefined) {
        const language = await toSupportedLanguage(data.language);
        if (!language) {
          return c.json(actionFailure(t`Unsupported language`), 400);
        }
        data.language = language;
      }

      const updatedTeam = await updateTeam(team.id, data);
      await audit(c, {
        action: "update",
        subsystem: "core.team",
        objectType: "core.team",
        objectId: team.id,
        before: {
          name: team.name,
          teamDescription: team.teamDescription,
          language: team.language,
        },
        after: {
          name: updatedTeam.name,
          teamDescription: updatedTeam.teamDescription,
          language: updatedTeam.language,
        },
      });

      return c.json(actionSuccess({ data: resolveTeamLogoUrl(updatedTeam) }));
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const deleteTeamEndpoint = server.delete(
  "/auth/teams/:teamId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const team = c.get("team");

      await deleteTeam(team.id, { deletedBy: c.get("user")?.id ?? null });
      await audit(c, {
        action: "delete",
        subsystem: "core.team",
        objectType: "core.team",
        objectId: team.id,
        before: {
          name: team.name,
          teamDescription: team.teamDescription,
        },
      });

      return c.json(actionSuccess({ message: t`Team deleted successfully` }));
    } catch (e) {
      console.error(e);
      if (e instanceof Error && e.name === "UserFacingError") {
        return c.json(actionFailure(e.message), 400);
      }
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const credentialTeamSchema = z
  .object({
    id: z.string().openapi({
      description: "The team's id.",
    }),
    name: z.string().openapi({
      description: "The team's name.",
    }),
    permissions: z.array(z.string()).openapi({
      description:
        "The ids of the team permissions the credential holds in this team, such as `core.api_keys.read`, sorted. `resourceScopes` says which of the team's resources it reaches with them. A permission put on an API key, or granted to an OAuth client, counts only while the key's owner or the user who granted it holds it as well, as operations that require a permission check both.",
    }),
    resourceScopes: z.array(resourceScopeSchema).openapi({
      description:
        "Which of this team's resources the credential reaches, with one entry for each kind of resource its permissions are about, sorted by kind. An API key or an OAuth client can be limited to some of them. An entry with `access` `all` says outright that it isn't limited for that kind.",
    }),
  })
  .openapi({ ref: "CredentialTeam" });

const verifyAuthResponse = z.object({
  teams: z
    .array(credentialTeamSchema)
    .optional()
    .openapi({
      description:
        "The teams the credential reaches, each with what it may do there. An API key lists its own team, and an OAuth access token each team of its grant. Absent for a signed-in browser session.",
    }),
});

const verify = server.get(
  "/auth/verify",
  requireAuth({ allowOAuthToken: true }),
  describeRoute({
    operationId: "verifyAuth",
    description: "Verify if the user is authenticated",
    security: [{ httpBasic: [] }, { jwt: [] }, { oauth2: [] }],
    summary: "Verify Authentication",
    tags: ["Authentication"],
    responses: {
      ...describeSuccessResponse("User is authenticated", verifyAuthResponse),
      ...describeErrorResponse(401, "User is not authenticated"),
      ...describeErrorResponse(500, "Internal server error"),
    },
  }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      return c.json(actionSuccess({ teams: await listRequestTeams(c) }));
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

export type Auth =
  | typeof login
  | typeof signup
  | typeof logout
  | typeof me
  | typeof teams
  | typeof getUsersEndpoint
  | typeof createTeamEndpoint
  | typeof updateTeamEndpoint
  | typeof deleteTeamEndpoint
  | typeof requestPasswordReset
  | typeof resetPassword
  | typeof confirmEmail
  | typeof resendConfirmationEmail
  | typeof verify;

export default server;
