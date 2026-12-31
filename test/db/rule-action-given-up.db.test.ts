import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Pool } from "pg";
import { connectTestDatabase, testDatabaseUrl } from "./notification-harness";

const { registerEventType } = await import("../../data/rules/events");
const { processRuleDeliveries } = await import("../../data/rules/deliveries");
const { addBackendEventListener, CORE_BACKEND_EVENTS, removeBackendEventListener } = await import("../../lib/backend-events");
type RuleActionGivenUpEvent = import("../../lib/backend-events").RuleActionGivenUpEvent;

const EVENT_TYPE = "test.given_up.v1";
let pool: Pool;
let answer: () => Response = () => new Response();
const reported: RuleActionGivenUpEvent[] = [];
const listener = (_event: string, context: RuleActionGivenUpEvent) => {
  reported.push(context);
};

/** A due delivery that was created `minute` minutes after the first one. */
async function addDelivery(id: string, minute: number, { attempts = 5, status = "pending" } = {}) {
  const createdAt = new Date(Date.UTC(2026, 0, 1, 12, minute));
  const payload = { id: `evt_${id}`, type: EVENT_TYPE, teamId: "team_rules", aggregateType: "test", aggregateId: "1", correlationId: null, idempotencyKey: id, createdAt: createdAt.toISOString(), payload: {} };
  await pool.query(
    `INSERT INTO rule_action_deliveries (id, rule_id, action_index, action_type, action_version, event_id, event_type, team_id, idempotency_key, payload, status, attempts, retry_at, created_at)
     VALUES ($1, 'rule_1', 0, 'webhook', 1, $2, $3, 'team_rules', $1, $4, $5, $6, now() - interval '1 minute', $7)`,
    [id, `evt_${id}`, EVENT_TYPE, JSON.stringify(payload), status, attempts, createdAt]
  );
}

describe.skipIf(!testDatabaseUrl)("a rule action that is given up", () => {
  const fetchMock = spyOn(globalThis, "fetch");

  beforeAll(async () => {
    pool = await connectTestDatabase();
    registerEventType({ type: EVENT_TYPE, webhook: { project: (event: unknown) => event } } as never);
    await pool.query("INSERT INTO teams (id, name) VALUES ('team_rules', 'Noordhaven Logistics')");
    await pool.query(
      `INSERT INTO rules (id, team_id, name, enabled, event_type, condition, actions, schema_version) VALUES ('rule_1', 'team_rules', 'ERP sync', true, $1, null, $2, 1)`,
      [EVENT_TYPE, JSON.stringify([{ type: "webhook", version: 1, config: { url: "https://example.com/hook" } }])]
    );
    addBackendEventListener(CORE_BACKEND_EVENTS.RULE_ACTION_GIVEN_UP, listener);
  });
  beforeEach(async () => {
    fetchMock.mockImplementation(Object.assign(async () => answer(), { preconnect: () => {} }) as typeof fetch);
    await pool.query("TRUNCATE rule_action_deliveries");
    reported.length = 0;
  });
  afterEach(() => fetchMock.mockReset());
  afterAll(async () => {
    fetchMock.mockRestore();
    removeBackendEventListener(CORE_BACKEND_EVENTS.RULE_ACTION_GIVEN_UP, listener);
    await pool?.end();
  });

  test("is reported when the last attempt fails, not while it is retried", async () => {
    answer = () => new Response(null, { status: 503 });
    await addDelivery("retried", 0, { attempts: 0 });
    await addDelivery("last", 1);
    expect(await processRuleDeliveries()).toBe(2);
    expect(reported).toMatchObject([{ actionIndex: 0, lastSucceededId: null, responseStatus: 503, rule: { id: "rule_1", name: "ERP sync" }, teamId: "team_rules" }]);
  });

  test("is reported without a status when there was no answer", async () => {
    answer = () => {
      throw new Error("The connection was refused");
    };
    await addDelivery("silent", 0);
    await processRuleDeliveries();
    expect(reported).toMatchObject([{ error: "The connection was refused", responseStatus: null }]);
  });

  test("names the last success before it, however late it is given up", async () => {
    answer = () => new Response(null, { status: 503 });
    await addDelivery("worked_1", 0, { status: "succeeded" });
    await addDelivery("failed_1", 1);
    await addDelivery("failed_2", 2);
    await addDelivery("worked_2", 3, { status: "succeeded" });
    await addDelivery("failed_3", 4);
    await processRuleDeliveries();
    expect(reported.map((event) => event.lastSucceededId).sort()).toEqual(["worked_1", "worked_1", "worked_2"]);
  });

  test("keeps its status when a listener fails, and does not stop the others", async () => {
    const failing = () => {
      throw new Error("The listener failed");
    };
    const log = spyOn(console, "error").mockImplementation(() => {});
    addBackendEventListener(CORE_BACKEND_EVENTS.RULE_ACTION_GIVEN_UP, failing);
    try {
      answer = () => new Response(null, { status: 410 });
      await addDelivery("first", 0);
      await addDelivery("second", 1);
      await processRuleDeliveries();
      const { rows } = await pool.query("SELECT status FROM rule_action_deliveries");
      expect(rows).toEqual([{ status: "giving_up" }, { status: "giving_up" }]);
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      removeBackendEventListener(CORE_BACKEND_EVENTS.RULE_ACTION_GIVEN_UP, failing);
      log.mockRestore();
    }
  });
});
