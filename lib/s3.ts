import { S3Client } from "bun";
import "dotenv/config";

function getEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function isS3Enabled(): boolean {
  return process.env.S3FS_ENABLED === "true";
}

export function isTeamLogoEnabled(): boolean {
  return isS3Enabled() && process.env.S3FS_TEAM_LOGO_ENABLED === "true";
}

let _s3: S3Client | null = null;

function getS3(): S3Client {
  if (!_s3) {
    _s3 = new S3Client({
      accessKeyId: getEnv("S3FS_ACCESS_KEY_ID"),
      secretAccessKey: getEnv("S3FS_SECRET_ACCESS_KEY"),
      endpoint: getEnv("S3FS_ENDPOINT"),
      bucket: getEnv("S3FS_BUCKET"),
      region: process.env.S3FS_REGION,
    });
  }
  return _s3;
}

export async function uploadFile(
  key: string,
  data: string | Uint8Array | ArrayBuffer | Blob | Response,
  options?: { type?: string; contentDisposition?: string },
) {
  await getS3().write(key, data, options);
  return key;
}

export async function downloadFile(key: string) {
  return getS3().file(key);
}

export function presignUrl(
  key: string,
  options?: {
    expiresIn?: number;
    method?: "GET" | "PUT";
    type?: string;
    /**
     * For GET URLs, the Content-Disposition the storage host answers with
     * (sent as `response-content-disposition`). Lets a download carry a
     * readable filename instead of the object key. Needs Bun 1.3 or later;
     * older versions ignore it and sign the URL without it.
     */
    contentDisposition?: string;
  },
) {
  return getS3().presign(key, {
    expiresIn: options?.expiresIn ?? 60 * 60 * 24,
    method: options?.method,
    type: options?.type,
    contentDisposition: options?.contentDisposition,
  });
}

export type DownloadOptions = {
  timeoutMs?: number;
  /** Stops the download when it aborts, for example when the client that asked for the file has gone. The download then rejects with the signal's reason. */
  signal?: AbortSignal;
};

async function fetchFile(
  key: string,
  options?: DownloadOptions
) {
  options?.signal?.throwIfAborted();
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs;
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      presignUrl(key, { expiresIn: 60, method: "GET" }),
      {
        signal: options?.signal
          ? AbortSignal.any([controller.signal, options.signal])
          : controller.signal,
      }
    );

    if (!response.ok) {
      throw new Error(`Download ${key} failed with ${response.status}`);
    }

    return response;
  } catch (error) {
    if (options?.signal?.aborted) {
      throw options.signal.reason;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Download ${key} timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadTextFile(
  key: string,
  options?: DownloadOptions
) {
  return await (await fetchFile(key, options)).text();
}

export async function downloadBinaryFile(
  key: string,
  options?: DownloadOptions
) {
  return Buffer.from(await (await fetchFile(key, options)).arrayBuffer());
}

export async function deleteFile(key: string) {
  await getS3().delete(key);
}

export async function listFiles(prefix: string, options?: { maxKeys?: number }) {
  return getS3().list({ prefix, maxKeys: options?.maxKeys });
}

export async function fileExists(key: string) {
  return getS3().exists(key);
}
