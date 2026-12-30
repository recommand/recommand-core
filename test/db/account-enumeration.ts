import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import bcrypt from "bcrypt";
import { Hono } from "hono";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "account-enumeration-test-only-signing-key";
process.env.BASE_URL = "https://recommand.example.com";
type Email = { email: unknown; subject: string; to: string };
let sendEmail = mock(async (_email: Email): Promise<void> => {});
mock.module("@core/lib/email", () => ({ sendEmail: (email: Email) => sendEmail(email) }));
const { default: core } = await import("../../index");

const app = new Hono();
app.route("/", core);

const PASSWORD = "correct horse battery staple";
const passwordHash = await bcrypt.hash(PASSWORD, 4);
const UNKNOWN = "unknown@example.com";
const VERIFIED = "verified@example.com";
const UNVERIFIED = "unverified@example.com";
const PASSWORDLESS = "passwordless@example.com";

useTestDatabase();
beforeEach(async () => {
  // Rate limits count per clock minute, so a test that ran into the next one would get a fresh limit
  setSystemTime(new Date());
  sendEmail = mock(async () => {});
  await pool.query("TRUNCATE users, teams, audit_events, rate_limit_buckets CASCADE");
  await pool.query(
    `INSERT INTO users (id, email, password_hash, email_verified, language) VALUES
      ('verified', $2, $1, true, 'nl'), ('unverified', $3, null, false, 'en'), ('passwordless', $4, null, true, 'en')`,
    [passwordHash, VERIFIED, UNVERIFIED, PASSWORDLESS],
  );
});
afterAll(() => {
  setSystemTime();
});

// Everything a client gets to see: the status, the headers and the body
const post = async (path: string, body: unknown) => {
  const response = await app.request(path, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });

  return { body: await response.json(), headers, status: response.status };
};
const signUp = (email: string) => post("/auth/signup", { email });
const findUser = async (email: string) => (await pool.query("SELECT * FROM users WHERE email = $1", [email])).rows[0];

describe("signing up", () => {
  test("answers the same for a free and a taken address", async () => {
    const free = await signUp(UNKNOWN);
    expect(free.status).toBe(200);
    expect(await signUp(VERIFIED)).toEqual(free);
    expect(await signUp(UNVERIFIED)).toEqual(free);
  });

  test("refuses a second try within a minute the same for a free and a taken address", async () => {
    await signUp(UNKNOWN);
    await signUp(VERIFIED);
    const free = await signUp(UNKNOWN);
    expect(free.status).toBe(429);
    expect(await signUp(VERIFIED.toUpperCase())).toEqual(free);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  test("tells the owner of a taken address, in their language, and leaves the account as it was", async () => {
    const before = await findUser(VERIFIED);
    await signUp("Verified@Example.com");
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ subject: expect.stringContaining("Je hebt al een"), to: VERIFIED });
    expect(await findUser(VERIFIED)).toEqual(before);
    const { rows } = await pool.query("SELECT outcome, reason_code FROM audit_events");
    expect(rows).toEqual([{ outcome: "denied", reason_code: "email_taken" }]);
  });

  test("answers the same when the mail service refuses the address", async () => {
    const free = await signUp(UNKNOWN);
    sendEmail = mock(async () => {
      throw new Error("Failed to send email");
    });
    expect(await signUp(VERIFIED)).toEqual(free);
    expect(await signUp("other@example.com")).toEqual(free);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  test("two at once for one address create one account", async () => {
    // Straight to `createUser`, since the rate limit stops the second signup
    const { createUser } = await import("../../data/users");
    const created = await Promise.all([createUser({ email: UNKNOWN }), createUser({ email: UNKNOWN })]);
    expect(created.filter(Boolean)).toHaveLength(1);
  });
});

test("logging in answers the same, after checking one hash, whatever is wrong", async () => {
  const compare = spyOn(bcrypt, "compare");
  try {
    const unknown = await post("/auth/login", { email: UNKNOWN, password: "wrong" });
    expect(unknown.status).toBe(401);
    for (const email of [VERIFIED, UNVERIFIED, PASSWORDLESS]) {
      const { body, status } = await post("/auth/login", { email, password: "wrong" });
      expect({ body, status }).toEqual({ body: unknown.body, status: unknown.status });
    }
    expect(compare).toHaveBeenCalledTimes(4);
  } finally {
    compare.mockRestore();
  }
  expect((await post("/auth/login", { email: VERIFIED, password: PASSWORD })).status).toBe(200);
});

test("resending the confirmation answers the same, and only emails an unverified account", async () => {
  const unknown = await post("/auth/resend-confirmation", { email: UNKNOWN });
  expect(unknown.status).toBe(200);
  expect(await post("/auth/resend-confirmation", { email: VERIFIED })).toEqual(unknown);
  expect(await post("/auth/resend-confirmation", { email: UNVERIFIED })).toEqual(unknown);
  expect(sendEmail.mock.calls.map(([{ to }]) => to)).toEqual([UNVERIFIED]);
});

test.each([
  ["/auth/resend-confirmation", UNVERIFIED],
  ["/auth/request-password-reset", VERIFIED],
])("%s doesn't wait on the mail service", async (path, email) => {
  sendEmail = mock(() => new Promise<never>(() => {}));
  const unknown = await post(path, { email: UNKNOWN });
  expect(unknown.status).toBe(200);
  expect(await post(path, { email })).toEqual(unknown);
  expect(sendEmail).toHaveBeenCalledTimes(1);
}, 5_000);
