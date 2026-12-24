import type { Hono } from "hono";

/** Sends a request that passes authentication and then waits for its body, until the returned function sends it. */
export const holdRequest = async (app: Pick<Hono<any>, "request">, method: string, path: string, headers: Record<string, string>) => {
  const reading = Promise.withResolvers<void>();
  const body = Promise.withResolvers<unknown>();
  const answer = app.request(path, {
    body: new ReadableStream(
      {
        pull: async (controller) => {
          reading.resolve();
          controller.enqueue(new TextEncoder().encode(JSON.stringify(await body.promise)));
          controller.close();
        },
      },
      { highWaterMark: 0 }
    ),
    headers: { ...headers, "Content-Type": "application/json" },
    method,
  });
  await reading.promise;

  return async (json: unknown) => {
    body.resolve(json);
    const response = await answer;

    return { body: (await response.json()) as any, status: response.status };
  };
};
