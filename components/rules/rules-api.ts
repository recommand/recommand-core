import { appFetch } from "@recommand/lib/client";

export async function requestJson(path: string, init?: RequestInit) {
  const response = await appFetch(`/api/core${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  return (await response.json()) as any;
}
