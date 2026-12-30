import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import bcrypt from "bcrypt";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { holdRequest } from "../hold-request";
import { createSoftwarePasskey, type PasskeyAlgorithm } from "../software-passkey";
import { pool, useTestDatabase } from "./harness";

const ORIGIN = "https://recommand.example.com";
process.env.JWT_SECRET = "two-factor-test-only-signing-key";
process.env.BASE_URL = ORIGIN;
process.env.CLIENT_IP_HEADER = "x-client-ip";
const emails: { subject: string; to: string }[] = [];
mock.module("@core/lib/email", () => ({
  sendEmail: async (email: { subject: string; to: string }) => {
    emails.push(email);
  },
}));
const { default: account } = await import("../../api/account");
const { default: auth } = await import("../../api/auth");
const { default: login } = await import("../../api/login");
const { default: oauthAuthorize } = await import("../../api/oauth/authorize");
const { default: teamMembers } = await import("../../api/team-members");
const { default: twoFactor } = await import("../../api/two-factor");
const { AUTH_CHALLENGE_LIFETIMES } = await import("../../data/auth-challenges");
const { reencryptTotpSecrets } = await import("../../data/totp-authenticators");
const { resetTwoFactor } = await import("../../data/two-factor");
const { requireTeamAccess } = await import("../../lib/auth-middleware");
const { sign } = await import("../../lib/jwt");
const { CLIENT_ASSERTION_KEY_NAME } = await import("../../lib/oauth/client-assertion-key");
const { totpCode, totpStep } = await import("../../lib/totp");

const app = new Hono<AuthenticatedUserContext>();
app.route("/", account);
app.route("/", auth);
app.route("/", login);
app.route("/", twoFactor);
app.route("/", teamMembers);
app.route("/", oauthAuthorize);
app.get("/:teamId/data", requireTeamAccess(), (c) => c.json({ ok: true }));

const PASSWORD = "correct horse battery staple";
const passwordHash = await bcrypt.hash(PASSWORD, 4);

useTestDatabase();
beforeEach(async () => {
  emails.length = 0;
  await pool.query("TRUNCATE users, teams, oauth_clients, audit_events, rate_limit_buckets CASCADE");
  await pool.query(
    `INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES
      ('member', 'member@example.com', $1, false, true),
      ('other', 'other@example.com', $1, false, true),
      ('admin', 'admin@example.com', $1, true, true)`,
    [passwordHash]
  );
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member'), ('two', 'member'), ('one', 'other')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'core.team.manage'), ('member', 'one', 'core.members.read'), ('other', 'one', 'core.members.read')`);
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
const enterPassword = (user = "member") => post("/auth/login", { email: `${user}@example.com`, password: PASSWORD });
const isSignedIn = async (cookie: string | null) => (await request("GET", "/auth/me", { cookie })).status === 200;
const confirmation = { password: PASSWORD };

// The code of now, as if no login had used it yet
const freshCode = async (secret: string) => {
  await pool.query("UPDATE totp_authenticators SET last_used_step = 0");

  return totpCode(secret, totpStep());
};

const addTotp = async (cookie: string, name = "Phone") => {
  const setup = await post("/account/two-factor/totp/setup", { confirmation }, cookie);
  expect(setup.status).toBe(200);
  const { challenge, secret } = setup.body;
  const added = await post("/account/two-factor/totp", { challenge, code: totpCode(secret, totpStep()), name }, cookie);
  expect(added.status).toBe(200);

  return { recoveryCodes: added.body.recoveryCodes as string[] | null, secret: secret as string };
};

const addPasskey = async (cookie: string, userId = "member", algorithm?: PasskeyAlgorithm) => {
  const setup = await post("/account/passkeys/setup", { confirmation }, cookie);
  expect(setup.status).toBe(200);
  const { challenge } = setup.body.options;
  const passkey = createSoftwarePasskey({ algorithm, origin: ORIGIN, userId });
  const added = await post("/account/passkeys", { challenge, credential: passkey.create(challenge), name: "Laptop" }, cookie);
  expect(added.status).toBe(200);

  return { passkey, recoveryCodes: added.body.recoveryCodes as string[] | null };
};

const signIn = async (user = "member") => {
  const { body, cookie } = await enterPassword(user);
  expect(body).toEqual({ success: true });

  return cookie!;
};

const authMethods = async () => (await pool.query("SELECT auth_method FROM sessions ORDER BY created_at, id")).rows.map((row) => row.auth_method);
const audits = async (where = "true") => (await pool.query(`SELECT * FROM audit_events WHERE ${where}`)).rows;

describe("logging in without two-factor authentication", () => {
  test("needs only the password", async () => {
    const { body, cookie, status } = await enterPassword();
    expect(status).toBe(200);
    // As it was before there was a second factor
    expect(body).toEqual({ success: true });
    expect(await isSignedIn(cookie)).toBe(true);
    expect(await authMethods()).toEqual(["password"]);
    expect((await request("GET", "/auth/me", { cookie })).body.data.twoFactorEnabled).toBe(false);
  });
});

describe("setting up an authenticator app", () => {
  test("turns two-factor authentication on, with recovery codes, an email, and other sessions signed out", async () => {
    const elsewhere = await signIn();
    const cookie = await signIn();
    const { recoveryCodes, secret } = await addTotp(cookie);
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(await isSignedIn(cookie)).toBe(true);
    expect(await isSignedIn(elsewhere)).toBe(false);
    expect(emails).toEqual([expect.objectContaining({ subject: "Two-factor authentication is on", to: "member@example.com" })]);
    const { body } = await request("GET", "/account/two-factor", { cookie });
    expect(body).toMatchObject({ passkeys: [], recoveryCodesLeft: 10, totpAuthenticators: [{ name: "Phone" }] });
    expect((await request("GET", "/auth/me", { cookie })).body.data.twoFactorEnabled).toBe(true);
    // Neither the secret nor the codes are stored as they are
    const stored = JSON.stringify([(await pool.query("SELECT * FROM totp_authenticators")).rows, (await pool.query("SELECT * FROM recovery_codes")).rows, await audits()]);
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(recoveryCodes![0]!);
    expect(stored).not.toContain(recoveryCodes![0]!.replaceAll("-", ""));
  });

  test("a second one gives no new recovery codes, and sends an email too", async () => {
    const cookie = await signIn();
    await addTotp(cookie);
    expect((await addTotp(cookie, "Tablet")).recoveryCodes).toBeNull();
    expect(emails.map(({ subject }) => subject)).toEqual(["Two-factor authentication is on", "Authenticator app added"]);
  });

  test("stops at the maximum", async () => {
    const cookie = await signIn();
    for (let index = 0; index < 5; index += 1) {
      await addTotp(cookie, `App ${index}`);
    }
    const { challenge, secret } = (await post("/account/two-factor/totp/setup", { confirmation }, cookie)).body;
    expect((await post("/account/two-factor/totp", { challenge, code: totpCode(secret, totpStep()), name: "Six" }, cookie)).status).toBe(400);
  });

  test("needs the password, a right code, and the user's own setup", async () => {
    const cookie = await signIn();
    expect((await post("/account/two-factor/totp/setup", { confirmation: { password: "wrong" } }, cookie)).status).toBe(400);
    expect((await post("/account/two-factor/totp/setup", {}, cookie)).status).toBe(400);
    expect((await post("/account/two-factor/totp/setup", { confirmation })).status).toBe(401);

    const { challenge, secret } = (await post("/account/two-factor/totp/setup", { confirmation }, cookie)).body;
    const wrong = totpCode(secret, totpStep() + 100);
    expect((await post("/account/two-factor/totp", { challenge, code: wrong, name: "Phone" }, cookie)).status).toBe(400);
    const other = await signIn("other");
    const code = totpCode(secret, totpStep());
    expect((await post("/account/two-factor/totp", { challenge, code, name: "Phone" }, other)).status).toBe(400);
    expect((await post("/account/two-factor/totp", { challenge, code, name: "Phone" }, cookie)).status).toBe(200);
    // The setup is used up
    expect((await post("/account/two-factor/totp", { challenge, code, name: "Again" }, cookie)).status).toBe(400);
  });

  test("an API key can't do it", async () => {
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash) VALUES ('key_member', 'Key', 'member', 'one', 'basic', $1)`, [
      await bcrypt.hash("secret", 4),
    ]);
    const response = await app.request("/account/two-factor", { headers: { Authorization: `Basic ${btoa("key_member:secret")}` } });
    expect(response.status).toBe(403);
  });
});

describe("rotating the encryption keys", () => {
  const createKey = (kid: string) => ({ k: randomBytes(32).toString("base64url"), kid, kty: "oct" });
  const [first, second] = [createKey("first"), createKey("second")];
  const useKeys = (...keys: unknown[]) => {
    process.env.ENCRYPTION_KEYS = JSON.stringify({ keys });
  };
  const storedKeys = async () =>
    (await pool.query("SELECT secret_encrypted FROM totp_authenticators ORDER BY created_at")).rows.map(({ secret_encrypted: value }) =>
      value.includes(".") ? value.split(".")[0] : null
    );
  const logIn = async (secret: string, user = "member") => {
    const { challenge } = (await enterPassword(user)).body.twoFactor;

    return (await post("/auth/login/two-factor", { challenge, code: await freshCode(secret) })).status;
  };
  afterEach(() => {
    delete process.env.ENCRYPTION_KEYS;
  });

  test("a login encrypts the secret of that app with the new key, and a wrong code doesn't", async () => {
    useKeys(first);
    const { secret } = await addTotp(await signIn());
    const { secret: other } = await addTotp(await signIn("other"));
    expect(await storedKeys()).toEqual(["first", "first"]);
    useKeys(second, first);
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: totpCode(secret, totpStep() + 100) })).status).toBe(401);
    expect(await storedKeys()).toEqual(["first", "first"]);
    expect(await logIn(secret)).toBe(200);
    expect(await storedKeys()).toEqual(["second", "first"]);
    useKeys(second);
    expect(await logIn(secret)).toBe(200);
    expect(await logIn(other, "other")).toBe(401);
  });

  test("the rest is encrypted at once, also what was there before the keys were set, and what can't be read stays", async () => {
    const { secret } = await addTotp(await signIn());
    useKeys(first);
    const { secret: other } = await addTotp(await signIn("other"));
    expect(await storedKeys()).toEqual([null, "first"]);
    useKeys(second);
    expect(await reencryptTotpSecrets()).toEqual({ failed: 1, reencrypted: 1, total: 2 });
    expect(await storedKeys()).toEqual(["second", "first"]);
    useKeys(second, first);
    expect(await reencryptTotpSecrets()).toEqual({ failed: 0, reencrypted: 1, total: 2 });
    expect(await reencryptTotpSecrets()).toEqual({ failed: 0, reencrypted: 0, total: 2 });
    useKeys(second);
    expect([await logIn(secret), await logIn(other, "other")]).toEqual([200, 200]);
  });

  test("a setup started before it ends up with the new key", async () => {
    useKeys(first);
    const cookie = await signIn();
    const { challenge, secret } = (await post("/account/two-factor/totp/setup", { confirmation }, cookie)).body;
    useKeys(second, first);
    expect((await post("/account/two-factor/totp", { challenge, code: totpCode(secret, totpStep()), name: "Phone" }, cookie)).status).toBe(200);
    expect(await storedKeys()).toEqual(["second"]);
  });

  test("a setup whose key is gone has to start again", async () => {
    useKeys(first);
    const cookie = await signIn();
    const { challenge, secret } = (await post("/account/two-factor/totp/setup", { confirmation }, cookie)).body;
    useKeys(second);
    const answer = await post("/account/two-factor/totp", { challenge, code: totpCode(secret, totpStep()), name: "Phone" }, cookie);
    expect([answer.status, Object.values(answer.body.errors)]).toEqual([400, [["This took too long. Try again."]]]);
    expect(await storedKeys()).toEqual([]);
  });
});

describe("logging in with an authenticator app", () => {
  test("creates no session until the code is right, and takes each code once", async () => {
    const { secret } = await addTotp(await signIn());
    const { body, cookie, status } = await enterPassword();
    // A client that doesn't know this step sees a failed login rather than one without a session
    expect(status).toBe(401);
    expect(body).toMatchObject({ code: "second_factor_required", success: false });
    expect(cookie).toBeNull();
    expect(body.twoFactor).toMatchObject({ methods: ["totp", "recovery_code"], passkeyOptions: null });
    const { challenge } = body.twoFactor;

    const wrong = await post("/auth/login/two-factor", { challenge, code: totpCode(secret, totpStep() + 100) });
    expect([wrong.status, wrong.cookie]).toEqual([401, null]);

    const code = await freshCode(secret);
    const right = await post("/auth/login/two-factor", { challenge, code: `${code.slice(0, 3)} ${code.slice(3)}` });
    expect(right.status).toBe(200);
    expect(right.body.recoveryCodesLeft).toBeNull();
    expect(await isSignedIn(right.cookie)).toBe(true);
    expect(await authMethods()).toEqual(["password", "password_totp"]);

    // Neither the challenge nor the code works again
    expect((await post("/auth/login/two-factor", { challenge, code })).body.code).toBe("challenge_expired");
    const again = (await enterPassword()).body.twoFactor.challenge;
    expect((await post("/auth/login/two-factor", { challenge: again, code })).status).toBe(401);
  });

  test("gives the same code to only one of two logins at once", async () => {
    const { secret } = await addTotp(await signIn());
    const challenges = await Promise.all([enterPassword(), enterPassword()]);
    const code = await freshCode(secret);
    const answers = await Promise.all(challenges.map(({ body }) => post("/auth/login/two-factor", { challenge: body.twoFactor.challenge, code })));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 401]);
  });

  test("the challenge expires, and changing the password ends it", async () => {
    const { secret } = await addTotp(await signIn());
    const expired = (await enterPassword()).body.twoFactor.challenge;
    await pool.query("UPDATE auth_challenges SET expires_at = now() - interval '1 second'");
    const code = await freshCode(secret);
    expect((await post("/auth/login/two-factor", { challenge: expired, code })).body.code).toBe("challenge_expired");
    expect(AUTH_CHALLENGE_LIFETIMES.login).toBe(10 * 60 * 1_000);

    const pending = (await enterPassword()).body.twoFactor.challenge;
    await pool.query("UPDATE users SET reset_token = 'reset', reset_token_expires = now() + interval '1 hour' WHERE id = 'member'");
    expect((await post("/auth/reset-password", { password: "another password", token: "reset" })).status).toBe(200);
    expect((await post("/auth/login/two-factor", { challenge: pending, code })).body.code).toBe("challenge_expired");
    // A new password from the mailbox doesn't get past the second factor
    const { body, cookie } = await post("/auth/login", { email: "member@example.com", password: "another password" });
    expect(cookie).toBeNull();
    expect(body.twoFactor.methods).toContain("totp");
  });

  test("limits the attempts per user, over all their logins", async () => {
    const { secret } = await addTotp(await signIn());
    const statuses: number[] = [];
    for (let index = 0; index < 12; index += 1) {
      const { challenge } = (await enterPassword()).body.twoFactor;
      statuses.push((await post("/auth/login/two-factor", { challenge, code: "000000" })).status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: await freshCode(secret) })).status).toBe(429);
    expect((await audits("reason_code = 'invalid_second_factor'")).length).toBeGreaterThan(0);
  });
});

describe("logging in with wrong passwords", () => {
  const attempt = async (password: string, { email = "member@example.com", ip = "192.0.2.1" } = {}) => {
    const response = await app.request("/auth/login", {
      body: JSON.stringify({ email, password }),
      headers: { "Content-Type": "application/json", "x-client-ip": ip },
      method: "POST",
    });

    return { retryAfter: response.headers.get("retry-after"), status: response.status };
  };
  const guess = async (times: number, options?: { email?: string; ip?: string }) => {
    const statuses: number[] = [];
    for (let index = 0; index < times; index += 1) {
      statuses.push((await attempt("wrong", options)).status);
    }

    return statuses;
  };

  test("stops after 10 from one network, also for the right password, and only for that account and network", async () => {
    expect(await guess(11)).toEqual([...Array(10).fill(401), 429]);
    const refused = await attempt(PASSWORD);
    expect(refused.status).toBe(429);
    expect(Number(refused.retryAfter)).toBeGreaterThan(0);
    expect((await attempt(PASSWORD, { email: "Member@Example.com" })).status).toBe(429);
    expect((await attempt(PASSWORD, { ip: "198.51.100.1" })).status).toBe(200);
    expect((await attempt(PASSWORD, { email: "other@example.com" })).status).toBe(200);
  });

  test("a password reset lifts it", async () => {
    await guess(11);
    await pool.query("UPDATE users SET reset_token = 'reset', reset_token_expires = now() + interval '1 hour' WHERE id = 'member'");
    expect((await post("/auth/reset-password", { password: "another password", token: "reset" })).status).toBe(200);
    expect((await attempt("another password")).status).toBe(200);
    expect(await guess(11)).toEqual([...Array(10).fill(401), 429]);
  });

  test("doesn't count right ones, also with a second factor to come", async () => {
    for (let index = 0; index < 12; index += 1) {
      expect((await attempt(PASSWORD)).status).toBe(200);
    }
    await addTotp(await signIn());
    for (let index = 0; index < 12; index += 1) {
      expect((await attempt(PASSWORD)).status).toBe(401);
    }
    expect(await guess(11)).toEqual([...Array(10).fill(401), 429]);
  });

  test("attempts at the same time can't get past it together", async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => attempt("wrong")));
    expect(answers.filter(({ status }) => status === 401)).toHaveLength(10);
  });

  test("an unknown email address is limited the same way", async () => {
    expect(await guess(11, { email: "nobody@example.com" })).toEqual([...Array(10).fill(401), 429]);
  });

  test("stops an account from many networks, and a network over many accounts", async () => {
    const byNetwork = await Promise.all(Array.from({ length: 11 }, (_, index) => guess(10, { ip: `203.0.113.${index}` })));
    expect(byNetwork.flat().filter((status) => status === 401)).toHaveLength(100);
    expect((await attempt(PASSWORD, { ip: "198.51.100.9" })).status).toBe(429);

    const byAccount = await Promise.all(Array.from({ length: 11 }, (_, index) => guess(10, { email: `user${index}@example.com`, ip: "198.51.100.2" })));
    expect(byAccount.flat().filter((status) => status === 401)).toHaveLength(100);
    expect((await attempt(PASSWORD, { email: "other@example.com", ip: "198.51.100.2" })).status).toBe(429);
    expect((await attempt(PASSWORD, { email: "other@example.com", ip: "198.51.100.3" })).status).toBe(200);
  });
});

describe("the password", () => {
  test("can't be guessed without end by changing it", async () => {
    const cookie = await signIn();
    const guess = (currentPassword: string) => request("PUT", "/account/password", { body: { currentPassword, newPassword: "another password" }, cookie });
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) {
      statuses.push((await guess(`wrong ${index}`)).status);
    }
    expect(statuses).toEqual([...Array(10).fill(400), 429]);
    // Nor by confirming a change to the second factors, which counts towards the same limit
    expect((await guess(PASSWORD)).status).toBe(429);
    expect((await post("/account/two-factor/totp/setup", { confirmation }, cookie)).status).toBe(429);
  });
});

describe("recovery codes", () => {
  test("log in once each, however they're typed", async () => {
    const { recoveryCodes } = await addTotp(await signIn());
    const code = recoveryCodes![0]!;
    const { challenge } = (await enterPassword()).body.twoFactor;
    const answer = await post("/auth/login/two-factor", { challenge, code: ` ${code.toLowerCase().replaceAll("-", " ")} ` });
    expect(answer.status).toBe(200);
    expect(answer.body.recoveryCodesLeft).toBe(9);
    expect((await authMethods()).at(-1)).toBe("password_recovery_code");
    const again = (await enterPassword()).body.twoFactor.challenge;
    expect((await post("/auth/login/two-factor", { challenge: again, code })).status).toBe(401);
  });

  test("of another user don't work", async () => {
    const { recoveryCodes } = await addTotp(await signIn("other"));
    await addTotp(await signIn());
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(401);
    // Also not when the stored hashes are copied: they are salted with the user's ID
    await pool.query("INSERT INTO recovery_codes (user_id, code_hash) SELECT 'member', code_hash FROM recovery_codes WHERE user_id = 'other'");
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(401);
  });

  test("new ones replace the old ones", async () => {
    const cookie = await signIn();
    expect((await post("/account/two-factor/recovery-codes", { confirmation }, cookie)).status).toBe(409);
    const { recoveryCodes } = await addTotp(cookie);
    const { body } = await post("/account/two-factor/recovery-codes", { confirmation }, cookie);
    expect(body.recoveryCodes).toHaveLength(10);
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(401);
    expect((await post("/auth/login/two-factor", { challenge, code: body.recoveryCodes[0] })).status).toBe(200);
    expect(emails.map(({ subject }) => subject)).toEqual(["Two-factor authentication is on", "New recovery codes"]);
  });
});

describe("turning two-factor authentication off", () => {
  test("needs the password or a code, and ends the recovery codes", async () => {
    const cookie = await signIn();
    const { secret } = await addTotp(cookie);
    const [{ id }] = (await request("GET", "/account/two-factor", { cookie })).body.totpAuthenticators;
    const remove = (body: unknown, by = cookie) => post(`/account/two-factor/totp/${id}/remove`, body, by);
    expect((await remove({ confirmation: { password: "wrong" } })).status).toBe(400);
    expect((await remove({ confirmation: { code: "000000" } })).status).toBe(400);
    expect((await remove({ confirmation }, await signIn("other"))).status).toBe(404);
    expect((await remove({ confirmation: { code: await freshCode(secret) } })).status).toBe(200);
    expect(emails.map(({ subject }) => subject)).toEqual(["Two-factor authentication is on", "Two-factor authentication is off"]);
    expect((await pool.query("SELECT * FROM recovery_codes")).rows).toEqual([]);
    expect((await enterPassword()).body).toEqual({ success: true });
  });

  test("happens only with the last second factor", async () => {
    const cookie = await signIn();
    await addTotp(cookie);
    await addPasskey(cookie);
    const [{ id }] = (await request("GET", "/account/two-factor", { cookie })).body.totpAuthenticators;
    expect((await post(`/account/two-factor/totp/${id}/remove`, { confirmation }, cookie)).status).toBe(200);
    expect(emails.map(({ subject }) => subject)).toEqual(["Two-factor authentication is on", "Passkey added", "Authenticator app removed"]);
    expect((await enterPassword()).body.twoFactor.methods).toEqual(["passkey", "recovery_code"]);
  });

  test("removing a stolen factor ends the thief's session, pending login and unfinished passkey", async () => {
    const cookie = await signIn();
    const { secret } = await addTotp(cookie);
    const { passkey: stolen } = await addPasskey(cookie);
    const { challenge } = (await post("/auth/passkey/options", {})).body.options;
    const thief = (await post("/auth/passkey", { challenge, credential: stolen.get(challenge) })).cookie!;
    const { challenge: confirmChallenge } = (await post("/account/confirmation/passkey", {}, thief)).body.options;
    const setup = await post(
      "/account/passkeys/setup",
      { confirmation: { passkey: { challenge: confirmChallenge, credential: stolen.get(confirmChallenge) } } },
      thief
    );
    expect(setup.status).toBe(200);
    const pending = (await enterPassword()).body.twoFactor.challenge;

    const [{ id }] = (await request("GET", "/account/two-factor", { cookie })).body.passkeys;
    expect((await post(`/account/passkeys/${id}/remove`, { confirmation }, cookie)).status).toBe(200);
    expect(await isSignedIn(thief)).toBe(false);
    expect(await isSignedIn(cookie)).toBe(true);
    const own = createSoftwarePasskey({ origin: ORIGIN, userId: "member" }).create(setup.body.options.challenge);
    const finish = { challenge: setup.body.options.challenge, credential: own, name: "Mine" };
    expect((await post("/account/passkeys", finish, thief)).status).toBe(401);
    // Nor through another session
    expect((await post("/account/passkeys", finish, cookie)).status).toBe(400);
    expect((await post("/auth/login/two-factor", { challenge: pending, code: await freshCode(secret) })).body.code).toBe("challenge_expired");
    // The owner still logs in with the factor they have left
    const again = (await enterPassword()).body.twoFactor;
    expect(again.methods).toEqual(["totp", "recovery_code"]);
    expect((await post("/auth/login/two-factor", { challenge: again.challenge, code: await freshCode(secret) })).status).toBe(200);
  });

  test("a change the thief started before the removal doesn't go through after it", async () => {
    const cookie = await signIn();
    const { secret } = await addTotp(cookie);
    const { passkey: stolen } = await addPasskey(cookie);
    const { challenge } = (await post("/auth/passkey/options", {})).body.options;
    const thief = (await post("/auth/passkey", { challenge, credential: stolen.get(challenge) })).cookie!;
    const { passkeys: [passkey], totpAuthenticators: [totp] } = (await request("GET", "/account/two-factor", { cookie })).body;
    // All of them pass authentication, then wait
    const setUp = await holdRequest(app, "POST", "/account/passkeys/setup", { Cookie: thief });
    const add = await holdRequest(app, "POST", "/account/passkeys", { Cookie: thief });
    const setUpApp = await holdRequest(app, "POST", "/account/two-factor/totp/setup", { Cookie: thief });
    const addApp = await holdRequest(app, "POST", "/account/two-factor/totp", { Cookie: thief });
    const newCodes = await holdRequest(app, "POST", "/account/two-factor/recovery-codes", { Cookie: thief });
    const removeApp = await holdRequest(app, "POST", `/account/two-factor/totp/${totp.id}/remove`, { Cookie: thief });
    const changePassword = await holdRequest(app, "PUT", "/account/password", { Cookie: thief });
    const state = async () =>
      (await pool.query(`SELECT password_hash, (SELECT count(*)::int FROM passkeys) AS passkeys, (SELECT count(*)::int FROM totp_authenticators) AS apps,
        (SELECT json_agg(code_hash ORDER BY code_hash) FROM recovery_codes) AS codes FROM users WHERE id = 'member'`)).rows[0];

    expect((await post(`/account/passkeys/${passkey.id}/remove`, { confirmation }, cookie)).status).toBe(200);
    const after = await state();
    expect(after).toMatchObject({ apps: 1, passkeys: 0 });

    const passkeySetup = await setUp({ confirmation });
    const { challenge: late } = passkeySetup.body.options;
    const own = createSoftwarePasskey({ origin: ORIGIN, userId: "member" }).create(late);
    expect((await add({ challenge: late, credential: own, name: "Mine" })).status).toBe(401);
    const appSetup = (await setUpApp({ confirmation })).body;
    expect((await addApp({ challenge: appSetup.challenge, code: totpCode(appSetup.secret, totpStep()), name: "Mine" })).status).toBe(401);
    expect((await newCodes({ confirmation })).status).toBe(401);
    expect((await removeApp({ confirmation: { code: await freshCode(secret) } })).status).toBe(401);
    expect((await changePassword({ currentPassword: PASSWORD, newPassword: "the thief's password" })).status).toBe(401);
    expect(await state()).toEqual(after);
    // And the owner stays signed in
    expect(await isSignedIn(cookie)).toBe(true);
  });

  test("a removal that's refused ends nothing", async () => {
    const cookie = await signIn();
    await addTotp(cookie);
    const { challenge, methods } = (await enterPassword()).body.twoFactor;
    expect(methods).toContain("totp");
    expect((await post("/account/two-factor/totp/unknown/remove", { confirmation }, cookie)).status).toBe(404);
    expect((await pool.query("SELECT count(*)::int AS n FROM auth_challenges WHERE type = 'login'")).rows[0].n).toBe(1);
    expect(challenge).toBeString();
  });

  test("by support ends every session and pending login too", async () => {
    const cookie = await signIn();
    const { secret } = await addTotp(cookie);
    await addPasskey(cookie);
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect(await resetTwoFactor("member")).toEqual({ passkeyCount: 1, totpCount: 1 });
    expect(await isSignedIn(cookie)).toBe(false);
    expect((await post("/auth/login/two-factor", { challenge, code: totpCode(secret, totpStep()) })).body.code).toBe("challenge_expired");
    expect((await enterPassword()).body).toEqual({ success: true });
  });
});

describe("passkeys", () => {
  const start = async () => (await post("/auth/passkey/options", {})).body.options;

  test("log in without a password", async () => {
    const { passkey, recoveryCodes } = await addPasskey(await signIn());
    expect(recoveryCodes).toHaveLength(10);
    const options = await start();
    // Doesn't say which passkeys exist
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(options.userVerification).toBe("required");
    const answer = await post("/auth/passkey", { challenge: options.challenge, credential: passkey.get(options.challenge) });
    expect(answer.status).toBe(200);
    expect(await isSignedIn(answer.cookie)).toBe(true);
    expect((await authMethods()).at(-1)).toBe("passkey");
    // The same answer doesn't work twice
    expect((await post("/auth/passkey", { challenge: options.challenge, credential: passkey.get(options.challenge) })).body.code).toBe("challenge_expired");
  });

  test("can use a post-quantum algorithm, which is preferred", async () => {
    const cookie = await signIn();
    const { options } = (await post("/account/passkeys/setup", { confirmation }, cookie)).body;
    expect(options.pubKeyCredParams.map(({ alg }: { alg: number }) => alg)).toEqual([-48, -49, -50, -7, -8, -257]);
    for (const algorithm of ["ml-dsa-44", "ml-dsa-65", "ml-dsa-87"] as const) {
      const { passkey } = await addPasskey(cookie, "member", algorithm);
      const { challenge } = await start();
      const credential = passkey.get(challenge);
      const signature = `${credential.response.signature.startsWith("A") ? "B" : "A"}${credential.response.signature.slice(1)}`;
      const forged = { ...credential, response: { ...credential.response, signature } };
      expect((await post("/auth/passkey", { challenge, credential: forged })).status).toBe(401);
      expect((await post("/auth/passkey", { challenge, credential })).status).toBe(200);
    }
  });

  test("are the second factor after a password, where a recovery code works too", async () => {
    const { passkey, recoveryCodes } = await addPasskey(await signIn());
    const { twoFactor: pending } = (await enterPassword()).body;
    expect(pending.methods).toEqual(["passkey", "recovery_code"]);
    expect(pending.passkeyOptions).toMatchObject({ allowCredentials: [{ id: passkey.id }], challenge: pending.challenge });
    const answer = await post("/auth/login/two-factor/passkey", { challenge: pending.challenge, credential: passkey.get(pending.challenge) });
    expect(answer.status).toBe(200);
    expect((await authMethods()).at(-1)).toBe("password_passkey");
    const { challenge } = (await enterPassword()).body.twoFactor;
    expect((await post("/auth/login/two-factor", { challenge, code: recoveryCodes![0] })).status).toBe(200);
  });

  test("of another user don't finish a login", async () => {
    await addPasskey(await signIn());
    const { passkey } = await addPasskey(await signIn("other"), "other");
    const { challenge } = (await enterPassword()).body.twoFactor;
    const answer = await post("/auth/login/two-factor/passkey", { challenge, credential: passkey.get(challenge) });
    expect([answer.status, answer.cookie]).toEqual([401, null]);
  });

  test("a password login's challenge can't be used to log in with only a passkey, or the other way around", async () => {
    const { passkey } = await addPasskey(await signIn());
    const pending = (await enterPassword()).body.twoFactor.challenge;
    expect((await post("/auth/passkey", { challenge: pending, credential: passkey.get(pending) })).status).toBe(401);
    const { challenge } = await start();
    expect((await post("/auth/login/two-factor/passkey", { challenge, credential: passkey.get(challenge) })).status).toBe(401);
  });

  test("are refused from another site, without user verification, for another user, unknown, or copied", async () => {
    const { passkey } = await addPasskey(await signIn());
    const attempt = async (answer: (challenge: string) => unknown) => {
      const { challenge } = await start();

      return (await post("/auth/passkey", { challenge, credential: answer(challenge) })).status;
    };
    expect(await attempt((challenge) => passkey.get(challenge, { from: "https://evil.example.com" }))).toBe(401);
    expect(await attempt((challenge) => passkey.get(challenge, { userVerified: false }))).toBe(401);
    expect(await attempt((challenge) => passkey.get(challenge, { userHandle: "other" }))).toBe(401);
    expect(await attempt(() => passkey.get("AAAA"))).toBe(401);
    expect(await attempt((challenge) => createSoftwarePasskey({ origin: ORIGIN, userId: "member" }).get(challenge))).toBe(401);
    expect(await attempt((challenge) => passkey.get(challenge))).toBe(200);
    // A lower use counter than last time means that there are two of it
    passkey.rewind();
    expect(await attempt((challenge) => passkey.get(challenge))).toBe(401);
  });

  test("with the same use count log in only once, also at the same time", async () => {
    const { passkey } = await addPasskey(await signIn());
    const challenges = [(await start()).challenge, (await start()).challenge];
    const credentials = challenges.map((challenge) => {
      passkey.rewind();

      return passkey.get(challenge);
    });
    const answers = await Promise.all(challenges.map((challenge, index) => post("/auth/passkey", { challenge, credential: credentials[index] })));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 401]);
  });

  test("are registered only from this site, and with user verification", async () => {
    const cookie = await signIn();
    const register = async (options: { from?: string; userVerified?: boolean }) => {
      const { challenge } = (await post("/account/passkeys/setup", { confirmation }, cookie)).body.options;
      const credential = createSoftwarePasskey({ origin: ORIGIN, userId: "member" }).create(challenge, options);

      return (await post("/account/passkeys", { challenge, credential, name: "Laptop" }, cookie)).status;
    };
    expect(await register({ from: "https://evil.example.com" })).toBe(400);
    expect(await register({ userVerified: false })).toBe(400);
    expect(await register({})).toBe(200);
  });

  test("can be several, and one can't be added twice", async () => {
    const cookie = await signIn();
    const { passkey } = await addPasskey(cookie);
    await addPasskey(cookie);
    const { challenge, excludeCredentials } = (await post("/account/passkeys/setup", { confirmation }, cookie)).body.options;
    expect(excludeCredentials).toHaveLength(2);
    const again = await post("/account/passkeys", { challenge, credential: passkey.create(challenge), name: "Again" }, cookie);
    expect(again.status).toBe(400);
  });
});

describe("a team that requires two-factor authentication", () => {
  const requireIt = (cookie: string, requireTwoFactor = true) => request("PUT", "/auth/teams/one", { body: { requireTwoFactor }, cookie });

  test("can be set by who has it, and closes the team to members without it", async () => {
    const cookie = await signIn();
    expect((await requireIt(cookie)).status).toBe(400);
    await addTotp(cookie);
    expect((await requireIt(cookie)).status).toBe(200);
    expect((await request("GET", "/one/data", { cookie })).status).toBe(200);

    const other = await signIn("other");
    const refused = await request("GET", "/one/data", { cookie: other });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("two_factor_required");
    // The account stays open, to set it up in
    expect(await isSignedIn(other)).toBe(true);
    await addTotp(other);
    expect((await request("GET", "/one/data", { cookie: other })).status).toBe(200);
  });

  test("leaves the user's other teams and API keys alone", async () => {
    await pool.query("UPDATE teams SET require_two_factor = true WHERE id = 'one'");
    const cookie = await signIn();
    expect((await request("GET", "/one/data", { cookie })).status).toBe(403);
    expect((await request("GET", "/two/data", { cookie })).status).toBe(200);
    const useKey = async (owner: string) =>
      (await app.request("/one/data", { headers: { Authorization: `Basic ${btoa(`key_${owner}:secret`)}` } })).status;
    for (const owner of ["member", "admin"]) {
      await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash) VALUES ($1, 'Key', $2, 'one', 'basic', $3)`, [
        `key_${owner}`,
        owner,
        await bcrypt.hash("secret", 4),
      ]);
      expect(await useKey(owner)).toBe(200);
    }
    // Setting it up signs the user out elsewhere, but a key made before that stays
    await addTotp(cookie);
    expect(await useKey("member")).toBe(200);
  });

  test("applies to admins as to anyone else, member or not", async () => {
    const cookie = await signIn("admin");
    expect((await request("GET", "/one/data", { cookie })).status).toBe(200);
    // Without it they can't turn it on either
    expect((await requireIt(cookie)).status).toBe(400);

    await pool.query("UPDATE teams SET require_two_factor = true WHERE id = 'one'");
    const refused = await request("GET", "/one/data", { cookie });
    expect([refused.status, refused.body.code]).toEqual([403, "two_factor_required"]);
    expect((await requireIt(cookie, false)).status).toBe(403);
    expect((await request("GET", "/two/data", { cookie })).status).toBe(200);
    await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'admin')");
    expect((await request("GET", "/one/data", { cookie })).status).toBe(403);

    await addTotp(cookie);
    expect((await request("GET", "/one/data", { cookie })).status).toBe(200);
  });

  test("can only be changed by a browser session, not by a key that may manage the team", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");
    const expiresAt = new Date(Date.now() + 600_000);
    await pool.query(
      `INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash, expires_at) VALUES
        ('key_basic', 'Key', 'member', 'one', 'basic', $1, NULL),
        ('key_assertion', $2, 'member', 'one', 'jwt', '', $3)`,
      [await bcrypt.hash("secret", 4), CLIENT_ASSERTION_KEY_NAME, expiresAt]
    );
    await pool.query(`INSERT INTO principal_permissions (principal_type, principal_id, team_id, permission_id) VALUES
      ('api_key', 'key_basic', 'one', 'core.team.manage'), ('api_key', 'key_assertion', 'one', 'core.team.manage')`);
    const keys = [
      { Authorization: `Basic ${btoa("key_basic:secret")}` },
      { Authorization: `Bearer ${await sign({ jti: "key_assertion", sub: "member", teamId: "one" }, expiresAt)}` },
    ];
    const update = async (headers: Record<string, string>, body: unknown) =>
      (await app.request("/auth/teams/one", { body: JSON.stringify(body), headers: { ...headers, "Content-Type": "application/json" }, method: "PUT" })).status;
    const isRequired = async () => (await pool.query("SELECT require_two_factor FROM teams WHERE id = 'one'")).rows[0].require_two_factor;

    for (const headers of keys) {
      expect(await update(headers, { requireTwoFactor: true })).toBe(403);
      // The keys may manage the team otherwise
      expect(await update(headers, { name: "One", requireTwoFactor: false })).toBe(200);
    }
    expect(await isRequired()).toBe(false);

    const cookie = await signIn();
    await addTotp(cookie);
    expect((await requireIt(cookie)).status).toBe(200);
    for (const headers of keys) {
      expect(await update(headers, { requireTwoFactor: false })).toBe(403);
      expect(await update(headers, { requireTwoFactor: true })).toBe(200);
    }
    expect(await isRequired()).toBe(true);
  });

  test("tells its managers when it's turned off", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");
    const cookie = await signIn();
    await addTotp(cookie);
    emails.length = 0;
    expect((await requireIt(cookie)).status).toBe(200);
    expect(emails).toEqual([]);

    expect((await requireIt(cookie, false)).status).toBe(200);
    expect(emails.map(({ subject, to }) => [to, subject]).toSorted()).toEqual([
      ["member@example.com", "Two-factor authentication is no longer required"],
      ["other@example.com", "Two-factor authentication is no longer required"],
    ]);
  });

  test("shows only who manages it which members have it", async () => {
    const cookie = await signIn();
    await addTotp(cookie);
    const members = async (by: string) =>
      Object.fromEntries((await request("GET", "/auth/teams/one/members", { cookie: by })).body.members.map((member: any) => [member.userId, member.twoFactorEnabled]));
    expect(await members(cookie)).toEqual({ member: true, other: false });
    expect(await members(await signIn("other"))).toEqual({ member: null, other: null });
  });

  test("can't be connected to an app by a member without it", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'core.rules.read'), ('member', 'two', 'core.rules.read')");
    await pool.query(`INSERT INTO oauth_clients (id, kind, name, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
      ('dcr_app', 'dynamic', 'Example', '{authorization_code}', '{https://app.example.com/callback}', 'none')`);
    await pool.query("UPDATE teams SET require_two_factor = true WHERE id = 'one'");
    const parameters = {
      client_id: "dcr_app",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      redirect_uri: "https://app.example.com/callback",
      response_type: "code",
      scope: "core.rules.read",
    };
    const cookie = await signIn();
    const teams = async () =>
      (await request("GET", `/oauth/authorize?${new URLSearchParams(parameters)}`, { cookie })).body.consent.teams.toSorted((a: any, b: any) =>
        a.id.localeCompare(b.id)
      );
    expect(await teams()).toMatchObject([
      { id: "one", lacksTwoFactor: true, permissionIds: [] },
      { id: "two", lacksTwoFactor: false, permissionIds: ["core.rules.read"] },
    ]);
    expect((await post("/oauth/authorize", { parameters, teamIds: ["one"] }, cookie)).status).toBe(400);
    await addTotp(cookie);
    expect((await teams())[0]).toMatchObject({ lacksTwoFactor: false, permissionIds: ["core.rules.read"] });
    expect((await post("/oauth/authorize", { parameters, teamIds: ["one"] }, cookie)).status).toBe(200);
  });
});
