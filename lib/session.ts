import { type Context } from "@recommand/lib/api";
import {
  getSignedCookie,
  setSignedCookie,
  deleteCookie,
} from "@recommand/lib/api/cookie";
import { checkApiKey, getApiKey, type ApiKey } from "@core/data/api-keys";
import { verify, sign } from "./jwt";
import { addMilliseconds } from "date-fns";
import { db } from "@recommand/db";
import { authChallenges, sessions, teamMembers, users } from "@core/db/schema";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { Tx } from "@core/data/rules/db";
import { hasTwoFactor } from "@core/data/two-factor";
import type { RequestGrant } from "./oauth/bearer";
import { isClientAssertionKey } from "./oauth/client-assertion-key";
import { verifyOAuthAccessToken } from "./oauth/bearer";

const cookie = {
  name: "session",
  options: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax" as const,
    path: "/",
  },
  duration: 14 * 24 * 60 * 60 * 1000, // 14 days in milliseconds
};

// How stale a session's `lastSeenAt` may get, so most requests don't write it
const lastSeenInterval = 10 * 60 * 1_000;

type SessionUser = { id: string; isAdmin: boolean; language?: string };

/** How a session was signed in. */
export type SessionAuthMethod = NonNullable<(typeof sessions.$inferSelect)["authMethod"]>;

export const createSession = async (c: Context, user: SessionUser, authMethod: SessionAuthMethod) => {
  const now = new Date();
  const expires = addMilliseconds(now, cookie.duration);
  const [session] = await db
    .insert(sessions)
    .values({
      authMethod,
      expiresAt: expires,
      lastSeenAt: now,
      userAgent: c.req.header("User-Agent")?.slice(0, 512) ?? null,
      userId: user.id,
    })
    .returning({ id: sessions.id });

  await setSessionCookie(c, session.id, user, expires);
};

/** The stored session behind the current request's cookie, if it has one. */
type CurrentSession = { expiresAt: Date; id: string };

export const getCurrentSession = (c: Context): CurrentSession | null => {
  return c.get("session") ?? null;
};

/**
 * Signs the cookie of the current browser session again with fresh user data.
 * The session itself, and when it expires, stay the same.
 */
export const refreshSession = async (c: Context, user: SessionUser) => {
  const session = getCurrentSession(c);
  if (!session) {
    return;
  }

  await setSessionCookie(c, session.id, user, session.expiresAt);
};

const setSessionCookie = async (c: Context, sessionId: string, user: SessionUser, expires: Date) => {
  const token = await sign({
    sid: sessionId,
    userId: user.id,
    isAdmin: user.isAdmin,
    language: user.language ?? "en",
    expires,
  }, expires);

  await setSignedCookie(c, cookie.name, token, process.env.JWT_SECRET!, {
    ...cookie.options,
    expires,
  });
};

export type Session = {
  userId: string | null;
  isAdmin: boolean;
  language: string;
  apiKey: ApiKey | null;
  teamId: string | null;
  grant?: RequestGrant | null;
}
export type SessionVerificationExtension = (c: Context) => Promise<Session | null>;
export type AuthenticationMethod = "cookie" | "apiKey" | "extension" | "oauth";

type SessionVerificationOptions = {
  /**
   * Also accepts the browser session of a user who has no password or passkey yet, which the link in an
   * email started: only for what they need to choose how to log in. Everywhere else it doesn't count.
   */
  allowBeforeLoginChoice?: boolean;
  /** Limits the ways that count, for example to a browser session only. */
  allowedMethods?: AuthenticationMethod[];
};

export async function verifySession(
  c: Context,
  extensions: SessionVerificationExtension[] = [],
  { allowBeforeLoginChoice = false, allowedMethods }: SessionVerificationOptions = {}
): Promise<{
  userId: string | null;
  isAdmin: boolean;
  apiKey: ApiKey | null;
} | null> {

  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not set");
  }

  const verifyCookie: SessionVerificationExtension = (context) => verifySessionCookie(context, allowBeforeLoginChoice);
  const allMethods: Array<[SessionVerificationExtension, AuthenticationMethod]> = [
    [verifyCookie, "cookie"],
    [verifyJwtAuth, "apiKey"],
    [verifyBasicAuth, "apiKey"],
    ...extensions.map((extension) => [extension, "extension"] as [SessionVerificationExtension, AuthenticationMethod]),
    // After the existing methods, which it leaves as they are
    [verifyOAuthAccessToken, "oauth"],
  ];
  const verificationMethods = allMethods.filter(([, label]) => !allowedMethods || allowedMethods.includes(label));

  let authenticated: { result: Session; method: AuthenticationMethod } | null = null;

  for (const [method, label] of verificationMethods) {
    try {
      const methodResult = await method(c);
      if (methodResult) {
        authenticated = { result: methodResult, method: label };
        break; // Stop checking other extensions if one is successful
      }
    } catch (error) {
      console.error(`Error verifying session with method ${method.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!authenticated) return null;
  const { result, method: authenticationMethod } = authenticated;

  // A surviving key must not preserve access after its owner leaves the team.
  if (result.apiKey && !result.isAdmin) {
    const [membership] = await db.select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(
        eq(teamMembers.userId, result.apiKey.userId),
        eq(teamMembers.teamId, result.apiKey.teamId),
      ))
      .limit(1);
    if (!membership) return null;
  }

  c.set("authenticationMethod", authenticationMethod);

  // Add user to context
  c.set("user", {
    id: result.userId,
    isAdmin: result.isAdmin,
  });

  // Add language to context
  c.set("language", result.language ?? "en");

  // Add api key to context
  if (result.apiKey) {
    c.set("apiKey", {
      id: result.apiKey.id,
      isClientAssertion: isClientAssertionKey(result.apiKey),
      teamId: result.apiKey.teamId,
    });
  } else {
    c.set("apiKey", null);
  }

  // Add teamId to context
  if (result.teamId) {
    c.set("teamId", result.teamId);
  }

  c.set("grant", result.grant ?? null);

  return result;
}

/**
 * Ends every stored session of a user, except `except` when given, such as the
 * session that is changing the password. What still waits for the user's answer
 * ends too: a sign-in waiting for its second factor may have given the old
 * password, and a second factor being set up may have been started by someone else.
 */
export const revokeUserSessions = async (
  userId: string,
  { except, executor = db }: { except?: string | null; executor?: Tx | typeof db } = {}
) => {
  await executor
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(
      eq(sessions.userId, userId),
      isNull(sessions.revokedAt),
      except ? ne(sessions.id, except) : undefined,
    ));
  await executor.delete(authChallenges).where(eq(authChallenges.userId, userId));
};

/** The session that asked for a change ended before the change was made. */
export class SessionEndedError extends Error {
  constructor() {
    super("The session ended");
    this.name = "SessionEndedError";
  }
}

/**
 * Throws when a session has ended. A request passes authentication before its body is read, so by the time
 * it changes something its session may have been signed out. Without a session, for a cookie from before
 * they were stored, there's nothing to check.
 */
export const assertSessionActive = async (sessionId: string | null, executor: Tx): Promise<void> => {
  if (sessionId && !(await findActiveSession(sessionId, executor))) {
    throw new SessionEndedError();
  }
};

/** A user's sessions that are neither revoked nor expired, most recently used first. */
export const listUserSessions = async (userId: string) =>
  db
    .select({
      createdAt: sessions.createdAt,
      expiresAt: sessions.expiresAt,
      id: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      userAgent: sessions.userAgent,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    // A session from before `lastSeenAt` was recorded goes after the ones that have it
    .orderBy(sql`${sessions.lastSeenAt} DESC NULLS LAST`, desc(sessions.createdAt));

/** Ends one of a user's sessions. False when the user has no such active session. */
export const revokeUserSession = async (userId: string, sessionId: string): Promise<boolean> => {
  const revoked = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .returning({ id: sessions.id });

  return revoked.length > 0;
};

export async function deleteSession(c: Context) {
  const payload = await readSessionCookie(c);
  if (typeof payload?.sid === "string") {
    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, payload.sid), isNull(sessions.revokedAt)));
  }

  deleteCookie(c, cookie.name, cookie.options);
}

const readSessionCookie = async (c: Context) => {
  const sessionCookie = await getSignedCookie(
    c,
    process.env.JWT_SECRET!,
    cookie.name
  );

  if (!sessionCookie) {
    return null;
  }

  return verify(sessionCookie);
};

const findActiveSession = async (sessionId: string, executor: Tx | typeof db = db) => {
  const [session] = await executor
    .select({
      expiresAt: sessions.expiresAt,
      id: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      revokedAt: sessions.revokedAt,
      userId: sessions.userId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    return null;
  }

  return session;
};

async function verifySessionCookie(c: Context, allowBeforeLoginChoice: boolean): Promise<Session | null> {
  const session = await readSessionCookie(c);
  if (!session?.userId) {
    return null;
  }

  // A cookie signed before sessions were stored has no `sid`. It stays valid
  // until it expires, at most 14 days after it was signed.
  const storedSession = session.sid === undefined ? null : await findActiveSession(session.sid as string);
  if (session.sid !== undefined && storedSession?.userId !== session.userId) {
    return null;
  }

  const [user] = await db
    .select({ id: users.id, isAdmin: users.isAdmin, language: users.language, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, session.userId as string))
    .limit(1);
  if (!user) return null;

  if (!allowBeforeLoginChoice && !user.passwordHash && !(await hasTwoFactor(user.id))) {
    return null;
  }

  if (storedSession) {
    if (!storedSession.lastSeenAt || Date.now() - storedSession.lastSeenAt.getTime() >= lastSeenInterval) {
      // Only informs the sessions list, so a failed write doesn't sign the user out
      await db
        .update(sessions)
        .set({ lastSeenAt: new Date() })
        .where(eq(sessions.id, storedSession.id))
        .catch((error) => console.error("Failed to record when a session was last used", error));
    }

    c.set("session", { expiresAt: storedSession.expiresAt, id: storedSession.id } satisfies CurrentSession);
  }

  return {
    userId: user.id,
    isAdmin: user.isAdmin,
    language: user.language ?? "en",
    apiKey: null,
    teamId: null,
  };
}

async function verifyJwtAuth(c: Context): Promise<Session | null> {
  const authorizationHeader = c.req.header("Authorization")?.split(" ");
  const isAuthorizationHeaderValid = authorizationHeader && authorizationHeader.length === 2;
  if (!isAuthorizationHeaderValid) {
    return null;
  }

  const authorizationType = authorizationHeader[0];
  const encodedCredentials = authorizationHeader[1];

  if (!authorizationType.trim() || !encodedCredentials.trim()) {
    return null;
  }

  if (authorizationType !== "Bearer") {
    return null;
  }

  const jwtPayload = await verify(encodedCredentials);
  if (!jwtPayload?.sub || !jwtPayload.jti || !jwtPayload.teamId) {
    return null;
  }

  // Cross-check the JWT with the database to ensure it has not been revoked and is fully valid
  const apiKey = await getApiKey(jwtPayload.jti as string);
  if (!apiKey || !apiKey.expiresAt || apiKey.expiresAt <= new Date() || apiKey.type !== "jwt" || apiKey.teamId !== jwtPayload.teamId || apiKey.userId !== jwtPayload.sub) {
    return null;
  }

  let isAdmin = false;
  // Tokens issued for a team's signed assertion before they stopped carrying admin access can still say
  // so. They keep working in their own team.
  if (jwtPayload.isAdmin && !isClientAssertionKey(apiKey)) {
    // Double check with the database to ensure the user is an admin, as an extra security measure
    const user = await db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, jwtPayload.sub as string)).limit(1);
    if (user.length === 0 || !user[0].isAdmin) {
      return null;
    }
    isAdmin = user[0].isAdmin;
  }

  return {
    userId: jwtPayload.sub as string,
    isAdmin,
    language: "en",
    apiKey,
    teamId: apiKey.teamId,
  }

}

async function verifyBasicAuth(c: Context): Promise<Session | null> {
  const authorizationHeader = c.req.header("Authorization")?.split(" ");
  const isAuthorizationHeaderValid = authorizationHeader && authorizationHeader.length === 2;
  if (!isAuthorizationHeaderValid) {
    return null;
  }

  const authorizationType = authorizationHeader[0];
  const encodedCredentials = authorizationHeader[1];

  if (!authorizationType.trim() || !encodedCredentials.trim()) {
    return null;
  }

  if (authorizationType !== "Basic") {
    return null;
  }

  const credentials = Buffer.from(encodedCredentials, "base64").toString("utf-8");
  const [apiKeyId, secret] = credentials.split(":");
  const apiKey = await checkApiKey(apiKeyId, secret);
  if (!apiKey) {
    return null;
  }

  // A Basic key without an expiry date doesn't expire
  if (apiKey.apiKey.expiresAt && apiKey.apiKey.expiresAt <= new Date()) {
    return null;
  }

  return {
    userId: apiKey.user.id,
    isAdmin: apiKey.user.isAdmin,
    language: "en",
    apiKey: apiKey.apiKey,
    teamId: apiKey.apiKey.teamId
  };
}
