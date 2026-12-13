import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { downloadTextFile } from "@core/lib/s3";

// A download stops when the caller's signal aborts, and says why: a caller that gave up is told so, rather
// than being told the download timed out.

const realFetch = globalThis.fetch;
const environment = {
  S3FS_ACCESS_KEY_ID: "key",
  S3FS_SECRET_ACCESS_KEY: "secret",
  S3FS_ENDPOINT: "https://storage.invalid",
  S3FS_BUCKET: "bucket",
};
const previous: Record<string, string | undefined> = {};

/** A download that only ends when its signal aborts, as fetch does. */
const hangingUntilAborted = (async (_url: string, init?: RequestInit) =>
  new Promise<never>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
  })) as unknown as typeof fetch;

beforeAll(() => {
  for (const [name, value] of Object.entries(environment)) {
    previous[name] = process.env[name];
    process.env[name] ??= value;
  }
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

describe("a download from S3", () => {
  it("stops with the caller's reason when the caller's signal aborts", async () => {
    globalThis.fetch = hangingUntilAborted;
    const caller = new AbortController();
    const reason = new Error("the client has gone");

    const download = downloadTextFile("some/key", { timeoutMs: 60_000, signal: caller.signal });
    caller.abort(reason);

    await expect(download).rejects.toBe(reason);
  });

  it("doesn't start when the caller's signal has already aborted", async () => {
    let fetched = false;
    globalThis.fetch = (async () => {
      fetched = true;
      return new Response("body");
    }) as unknown as typeof fetch;
    const reason = new Error("the client has gone");

    await expect(downloadTextFile("some/key", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(fetched).toBe(false);
  });

  it("still reports a timeout as one when a signal is passed", async () => {
    globalThis.fetch = hangingUntilAborted;

    await expect(downloadTextFile("some/key", { timeoutMs: 10, signal: new AbortController().signal })).rejects.toThrow(
      "Download some/key timed out after 10ms"
    );
  });
});
