import { beforeEach, describe, expect, mock, test } from "bun:test";
import bcrypt from "bcrypt";
import { Hono } from "hono";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { holdRequest } from "../hold-request";
import { createSoftwarePasskey } from "../software-passkey";
import { pool, useTestDatabase } from "./harness";

const ORIGIN = "https://recommand.example.com";
process.env.JWT_SECRET = "passwordless-test-only-signing-key";
process.env.BASE_URL = ORIGIN;
const emails: { subject: string; to: string }[] = [];
mock.module("@core/lib/email", () => ({
  sendEmail: async (email: { subject: string; to: string }) => {
    emails.push(email);
  },
}));
const { default: core } = await import("../../index");
const { resetTwoFactor } = await import("../../data/two-factor");
const { sign } = await import("../../lib/jwt");

const app = new Hono<AuthenticatedUserContext>();
app.route("/", core);

const EMAIL = "new@example.com";
const PASSWORD = "correct horse battery staple";

useTestDatabase();
beforeEach(async () => {
  emails.length = 0;
  await pool.query("TRUNCATE users, teams, audit_events, rate_limit_buckets CASCADE");
  await pool.query("INSERT INTO users (id, email, password_hash, email_verified) VALUES ('member', 'member@example.com', $1, true)", [
    await bcrypt.hash(PASSWORD, 4),
  ]);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member')");
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'core.team.manage'), ('member', 'one', 'core.members.manage')");
});

type Answer = { body: any; cookie: string | null; status: number };
const request = async (method: string, path: string, { body, cookie }: { body?: unknown; cookie?: string | null } = {}): Promise<Answer> => {
  const response = await app.request(path, {
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { Cookie: cookie } : {}) },
    method,
  });

  return { body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] ?? null, status: response.status };
};
const post = (path: string, body: unknown, cookie?: string | null) => request("POST", path, { body, cookie });
const me = async (cookie: string | null) => (await request("GET", "/auth/me", { cookie })).body.data;
const isSignedIn = async (cookie: string | null) => (await request("GET", "/auth/me", { cookie })).status === 200;
const findUser = async (email = EMAIL) => (await pool.query("SELECT * FROM users WHERE email = $1", [email])).rows[0];
const authMethods = async () => (await pool.query("SELECT auth_method FROM sessions ORDER BY created_at, id")).rows.map((row) => row.auth_method);

const signCookie = async (value: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(process.env.JWT_SECRET), { hash: "SHA-256", name: "HMAC" }, false, ["sign"]);

  return `${value}.${Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))).toString("base64")}`;
};

const signUp = async (email = EMAIL) => {
  expect((await post("/auth/signup", { email })).status).toBe(200);
  const { email_verification_token: token, id } = await findUser(email);
  const { cookie, status } = await post("/auth/confirm-email", { token });
  expect(status).toBe(200);

  return { cookie: cookie!, id: id as string };
};

const addPasskey = async (cookie: string, userId: string, confirmation: unknown = null) => {
  const setup = await post("/account/passkeys/setup", { confirmation }, cookie);
  expect(setup.status).toBe(200);
  const { challenge } = setup.body.options;
  const passkey = createSoftwarePasskey({ origin: ORIGIN, userId });
  const added = await post("/account/passkeys", { challenge, credential: passkey.create(challenge), name: "Laptop" }, cookie);
  expect(added.status).toBe(200);

  return { passkey, recoveryCodes: added.body.recoveryCodes as string[] | null };
};
type Passkey = Awaited<ReturnType<typeof addPasskey>>["passkey"];

const confirmWith = async (passkey: Passkey, cookie: string) => {
  const { challenge } = (await post("/account/confirmation/passkey", {}, cookie)).body.options;

  return { passkey: { challenge, credential: passkey.get(challenge) } };
};

const logInWith = async (passkey: Passkey) => {
  const { challenge } = (await post("/auth/passkey/options", {})).body.options;

  return post("/auth/passkey", { challenge, credential: passkey.get(challenge) });
};

const requestReset = async (email = EMAIL) => {
  expect((await post("/auth/request-password-reset", { email })).status).toBe(200);

  return (await findUser(email)).reset_token as string;
};

describe("signing up with someone else's address", () => {
  const logIn = async (password: string) => (await post("/auth/login", { email: EMAIL, password })).status;

  test("a password sent along is ignored", async () => {
    expect((await post("/auth/signup", { email: EMAIL, password: PASSWORD })).status).toBe(200);
    expect((await findUser()).password_hash).toBeNull();
    const { cookie } = await post("/auth/confirm-email", { token: (await findUser()).email_verification_token });
    expect(await me(cookie)).toMatchObject({ hasPassword: false, twoFactorEnabled: false });
    expect(await logIn(PASSWORD)).toBe(401);
  });

  test("a password from before signing up stopped asking for one ends when the owner confirms the address", async () => {
    await post("/auth/signup", { email: EMAIL });
    await pool.query("UPDATE users SET password_hash = $1 WHERE email = $2", [await bcrypt.hash("a stranger's password", 4), EMAIL]);
    const { cookie } = await post("/auth/confirm-email", { token: (await findUser()).email_verification_token });
    expect(await logIn("a stranger's password")).toBe(401);
    expect((await post("/account/password", { confirmation: null, newPassword: PASSWORD }, cookie)).status).toBe(200);
    expect(await logIn("a stranger's password")).toBe(401);
    expect(await logIn(PASSWORD)).toBe(200);
  });

  test("a confirmation link opened twice at once signs in once", async () => {
    await post("/auth/signup", { email: EMAIL });
    const { email_verification_token: token } = await findUser();
    const answers = await Promise.all([1, 2, 3].map(() => post("/auth/confirm-email", { token })));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 400, 400]);
    expect((await me(answers.find(({ status }) => status === 200)!.cookie)).teams).toHaveLength(1);
  });
});

describe("signing up", () => {
  test("creates the passkey after the email address is confirmed, and logs in with it", async () => {
    const { cookie, id } = await signUp();
    expect((await findUser()).password_hash).toBeNull();
    const user = await me(cookie);
    expect(user).toMatchObject({ hasPassword: false, twoFactorEnabled: false });
    expect(user.teams).toHaveLength(1);

    emails.length = 0;
    const { passkey, recoveryCodes } = await addPasskey(cookie, id);
    expect(recoveryCodes).toHaveLength(10);
    expect(emails).toEqual([expect.objectContaining({ subject: "You log in with a passkey", to: EMAIL })]);
    expect(await me(cookie)).toMatchObject({ hasPassword: false, twoFactorEnabled: true });
    const answer = await logInWith(passkey);
    expect(answer.status).toBe(200);
    expect(await isSignedIn(answer.cookie)).toBe(true);
    expect(await authMethods()).toEqual(["email_confirmation", "passkey"]);
  });

  test("gives nobody a session or a passkey before that", async () => {
    const signup = await post("/auth/signup", { email: EMAIL });
    expect(signup.cookie).toBeNull();
    for (const password of ["", "null", PASSWORD]) {
      const { cookie, status } = await post("/auth/login", { email: EMAIL, password });
      expect([status, cookie]).toEqual([401, null]);
    }
    expect((await post("/account/passkeys/setup", { confirmation: null })).status).toBe(401);
  });

  test("can end with a password", async () => {
    const { cookie } = await signUp();
    emails.length = 0;
    expect((await post("/account/password", { confirmation: null, newPassword: "short" }, cookie)).status).toBe(400);
    expect((await post("/account/password", { confirmation: null, newPassword: PASSWORD }, cookie)).status).toBe(200);
    // The account had no way to log in before, so there's no change to warn about
    expect(emails).toEqual([]);
    expect(await me(cookie)).toMatchObject({ hasPassword: true, twoFactorEnabled: false });
    expect((await post("/auth/login", { email: EMAIL, password: PASSWORD })).body).toEqual({ success: true });
    // From here on it's changed with the password it has
    expect((await post("/account/password", { confirmation: null, newPassword: "another password" }, cookie)).status).toBe(400);
    expect((await post("/account/password", { confirmation: { password: PASSWORD }, newPassword: "another password" }, cookie)).status).toBe(409);
  });

  test("choosing a password ends a passkey setup that was started without confirmation", async () => {
    const { cookie, id } = await signUp();
    const { challenge } = (await post("/account/passkeys/setup", { confirmation: null }, cookie)).body.options;
    expect((await post("/account/password", { confirmation: null, newPassword: PASSWORD }, cookie)).status).toBe(200);
    const credential = createSoftwarePasskey({ origin: ORIGIN, userId: id }).create(challenge);
    expect((await post("/account/passkeys", { challenge, credential, name: "Laptop" }, cookie)).status).toBe(400);
  });

  test("an authenticator app can't be the only way to log in", async () => {
    const { cookie } = await signUp();
    expect((await post("/account/two-factor/totp/setup", { confirmation: null }, cookie)).status).toBe(401);
  });
});

describe("a session from an email link, before the user chooses how to log in", () => {
  // Every route, with the user's own team in its path
  const listRoutes = (teamId: string) =>
    [...new Set(core.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`))]
      // Ends the session the other routes are tried with
      .filter((route) => route !== "POST /auth/logout")
      // Last, since the other routes need the team
      .toSorted((a, b) => Number(a === "DELETE /auth/teams/:teamId") - Number(b === "DELETE /auth/teams/:teamId"))
      .map((route) => ({ method: route.split(" ")[0]!, path: route.split(" ")[1]!.replace(":teamId", teamId).replace(/:\w+/g, "unknown"), route }));
  const status = async (method: string, path: string, cookie?: string) =>
    (
      await app.request(path, {
        ...(method === "GET" ? {} : { body: "{}" }),
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        method,
      })
    ).status;
  // The routes that tell this session apart from no session at all
  const listOpenRoutes = async (cookie: string) => {
    const teamId = (await me(cookie)).teams[0].id;
    const open: string[] = [];
    for (const { method, path, route } of listRoutes(teamId)) {
      if ((await status(method, path)) === 401 && (await status(method, path, cookie)) !== 401) {
        open.push(route);
      }
    }

    return open.toSorted();
  };

  test("only opens what the choice takes, on every route", async () => {
    const { cookie } = await signUp();
    expect(await listOpenRoutes(cookie)).toEqual(["GET /auth/me", "POST /account/passkeys", "POST /account/passkeys/setup", "POST /account/password"]);
    expect((await post("/account/password", { confirmation: null, newPassword: PASSWORD }, cookie)).status).toBe(200);
    const open = await listOpenRoutes(cookie);
    expect(open).toContain("POST /:teamId/api-keys");
    expect(open).toContain("GET /oauth/authorize");
    expect(open.length).toBeGreaterThan(30);
  }, 30_000);

  test("can't make an API key, and can once the user has a password or a passkey", async () => {
    for (const [email, choose] of [
      ["password@example.com", (cookie: string) => post("/account/password", { confirmation: null, newPassword: PASSWORD }, cookie)],
      ["passkey@example.com", (cookie: string, id: string) => addPasskey(cookie, id)],
    ] as const) {
      const { cookie, id } = await signUp(email);
      const path = `/${(await me(cookie)).teams[0].id}/api-keys`;
      expect((await post(path, { name: "Key", type: "basic" }, cookie)).status).toBe(401);
      expect((await pool.query("SELECT id FROM api_keys WHERE user_id = $1", [id])).rows).toEqual([]);
      await choose(cookie, id);
      expect((await post(path, { name: "Key", type: "basic" }, cookie)).status).toBe(200);
    }
  });

  test("counts for as little after an invitation, or with a cookie from before sessions were stored", async () => {
    const { cookie: manager } = await post("/auth/login", { email: "member@example.com", password: PASSWORD });
    expect((await post("/auth/teams/one/members", { email: EMAIL }, manager)).status).toBe(200);
    const { id, reset_token: token } = await findUser();
    const { cookie } = await post("/auth/reset-password/log-in", { token });
    expect((await request("GET", "/one/api-keys", { cookie })).status).toBe(401);

    const expires = new Date(Date.now() + 3_600_000);
    const legacy = `session=${encodeURIComponent(await signCookie(await sign({ expires, isAdmin: false, language: "en", userId: id }, expires)))}`;
    expect((await request("GET", "/auth/me", { cookie: legacy })).status).toBe(200);
    expect((await request("GET", "/one/api-keys", { cookie: legacy })).status).toBe(401);
  });

  test("can be signed out", async () => {
    const { cookie } = await signUp();
    expect((await post("/auth/logout", {}, cookie)).status).toBe(200);
    expect(await isSignedIn(cookie)).toBe(false);
  });

  test("leaves the user's API keys working after support removed their last passkey", async () => {
    const { cookie, id } = await signUp();
    await addPasskey(cookie, id);
    const teamId = (await me(cookie)).teams[0].id;
    const { apiKey } = (await post(`/${teamId}/api-keys`, { name: "Key", type: "basic" }, cookie)).body;
    await resetTwoFactor(id);
    expect(await isSignedIn(cookie)).toBe(false);
    const headers = { Authorization: `Basic ${btoa(`${apiKey.id}:${apiKey.secret}`)}` };
    expect((await app.request(`/${teamId}/api-keys`, { headers })).status).toBe(200);
    // Their next session comes from a link again, and doesn't get further than the choice
    const { cookie: next } = await post("/auth/reset-password/log-in", { token: await requestReset() });
    expect((await request("GET", `/${teamId}/api-keys`, { cookie: next })).status).toBe(401);
  });
});

describe("a user without a password", () => {
  const signUpWithPasskey = async (email = EMAIL) => {
    const { cookie, id } = await signUp(email);

    return { cookie, id, ...(await addPasskey(cookie, id)) };
  };
  const methods = async (cookie: string) => (await request("GET", "/account/two-factor", { cookie })).body.confirmationMethods;
  const passkeyIds = async (cookie: string) => (await request("GET", "/account/two-factor", { cookie })).body.passkeys.map(({ id }: any) => id);

  test("confirms changes with their passkey or a code, and no longer without", async () => {
    const { cookie, id, passkey, recoveryCodes } = await signUpWithPasskey();
    expect(await methods(cookie)).toEqual(["passkey", "code"]);
    const setUp = (confirmation: unknown) => post("/account/passkeys/setup", { confirmation }, cookie);
    expect((await setUp(null)).status).toBe(400);
    expect((await setUp({ password: "null" })).status).toBe(400);
    expect((await setUp({ code: recoveryCodes![0] })).status).toBe(200);
    expect((await addPasskey(cookie, id, await confirmWith(passkey, cookie))).recoveryCodes).toBeNull();
  });

  test("a confirmation counts once, for its user, and only as a confirmation", async () => {
    const { cookie, passkey } = await signUpWithPasskey();
    const other = await signUpWithPasskey("other@example.com");
    const setUp = (confirmation: unknown, by = cookie) => post("/account/passkeys/setup", { confirmation }, by);

    const confirmation = await confirmWith(passkey, cookie);
    expect((await setUp(confirmation)).status).toBe(200);
    expect((await setUp(confirmation)).status).toBe(400);
    // Someone else's passkey, or their challenge
    expect((await setUp(await confirmWith(other.passkey, cookie))).status).toBe(400);
    expect((await setUp(await confirmWith(passkey, other.cookie))).status).toBe(400);
    // The challenge of a login, which anyone can ask for
    const { challenge } = (await post("/auth/passkey/options", {})).body.options;
    expect((await setUp({ passkey: { challenge, credential: passkey.get(challenge) } })).status).toBe(400);
    // And a confirmation doesn't log anyone in
    const { passkey: answer } = await confirmWith(passkey, cookie);
    expect((await post("/auth/passkey", answer)).status).toBe(401);
  });

  test("keeps their last passkey until they have a password", async () => {
    const { cookie, id, passkey } = await signUpWithPasskey();
    const [first] = await passkeyIds(cookie);
    const remove = async (passkeyId: string) => (await post(`/account/passkeys/${passkeyId}/remove`, { confirmation: await confirmWith(passkey, cookie) }, cookie)).status;
    expect(await remove(first)).toBe(409);
    expect((await logInWith(passkey)).status).toBe(200);

    await addPasskey(cookie, id, await confirmWith(passkey, cookie));
    const second = (await passkeyIds(cookie)).find((passkeyId: string) => passkeyId !== first);
    // Two at once can't leave them without
    const confirmations = [await confirmWith(passkey, cookie), await confirmWith(passkey, cookie)];
    const answers = await Promise.all([first, second].map((passkeyId, index) => post(`/account/passkeys/${passkeyId}/remove`, { confirmation: confirmations[index] }, cookie)));
    expect(answers.filter(({ status }) => status === 200).length).toBeLessThanOrEqual(1);
    expect((await passkeyIds(cookie)).length).toBeGreaterThanOrEqual(1);
  });

  test("can set a password, which then asks for a second factor, and can remove the passkey", async () => {
    const { cookie, passkey } = await signUpWithPasskey();
    const elsewhere = (await logInWith(passkey)).cookie;
    emails.length = 0;
    expect((await request("PUT", "/account/password", { body: { currentPassword: "", newPassword: PASSWORD }, cookie })).status).toBe(400);
    expect((await post("/account/password", { confirmation: await confirmWith(passkey, cookie), newPassword: PASSWORD }, cookie)).status).toBe(200);
    expect(emails).toEqual([expect.objectContaining({ subject: "Password set", to: EMAIL })]);
    expect(await isSignedIn(cookie)).toBe(true);
    expect(await isSignedIn(elsewhere)).toBe(false);
    expect(await methods(cookie)).toEqual(["password", "passkey", "code"]);
    expect((await post("/auth/login", { email: EMAIL, password: PASSWORD })).body.code).toBe("second_factor_required");
    const [id] = await passkeyIds(cookie);
    expect((await post(`/account/passkeys/${id}/remove`, { confirmation: { password: PASSWORD } }, cookie)).status).toBe(200);
    expect((await post("/auth/login", { email: EMAIL, password: PASSWORD })).body).toEqual({ success: true });
  });

  test("gets back in after losing the passkey with a password reset and a recovery code, not with their mailbox alone", async () => {
    const { recoveryCodes } = await signUpWithPasskey();
    const token = await requestReset();
    expect((await post("/auth/reset-password/link", { token })).body.isNewAccount).toBe(false);
    const refused = await post("/auth/reset-password/log-in", { token });
    expect([refused.status, refused.cookie]).toEqual([409, null]);
    expect((await post("/auth/reset-password", { password: PASSWORD, token })).status).toBe(200);
    const { body, cookie } = await post("/auth/login", { email: EMAIL, password: PASSWORD });
    expect(cookie).toBeNull();
    const { challenge } = body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(200);
  });

  test("starts over after support removed their passkeys", async () => {
    const { cookie, id } = await signUpWithPasskey();
    await resetTwoFactor(id);
    expect(await isSignedIn(cookie)).toBe(false);
    const token = await requestReset();
    const back = await post("/auth/reset-password/log-in", { token });
    expect(back.status).toBe(200);
    await addPasskey(back.cookie!, id);
  });
});

describe("changing the password", () => {
  test("emails the user, and only once it's changed", async () => {
    const cookie = (await post("/auth/login", { email: "member@example.com", password: PASSWORD })).cookie!;
    const change = (currentPassword: string) => request("PUT", "/account/password", { body: { currentPassword, newPassword: "another password" }, cookie });
    expect((await change("a wrong password")).status).toBe(400);
    expect(emails).toEqual([]);
    expect((await change(PASSWORD)).status).toBe(200);
    expect(emails).toEqual([expect.objectContaining({ subject: "Password changed", to: "member@example.com" })]);
  });
});

describe("removing the password", () => {
  const signIn = async () => (await post("/auth/login", { email: "member@example.com", password: PASSWORD })).cookie!;
  const remove = (confirmation: unknown, cookie: string) => post("/account/password/remove", { confirmation }, cookie);

  test("leaves the passkey to log in with, and ends other sessions and an open reset link", async () => {
    const cookie = await signIn();
    const { passkey, recoveryCodes } = await addPasskey(cookie, "member", { password: PASSWORD });
    const elsewhere = (await logInWith(passkey)).cookie;
    const token = await requestReset("member@example.com");
    emails.length = 0;
    expect((await remove(await confirmWith(passkey, cookie), cookie)).status).toBe(200);
    expect(emails).toEqual([expect.objectContaining({ subject: "Password removed", to: "member@example.com" })]);
    expect(await me(cookie)).toMatchObject({ hasPasskey: true, hasPassword: false, twoFactorEnabled: true });
    expect(await isSignedIn(elsewhere)).toBe(false);
    expect((await post("/auth/reset-password", { password: PASSWORD, token })).status).toBe(400);
    expect((await post("/auth/login", { email: "member@example.com", password: PASSWORD })).status).toBe(401);
    expect((await logInWith(passkey)).status).toBe(200);
    expect((await remove(await confirmWith(passkey, cookie), cookie)).status).toBe(409);

    // The way back in without the passkey
    const next = await requestReset("member@example.com");
    expect((await post("/auth/reset-password", { password: PASSWORD, token: next })).status).toBe(200);
    const { challenge } = (await post("/auth/login", { email: "member@example.com", password: PASSWORD })).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(200);
  });

  test("takes a passkey, not the password, a code or nothing", async () => {
    const cookie = await signIn();
    expect((await remove({ password: PASSWORD }, cookie)).status).toBe(400);
    expect((await post("/account/confirmation/passkey", {}, cookie)).status).toBe(409);
    const { recoveryCodes } = await addPasskey(cookie, "member", { password: PASSWORD });
    for (const confirmation of [{ password: PASSWORD }, { code: recoveryCodes![0] }, null]) {
      expect((await remove(confirmation, cookie)).status).toBe(400);
    }
    expect((await me(cookie)).hasPassword).toBe(true);
  });

  test("and setting one don't happen for a session that ended in the meantime", async () => {
    const cookie = await signIn();
    const { passkey } = await addPasskey(cookie, "member", { password: PASSWORD });
    const removal = await holdRequest(app, "POST", "/account/password/remove", { Cookie: cookie });
    const confirmation = await confirmWith(passkey, cookie);
    await pool.query("UPDATE sessions SET revoked_at = now()");
    expect((await removal({ confirmation })).status).toBe(401);
    expect((await findUser("member@example.com")).password_hash).not.toBeNull();

    const { cookie: started } = await signUp();
    const choice = await holdRequest(app, "POST", "/account/password", { Cookie: started });
    await pool.query("UPDATE sessions SET revoked_at = now()");
    expect((await choice({ confirmation: null, newPassword: PASSWORD })).status).toBe(401);
    expect((await findUser()).password_hash).toBeNull();
  });

  test("at the same time as the last passkey can't leave the user without both", async () => {
    const cookie = await signIn();
    const { passkey } = await addPasskey(cookie, "member", { password: PASSWORD });
    const [{ id }] = (await request("GET", "/account/two-factor", { cookie })).body.passkeys;
    const confirmation = await confirmWith(passkey, cookie);
    const answers = await Promise.all([
      remove(confirmation, cookie),
      post(`/account/passkeys/${id}/remove`, { confirmation: { password: PASSWORD } }, cookie),
    ]);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
    const user = await me(cookie);
    expect(user.hasPasskey || user.hasPassword).toBe(true);
  });
});

describe("the link of an invitation or a password reset", () => {
  const invite = async () => {
    const { cookie } = await post("/auth/login", { email: "member@example.com", password: PASSWORD });
    expect((await post("/auth/teams/one/members", { email: EMAIL }, cookie)).status).toBe(200);
    const { id, reset_token: token } = await findUser();

    return { id: id as string, token: token as string };
  };

  test("lets an invited user create a passkey instead of a password, once", async () => {
    const { id, token } = await invite();
    expect((await post("/auth/reset-password/link", { token })).body.isNewAccount).toBe(true);
    const { cookie, status } = await post("/auth/reset-password/log-in", { token });
    expect(status).toBe(200);
    expect(await me(cookie)).toMatchObject({ emailVerified: true, hasPassword: false, teams: [{ id: "one" }] });
    expect((await post("/auth/reset-password/log-in", { token })).status).toBe(400);
    expect((await post("/auth/reset-password", { password: PASSWORD, token })).status).toBe(400);
    const { passkey } = await addPasskey(cookie!, id);
    expect((await logInWith(passkey)).status).toBe(200);
  });

  test("still sets a password for an invited user", async () => {
    const { token } = await invite();
    expect((await post("/auth/reset-password", { password: PASSWORD, token })).status).toBe(200);
    const { body, cookie } = await post("/auth/login", { email: EMAIL, password: PASSWORD });
    expect(body).toEqual({ success: true });
    expect((await me(cookie)).teams).toHaveLength(1);
  });

  test("sets a password once, also for two requests at the same time", async () => {
    const token = await requestReset("member@example.com");
    const passwords = ["first new password", "second new password"];
    const answers = await Promise.all(passwords.map((password) => post("/auth/reset-password", { password, token })));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 400]);
    const logins = await Promise.all(passwords.map((password) => post("/auth/login", { email: "member@example.com", password })));
    expect(logins.map(({ status }) => status)).toEqual(answers.map(({ status }) => (status === 200 ? 200 : 401)));
  });

  test("sets no password when the link ends while the request is on its way", async () => {
    const { cookie, id } = await signUp();
    await addPasskey(cookie, id);
    const token = await requestReset();
    const client = await pool.connect();
    try {
      // Holds the request back where it writes, after it found the link valid
      await client.query("BEGIN");
      await client.query("UPDATE users SET reset_token = NULL WHERE email = $1", [EMAIL]);
      const answer = post("/auth/reset-password", { password: PASSWORD, token });
      const isWaiting = async () => (await pool.query("SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount! > 0;
      const deadline = Date.now() + 5_000;
      while (!(await isWaiting()) && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      expect(await isWaiting()).toBe(true);
      await client.query("COMMIT");
      expect((await answer).status).toBe(400);
    } finally {
      client.release();
    }
    expect((await findUser()).password_hash).toBeNull();
    expect(await isSignedIn(cookie)).toBe(true);
  });

  test("doesn't log in a user who has a password, or with a wrong or expired token", async () => {
    const token = await requestReset("member@example.com");
    expect((await post("/auth/reset-password/link", { token })).body.isNewAccount).toBe(false);
    expect((await post("/auth/reset-password/log-in", { token })).status).toBe(409);
    expect((await post("/auth/reset-password/link", { token: "wrong" })).body.isNewAccount).toBe(false);
    expect((await post("/auth/reset-password/log-in", { token: "wrong" })).status).toBe(400);
    const invited = await invite();
    await pool.query("UPDATE users SET reset_token_expires = now() - interval '1 minute'");
    expect((await post("/auth/reset-password/log-in", { token: invited.token })).status).toBe(400);
  });

  test("gets someone in who never finished signing up, with a team of their own", async () => {
    expect((await post("/auth/signup", { email: EMAIL })).status).toBe(200);
    const { cookie } = await post("/auth/reset-password/log-in", { token: await requestReset() });
    expect((await me(cookie)).teams).toHaveLength(1);

    expect((await post("/auth/signup", { email: "late@example.com" })).status).toBe(200);
    expect((await post("/auth/reset-password", { password: PASSWORD, token: await requestReset("late@example.com") })).status).toBe(200);
    const late = await post("/auth/login", { email: "late@example.com", password: PASSWORD });
    expect((await me(late.cookie)).teams).toHaveLength(1);
  });

  test("isn't given away by the user's own data", async () => {
    const { cookie } = await post("/auth/login", { email: "member@example.com", password: PASSWORD });
    const token = await requestReset("member@example.com");
    const { body } = await request("GET", "/auth/me", { cookie });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(Object.keys(body.data)).not.toContain("passwordHash");
    expect(Object.keys(body.data)).not.toContain("resetToken");
  });
});
