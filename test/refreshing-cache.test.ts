import { describe, expect, it } from "bun:test";
import { RefreshingCache } from "@core/lib/refreshing-cache";

const setup = () => {
  let now = 0;
  const cache = new RefreshingCache<number>({ freshMs: 60_000, staleMs: 300_000, retryMs: 60_000, maxEntries: 2, now: () => now });
  let calls = 0;
  let release: (value: number) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const compute = () => {
    calls++;
    return new Promise<number>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
  };
  return {
    cache,
    compute,
    calls: () => calls,
    release: (value: number) => release(value),
    fail: (error: Error) => fail(error),
    at: (ms: number) => {
      now = ms;
    },
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("RefreshingCache", () => {
  it("makes callers wait for the first value, sharing one computation", async () => {
    const { cache, compute, calls, release } = setup();

    const first = cache.get("a", compute);
    const second = cache.get("a", compute);
    release(1);

    expect(await first).toEqual({ value: 1, computedAt: new Date(0), updating: false });
    expect((await second).value).toBe(1);
    expect(calls()).toBe(1);
  });

  it("returns a fresh value without computing again", async () => {
    const { cache, compute, calls, release, at } = setup();
    const first = cache.get("a", compute);
    release(1);
    await first;

    at(59_999);
    expect(await cache.get("a", compute)).toEqual({ value: 1, computedAt: new Date(0), updating: false });
    expect(calls()).toBe(1);
  });

  it("returns a stale value at once, marked as updating, and the new one once it's computed", async () => {
    const { cache, compute, calls, release, at } = setup();
    const first = cache.get("a", compute);
    release(1);
    await first;

    at(60_000);
    expect(await cache.get("a", compute)).toEqual({ value: 1, computedAt: new Date(0), updating: true });
    expect(await cache.get("a", compute)).toMatchObject({ value: 1, updating: true });
    expect(calls()).toBe(2);

    at(61_000);
    release(2);
    await settle();
    expect(await cache.get("a", compute)).toEqual({ value: 2, computedAt: new Date(61_000), updating: false });
  });

  it("makes callers wait when the value is too old to show", async () => {
    const { cache, compute, release, at } = setup();
    const first = cache.get("a", compute);
    release(1);
    await first;

    at(300_000);
    const next = cache.get("a", compute);
    release(2);
    expect(await next).toEqual({ value: 2, computedAt: new Date(300_000), updating: false });
  });

  it("keeps the old value when a background computation fails, and tries again a minute later", async () => {
    const { cache, compute, calls, release, fail, at } = setup();
    const first = cache.get("a", compute);
    release(1);
    await first;
    const logged = console.error;
    console.error = () => {};

    at(60_000);
    await cache.get("a", compute);
    fail(new Error("database down"));
    await settle();
    console.error = logged;

    at(90_000);
    expect(await cache.get("a", compute)).toEqual({ value: 1, computedAt: new Date(0), updating: false });
    expect(calls()).toBe(2);

    at(120_000);
    expect(await cache.get("a", compute)).toMatchObject({ value: 1, updating: true });
    expect(calls()).toBe(3);
  });

  it("passes a failure on to a caller that waits for it", async () => {
    const { cache, compute, fail } = setup();
    const first = cache.get("a", compute);
    fail(new Error("database down"));

    await expect(first).rejects.toThrow("database down");
  });

  it("keeps at most maxEntries keys, dropping the oldest", async () => {
    const { cache, compute, calls, release } = setup();
    for (const key of ["a", "b", "c"]) {
      const value = cache.get(key, compute);
      release(1);
      await value;
    }
    expect(calls()).toBe(3);

    const again = cache.get("a", compute);
    release(1);
    await again;
    expect(calls()).toBe(4);
  });
});
