/**
 * The URL parameters a table remembers between visits, such as its filters and
 * the tab it is on: each parameter with the values it had, as the URL keeps
 * them. A parameter without a value is left out.
 */
export type RememberedParams = Record<string, string[]>;

/** The teams a table remembers parameters for; the least recently used one makes way. */
export const MAX_REMEMBERED_SCOPES = 20;

/** Stored as `[scope, params]` pairs, the most recently used last. */
type StoredEntries = [string, RememberedParams][];

export function rememberedParamsKey(tableId: string) {
  return `datatable-${tableId}-filters`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The well-formed entries of a stored value, and none for anything else. */
function readEntries(storage: Storage, key: string): StoredEntries {
  const raw = storage.getItem(key);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is [string, RememberedParams] =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isRecord(entry[1]),
  );
}

/**
 * The parameters last remembered for a table in a scope, such as a team. Only
 * the parameters in `ids` count, so one the table no longer keeps is dropped,
 * and so is any value that is not a non-empty string. Whether a value still
 * means something, such as a status the list still offers, is for the page to
 * decide. Anything malformed reads as nothing remembered.
 */
export function readRememberedParams(
  storage: Storage | null,
  tableId: string,
  scope: string,
  ids: readonly string[],
): RememberedParams {
  if (!storage) return {};
  try {
    const entry = readEntries(storage, rememberedParamsKey(tableId)).find(
      ([entryScope]) => entryScope === scope,
    );
    if (!entry) return {};
    const stored = entry[1];
    const remembered: RememberedParams = {};
    for (const id of ids) {
      if (!Object.hasOwn(stored, id)) continue;
      const values = stored[id];
      if (!Array.isArray(values)) continue;
      const kept = values.filter(
        (value): value is string => typeof value === 'string' && value !== '',
      );
      if (kept.length > 0) remembered[id] = kept;
    }
    return remembered;
  } catch {
    return {};
  }
}

/**
 * Remembers a table's parameters in a scope, replacing what was remembered
 * there. Without any parameters, nothing stays remembered for that scope, so a
 * table whose filters were cleared starts without them next time.
 */
export function writeRememberedParams(
  storage: Storage | null,
  tableId: string,
  scope: string,
  params: RememberedParams,
) {
  if (!storage) return;
  try {
    const key = rememberedParamsKey(tableId);
    const entries = readEntries(storage, key).filter(([entryScope]) => entryScope !== scope);
    if (Object.keys(params).length > 0) entries.push([scope, params]);
    const kept = entries.slice(-MAX_REMEMBERED_SCOPES);
    if (kept.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(kept));
  } catch {
    // Storage can be full or unavailable, such as in a private window
  }
}

/**
 * The parameters to put in the URL when a table opens: the remembered ones,
 * but only when the URL has none of its own. A link that carries any of them,
 * such as a shared filtered list, is followed as it is.
 */
export function paramsToRestore(
  current: RememberedParams,
  remembered: RememberedParams,
): RememberedParams | null {
  if (Object.keys(current).length > 0) return null;
  if (Object.keys(remembered).length === 0) return null;
  return remembered;
}

/** Replaces the remembered parameters in `params` with `remembered`. */
export function applyRememberedParams(
  params: URLSearchParams,
  ids: readonly string[],
  remembered: RememberedParams,
) {
  for (const id of ids) {
    params.delete(id);
    for (const value of remembered[id] ?? []) params.append(id, value);
  }
}
