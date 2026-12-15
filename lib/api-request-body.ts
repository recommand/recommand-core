/** The most of a body that is kept, once secrets and attachments are taken out. */
export const MAX_KEPT_BODY_BYTES = 64 * 1024;
/** A body larger than this as sent is not read at all, unless the route already read it. */
export const MAX_READ_BODY_BYTES = 5 * 1024 * 1024;

export const REDACTED = "[redacted]";

// Fields whose value is a credential, wherever they are in the body
const SECRET_FIELD = /secret|password|passwd|token|api[-_]?key|authorization|credential|private[-_]?key|signature/i;
// A string this long that is all base64 is a file, such as an attachment
const MIN_FILE_LENGTH = 1_024;
const BASE64 = /^[A-Za-z0-9+/=\s]+$/;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

const isKeptType = (contentType: string | null) => {
  const type = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  return type === "" || type.endsWith("json") || type.endsWith("xml") || type.startsWith("text/");
};

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function clean(value: unknown, key?: string): unknown {
  if (key !== undefined && SECRET_FIELD.test(key) && value !== null && typeof value !== "object") {
    return REDACTED;
  }
  if (typeof value === "string" && value.length >= MIN_FILE_LENGTH && BASE64.test(value)) {
    return `[file of ${formatSize(Math.floor((value.replace(/\s/g, "").length * 3) / 4))} left out]`;
  }
  if (Array.isArray(value)) return value.map((item) => clean(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, clean(item, field)]));
  }
  return value;
}

// For a body that is not valid JSON: the values of secret fields that still read as `"field": "value"`
const SECRET_FIELD_IN_TEXT = new RegExp(`("(?:[^"\\\\]*(?:${SECRET_FIELD.source})[^"\\\\]*)"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi");

/**
 * What is kept of a request's body: its size as sent, and the body itself
 * when it is text, with the values of secret fields replaced by `[redacted]`
 * and files left out, and still no larger than `MAX_KEPT_BODY_BYTES`.
 */
export function keepRequestBody(text: string, contentType: string | null): { body: string | null; size: number } {
  const size = byteLength(text);
  if (size === 0 || !isKeptType(contentType)) return { body: null, size };

  let body: string;
  try {
    body = JSON.stringify(clean(JSON.parse(text)));
  } catch {
    // Not JSON, or JSON the client got wrong: kept as sent, but for the secrets that can still be found
    body = text.replace(SECRET_FIELD_IN_TEXT, `$1"${REDACTED}"`);
  }
  return { body: byteLength(body) <= MAX_KEPT_BODY_BYTES ? body : null, size };
}
