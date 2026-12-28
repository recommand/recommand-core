import { db } from "@recommand/db";
import bcrypt from "bcrypt";
import { verifySession } from "../lib/session";
import { users } from "../db/schema";
import { eq, getTableColumns } from "drizzle-orm";
import { isClientAssertionKey } from "../lib/oauth/client-assertion-key";
import type { Context } from "@recommand/lib/api";
import { teamMembers, teams } from "@core/db/schema";
import { createHash, randomBytes } from "node:crypto";

export type UserWithoutPassword = Omit<typeof users.$inferSelect, "passwordHash" | "resetToken" | "resetTokenExpires" | "emailVerificationToken" | "emailVerificationExpires">;

function normalizeEmail(email: string) {
  return email.toLowerCase().trim();
}

export const getUsers = async (): Promise<UserWithoutPassword[]> => {
  return await db.select({
    id: users.id,
    email: users.email,
    isAdmin: users.isAdmin,
    emailVerified: users.emailVerified,
    language: users.language,
    createdAt: users.createdAt,
    updatedAt: users.updatedAt,
  }).from(users);
};

export const getCurrentUser = async (c: Context) => {
  // Verify user's session. The choice of how to log in starts with this data, so it's there before it
  const session = await verifySession(c, [], { allowBeforeLoginChoice: true });
  // Fetch user data
  if (!session?.userId) {
    return null;
  }
  const userId = session.userId;
  // Never the secrets: with the token of a password reset, whoever holds a session or an API key could take over the account
  const { emailVerificationExpires, emailVerificationToken, passwordHash, resetToken, resetTokenExpires, ...rest } = getTableColumns(users);
  
  const data = await db
    .select({
      ...rest,
      teams: teams,
    })
    .from(users)
    .leftJoin(teamMembers, eq(users.id, teamMembers.userId))
    .leftJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(eq(users.id, userId));

  if (data.length === 0) {
    return null;
  }

  // Transform the data to group teams under the user
  // As the credential acts, which may not carry the user's admin access
  const user = { ...data[0], isAdmin: session.isAdmin };
  // A key issued for a team's signed assertion says nothing about the user's other teams
  const onlyTeamId = session.apiKey && isClientAssertionKey(session.apiKey) ? session.apiKey.teamId : null;
  const userTeams = data.map(row => row.teams).filter((team) => !!team && (!onlyTeamId || team.id === onlyTeamId));

  // If user is admin, fetch all teams and mark membership
  if (user.isAdmin) {
    const allTeams = await db.select().from(teams);
    const userTeamIds = new Set(userTeams.map(t => t!.id));

    const teamsWithMembership = allTeams.map(team => ({
      ...team,
      isMember: userTeamIds.has(team.id),
    }));

    return {
      ...user,
      teams: teamsWithMembership,
    } as UserWithoutPassword & { teams: (typeof teams.$inferSelect & { isMember: boolean })[] };
  }

  // Non-admin users: return only their teams
  const teamsWithMembership = userTeams.map(team => ({
    ...team,
    isMember: true,
  }));

  return {
    ...user,
    teams: teamsWithMembership,
  } as UserWithoutPassword & { teams: (typeof teams.$inferSelect & { isMember: boolean })[] };
};

/**
 * Creates a user without a password: they choose how to log in once their email address is confirmed.
 * Returns `null` when the email address is taken.
 */
export const createUser = async (userInfo: {
  email: string;
  language?: string;
}) => {
  const [user] = await db
    .insert(users)
    .values({
      email: normalizeEmail(userInfo.email),
      ...(userInfo.language && { language: userInfo.language }),
    })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id, isAdmin: users.isAdmin });

  return user ?? null;
};

export const createUserForInvitation = async (email: string) => {
  const normalizedEmail = normalizeEmail(email);
  // Check if user already exists
  const existingUsers = await db
    .select({
      id: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(eq(users.email, normalizedEmail));
  if (existingUsers.length > 0) {
    return existingUsers[0];
  }

  // Without a password: the invitation lets them choose one, or a passkey
  const [user] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      emailVerified: false,
    })
    .returning();

  return user;
};

/** An opaque value that changes whenever the user's password does, for code that has no business with the hash itself. */
export const findPasswordFingerprint = async (email: string): Promise<string | null> => {
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.email, normalizeEmail(email))).limit(1);

  return user?.passwordHash ? createHash("sha256").update(user.passwordHash).digest("base64url") : null;
};

export const hasPassword = async (userId: string): Promise<boolean> => {
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).limit(1);

  return !!user?.passwordHash;
};

export const isUserPassword = async (userId: string, password: string): Promise<boolean> => {
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).limit(1);

  return !!user?.passwordHash && bcrypt.compare(password, user.passwordHash);
};

// Compared against for an unknown email address and for a user without a password, so both take as long to
// refuse as a wrong password and the response time doesn't tell which accounts exist
const unusablePasswordHash = bcrypt.hash(randomBytes(32).toString("hex"), 10);

export const checkBasicAuth = async (username: string, password: string) => {
  const normalizedUsername = normalizeEmail(username);
  const user = await db
    .select({
      id: users.id,
      isAdmin: users.isAdmin,
      password: users.passwordHash,
      emailVerified: users.emailVerified,
      language: users.language,
    })
    .from(users)
    .where(eq(users.email, normalizedUsername));

  const passwordHash = user[0]?.password;
  const passwordMatch = (await bcrypt.compare(password, passwordHash ?? (await unusablePasswordHash))) && !!passwordHash;
  if (!passwordMatch) {
    return {
      user: null,
      passwordMatch: false,
      emailVerified: false,
    }
  }

  if (!user[0].emailVerified) {
    return {
      user: null,
      passwordMatch: true,
      emailVerified: false,
    }
  }

  return {
    user: user[0],
    passwordMatch: true,
    emailVerified: true,
  }
};