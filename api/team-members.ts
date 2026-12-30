import { zodValidator } from "@recommand/lib/zod-validator";
import { z } from "zod";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server } from "@recommand/lib/api";
import { LastTeamManagerError, NotAuthorizedError } from "@core/data/permissions";
import { hasStoredPrincipalPermission } from "@core/data/principal-permissions";
import { assertActorMayAssignRoles, getTeamRolesById, RoleNotFoundError } from "@core/data/roles";
import { getTeamMembersWithRoles, addTeamMember, removeTeamMember, getUserByEmail, isTeamMember } from "@core/data/team-members";
import { requireTeamAccess } from "@core/lib/auth-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { listUserIdsWithTwoFactor } from "@core/data/two-factor";
import { hasRequestPermission, lastTeamManagerFailure, lastTeamManagerResponse, requirePermission } from "@core/lib/permissions/permission-middleware";
import { createUserForInvitation } from "@core/data/users";
import { sendEmail } from "@core/lib/email";
import { getEmailTemplate } from "@core/emails";
import { createServerT } from "@core/lib/translations-server";
import { randomBytes } from "crypto";
import { db } from "@recommand/db";
import { users } from "@core/db/schema";
import { eq, sql } from "drizzle-orm";
import { audit, hashAuditIdentifier } from "@core/lib/audit";
import { describeRoute } from "hono-openapi";
import "zod-openapi/extend";

const server = new Server();

// Generate cryptographically secure random token
function generateSecureToken(): string {
  return randomBytes(32).toString("hex");
}

const _getTeamMembers = server.get(
  "/auth/teams/:teamId/members",
  requireTeamAccess(),
  // Whoever manages the team changes what its members can do, so they see who those are
  requirePermission("core.members.read", { includedIn: "core.team.manage" }),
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
      const members = await getTeamMembersWithRoles(c.get("team").id);
      // Only whoever can require two-factor authentication sees who doesn't have it yet
      const withTwoFactor = (await hasRequestPermission(c, "core.team.manage"))
        ? await listUserIdsWithTwoFactor(members.map((member) => member.user.id))
        : null;

      return c.json(
        actionSuccess({
          members: members.map((member) => ({ ...member, twoFactorEnabled: withTwoFactor && withTwoFactor.has(member.user.id) })),
        })
      );
    } catch (error) {
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _addTeamMember = server.post(
  "/auth/teams/:teamId/members",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  withTranslation(),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
    })
  ),
  zodValidator(
    "json",
    z.object({
      email: z.string().email(),
      roleIds: z.array(z.string()).optional().openapi({
        description: "The roles the member gets. When given, the member can do what those roles allow and nothing else. When left out, the member gets every permission except managing the team, granted directly.",
      }),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const reqJson = c.req.valid("json");
      const teamId = c.get("team").id;
      const team = c.get("team");

      let roleNames: string[] = [];
      if (reqJson.roleIds) {
        // Giving a role gives every permission it holds, so it takes what granting each of them takes
        const roles = await getTeamRolesById(teamId, reqJson.roleIds);
        roleNames = roles.map((role) => role.name);
        await assertActorMayAssignRoles(c.var.user.id, teamId, roles);
        const apiKey = c.get("apiKey");
        if (apiKey !== null) {
          for (const permissionId of new Set(roles.flatMap((role) => role.permissionIds))) {
            if (!(await hasStoredPrincipalPermission("api_key", apiKey.id, permissionId))) {
              throw new NotAuthorizedError("API keys cannot give permissions they do not have");
            }
          }
        }
      }

      let user: { id: string; email: string; emailVerified: boolean } | null;
      let isNewUser = false;

      user = await getUserByEmail(reqJson.email);
      if (!user) {
        // Create user for invitation
        user = await createUserForInvitation(reqJson.email);
        isNewUser = true;
      }

      // Check if user is already a team member
      const isAlreadyMember = await isTeamMember(teamId, user.id);
      if (isAlreadyMember) {
        return c.json(actionFailure(t`User is already a member of this team`), 400);
      }

      // Add user to team
      const result = await addTeamMember(teamId, user.id, { assignedByUserId: c.var.user.id, roleIds: reqJson.roleIds });
      await audit(c, {
        action: "grant_access",
        subsystem: "core.team_members",
        objectType: "core.team_member",
        objectId: user.id,
        after: {
          userId: user.id,
          teamId,
          ...(reqJson.roleIds ? { roleIds: reqJson.roleIds } : {}),
        },
        metadata: {
          invitedEmailHash: hashAuditIdentifier(reqJson.email),
          isNewUser,
        },
      });

      // If this is a new user or existing unverified user, send invitation email
      if (isNewUser || !user.emailVerified) {
        // Generate reset token for setting password
        const resetToken = generateSecureToken();

        // Store reset token in database with expiration (7 days for invitations)
        await db
          .update(users)
          .set({
            resetToken,
            resetTokenExpires: sql`CURRENT_TIMESTAMP + INTERVAL '7 days'`,
          })
          .where(eq(users.id, user.id));

        // Send invitation email in the inviter's language
        const emailT = await createServerT(c.get("language"));
        const resetLink = `${process.env.BASE_URL}/reset-password/${resetToken}`;
        const invitationEmail = await getEmailTemplate("team-invitation-email");
        const [inviter] = await db.select({ email: users.email }).from(users).where(eq(users.id, c.var.user.id)).limit(1);
        const emailProps = { firstName: null, teamName: team.name, resetPasswordLink: resetLink, invitedBy: inviter?.email ?? null, email: user.email, roles: roleNames, t: emailT };
        await sendEmail({
          to: user.email,
          subject: invitationEmail.subject(emailProps),
          email: invitationEmail.render(emailProps),
        });
      }

      return c.json(actionSuccess({
        teamMember: result[0],
        message: isNewUser ? t`Invitation sent successfully` : t`User added to team`
      }));
    } catch (error) {
      if (error instanceof RoleNotFoundError) {
        return c.json(actionFailure(t`Role not found`), 400);
      }
      if (error instanceof NotAuthorizedError) {
        return c.json({ ...actionFailure(error.message), code: "insufficient_permission" as const }, 403);
      }
      console.error(error);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _removeTeamMember = server.delete(
  "/auth/teams/:teamId/members/:userId",
  requireTeamAccess(),
  requirePermission("core.team.manage"),
  describeRoute({ responses: lastTeamManagerResponse }),
  zodValidator(
    "param",
    z.object({
      teamId: z.string(),
      userId: z.string(),
    })
  ),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const teamId = c.get("team").id;
      const userId = c.req.param("userId");
      await removeTeamMember(teamId, userId);
      await audit(c, {
        action: "revoke_access",
        subsystem: "core.team_members",
        objectType: "core.team_member",
        objectId: userId,
        before: {
          userId,
          teamId,
        },
      });
      return c.json(actionSuccess());
    } catch (error) {
      if (error instanceof LastTeamManagerError) {
        const { userId } = c.req.valid("param");
        await audit(c, {
          action: "revoke_access",
          subsystem: "core.team_members",
          outcome: "denied",
          objectType: "core.team_member",
          objectId: userId,
          reasonCode: "last_team_manager",
        });
        return c.json(lastTeamManagerFailure(t`Give another active member the Manage team permission first, so someone can still manage this team.`), 409);
      }

      return c.json(actionFailure(error as Error), 500);
    }
  }
);

export type TeamMembers =
  | typeof _getTeamMembers
  | typeof _addTeamMember
  | typeof _removeTeamMember;

export default server;
