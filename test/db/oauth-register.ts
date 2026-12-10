import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { Hono } from "hono";
import { pool, useTestDatabase } from "./harness";

// The proxy in front of the app reports the client's address in this header
process.env.CLIENT_IP_HEADER = "x-client-ip";
const { default: oauthRegister } = await import("../../api/oauth/register");
const { default: oauthRevoke } = await import("../../api/oauth/revoke");
const { default: oauthToken } = await import("../../api/oauth/token");
const { rateLimit, rateLimitHeaderSchema, rateLimitPolicyHeaderSchema } = await import("../../lib/rate-limit");
const { getClientIp, getClientNetwork } = await import("../../lib/client-ip");

const app = new Hono();
app.route("/", oauthRegister);
app.route("/", oauthRevoke);
app.route("/", oauthToken);
app.get(
  "/limited",
  rateLimit(
    [
      { key: getClientNetwork, limit: 2, name: "test.ip", windowMs: 60_000 },
      { key: () => null, limit: 3, name: "test.all", published: false, windowMs: 60_000 },
    ],
    { error: "too_many_requests" }
  ),
  (c) => c.json({ ok: true })
);
app.get(
  "/limited-twice",
  rateLimit(
    [
      { key: getClientNetwork, limit: 5, name: "test.minute", windowMs: 60_000 },
      { key: getClientNetwork, limit: 50, name: "test.hour", windowMs: 3_600_000 },
    ],
    { error: "too_many_requests" }
  ),
  (c) => c.json({ ok: true })
);

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE oauth_clients, rate_limit_buckets, audit_events CASCADE");
  // Rate limits count per window of the clock, so a test that straddled the end of a minute or an hour
  // would count its requests in two windows. Half a minute and half an hour in, every request falls in one.
  setSystemTime(new Date("2026-12-10T12:30:30Z"));
});
afterEach(() => {
  setSystemTime();
});

const register = (body: unknown, ip = "203.0.113.10") => app.request("/oauth/register", {
  body: JSON.stringify(body),
  headers: { "Content-Type": "application/json", "X-Client-Ip": ip },
  method: "POST",
});

describe("registering a client", () => {
  test("stores it under an ID the server picks", async () => {
    const response = await register({
      client_id: "https://evil.example.com/client.json",
      client_name: "Example CLI",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: ["http://127.0.0.1/callback"],
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as any;
    expect(body).toMatchObject({
      client_name: "Example CLI",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: ["http://127.0.0.1/callback"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(body.client_id).toStartWith("dcr_");
    expect(body.client_secret).toBeUndefined();

    const { rows } = await pool.query("SELECT id, kind FROM oauth_clients");
    expect(rows).toEqual([{ id: body.client_id, kind: "dynamic" }]);
  });

  test("registers only the grant and response types it supports", async () => {
    const response = await register({
      grant_types: ["authorization_code", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      redirect_uris: ["https://app.example.com/callback"],
      response_types: ["code", "id_token"],
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ grant_types: ["authorization_code"], response_types: ["code"] });
    const { rows } = await pool.query("SELECT grant_types FROM oauth_clients");
    expect(rows).toEqual([{ grant_types: ["authorization_code"] }]);
  });

  test("refuses redirect URIs and authentication it doesn't support", async () => {
    const insecure = await register({ redirect_uris: ["http://app.example.com/callback"] });
    expect(insecure.status).toBe(400);
    expect(await insecure.json()).toMatchObject({ error: "invalid_redirect_uri" });

    const secret = await register({
      redirect_uris: ["https://app.example.com/callback"],
      token_endpoint_auth_method: "client_secret_basic",
    });
    expect(secret.status).toBe(400);
    expect(await secret.json()).toMatchObject({ error: "invalid_client_metadata" });

    const empty = await app.request("/oauth/register", { body: "not json", method: "POST" });
    expect(empty.status).toBe(400);
    expect((await pool.query("SELECT id FROM oauth_clients")).rows).toEqual([]);
  });
});

test("registration stops after 20 clients an hour from one address", async () => {
  const client = { redirect_uris: ["https://app.example.com/callback"] };
  const statuses = [];
  for (let attempt = 0; attempt < 21; attempt++) {
    statuses.push((await register(client)).status);
  }
  expect(statuses.filter((status) => status === 201)).toHaveLength(20);
  expect(statuses.at(-1)).toBe(429);
  expect((await register(client, "203.0.113.11")).status).toBe(201);
});

describe("rate limits", () => {
  const request = (ip: string) => app.request("/limited", { headers: { "X-Client-Ip": ip } });

  test("count per address first, and only what that allows for everyone together", async () => {
    expect((await request("203.0.113.1")).status).toBe(200);
    expect((await request("203.0.113.1")).status).toBe(200);
    const limited = await request("203.0.113.1");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);

    // The refused request didn't count for everyone, so one more address still gets through
    expect((await request("203.0.113.2")).status).toBe(200);
    expect((await request("203.0.113.3")).status).toBe(429);
  });

  test("tell the client its published limits, and what's left of them until the window ends", async () => {
    const first = await request("203.0.113.1");
    expect(first.headers.get("RateLimit-Policy")).toBe('"test.ip";q=2;w=60');
    expect(first.headers.get("RateLimit")).toMatch(/^"test\.ip";a=1;w=\d+$/);

    await request("203.0.113.1");
    const limited = await request("203.0.113.1");
    const reset = limited.headers.get("RateLimit")?.match(/^"test\.ip";a=0;w=(\d+)$/)?.[1] ?? null;
    expect(reset).toMatch(/^\d+$/);
    expect(limited.headers.get("Retry-After")).toBe(reset);
  });

  test("have the shape the API documentation gives them", async () => {
    const { headers } = await app.request("/limited-twice", { headers: { "X-Client-Ip": "203.0.113.4" } });
    const policy = headers.get("RateLimit-Policy");
    const left = headers.get("RateLimit");
    expect(policy).toBe('"test.minute";q=5;w=60, "test.hour";q=50;w=3600');
    expect([rateLimitPolicyHeaderSchema.safeParse(policy).success, rateLimitHeaderSchema.safeParse(left).success]).toEqual([true, true]);
  });

  test("count an IPv6 address by its /64 network", async () => {
    expect((await request("2001:db8:1:2::1")).status).toBe(200);
    expect((await request("2001:db8:1:2:ffff::9")).status).toBe(200);
    expect((await request("2001:db8:1:2::abcd")).status).toBe(429);
  });

  test("don't store the addresses they count", async () => {
    await request("203.0.113.1");
    const { rows } = await pool.query("SELECT key FROM rate_limit_buckets");
    expect(rows.some(({ key }) => key.includes("203.0.113.1"))).toBe(false);
  });
});

describe("the client's address", () => {
  const address = async (headers: Record<string, string>) => {
    const response = await new Hono().get("/", (c) => c.json({ ip: getClientIp(c) })).request("/", { headers });

    return ((await response.json()) as { ip: string | null }).ip;
  };

  test("comes only from the header the proxy is configured to set, as the proxy added it", async () => {
    expect(await address({ "X-Client-Ip": "203.0.113.5", "X-Forwarded-For": "198.51.100.7" })).toBe("203.0.113.5");
    expect(await address({ "X-Client-Ip": "198.51.100.7, 203.0.113.5" })).toBe("203.0.113.5");
    expect(await address({ "X-Forwarded-For": "198.51.100.7" })).toBeNull();
  });

  test("is the one Cloudflare reports only when the request came through Cloudflare", async () => {
    expect(await address({ "Cf-Connecting-Ip": "203.0.113.5", "X-Client-Ip": "162.158.1.1" })).toBe("203.0.113.5");
    expect(await address({ "Cf-Connecting-Ip": "2001:db8::5", "X-Client-Ip": "2a06:98c0::1" })).toBe("2001:db8::5");
    expect(await address({ "X-Client-Ip": "162.158.1.1" })).toBe("162.158.1.1");
    // A client that connects directly can't choose its address
    expect(await address({ "Cf-Connecting-Ip": "203.0.113.5", "X-Client-Ip": "198.51.100.7" })).toBe("198.51.100.7");
  });

  test("can't be spread over many addresses by a client that connects directly", async () => {
    const responses = await Promise.all(
      [1, 2, 3].map((host) => app.request("/limited", { headers: { "Cf-Connecting-Ip": `203.0.113.${host}`, "X-Client-Ip": "198.51.100.9" } }))
    );
    expect(responses.map(({ status }) => status).toSorted()).toEqual([200, 200, 429]);
  });

  test("ignores forwarding headers without a configured proxy", async () => {
    delete process.env.CLIENT_IP_HEADER;
    const ip = await address({ "X-Client-Ip": "203.0.113.5", "X-Forwarded-For": "198.51.100.7" });
    process.env.CLIENT_IP_HEADER = "x-client-ip";
    expect(ip).toBeNull();
  });
});

test("the token and revocation endpoints stop after 600 requests a minute from one address, with an answer that isn't stored", async () => {
  const send = (path: string) =>
    app.request(path, { body: new URLSearchParams({ client_id: "dcr_unknown" }), headers: { "X-Client-Ip": "203.0.113.20" }, method: "POST" });
  const answers = await Promise.all(["/oauth/token", "/oauth/revoke"].map(async (path) => {
    const responses = await Promise.all(Array.from({ length: 601 }, () => send(path)));
    const limited = responses.filter((response) => response.status === 429);

    return [limited.length, limited[0]?.headers.get("Cache-Control"), (await limited[0]?.json())?.error];
  }));
  expect(answers).toEqual([
    [1, "no-store", "too_many_requests"],
    [1, "no-store", "too_many_requests"],
  ]);
});

