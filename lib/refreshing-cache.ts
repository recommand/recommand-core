export type Cached<T> = {
  value: T;
  computedAt: Date;
  /** Whether newer figures are being computed in the background. */
  updating: boolean;
};

type Entry<T> = {
  value?: T;
  computedAt?: number;
  pending?: Promise<void>;
  failedAt?: number;
};

export type RefreshingCacheOptions = {
  /** Values younger than this are returned as they are. */
  freshMs: number;
  /** Values younger than this, but no longer fresh, are returned and computed again in the background. */
  staleMs: number;
  /** After a background computation failed, how long to wait before trying again. */
  retryMs: number;
  maxEntries: number;
  now?: () => number;
};

/**
 * Keeps computed values per key, in this process. A fresh value is returned
 * as it is; a stale one is returned at once while a newer one is computed in
 * the background; without a value, or with one too old to show, the caller
 * waits for the computation. Callers asking for the same key at the same time
 * share one computation.
 */
export class RefreshingCache<T> {
  private entries = new Map<string, Entry<T>>();
  private readonly now: () => number;

  constructor(private readonly options: RefreshingCacheOptions) {
    this.now = options.now ?? Date.now;
  }

  async get(key: string, compute: () => Promise<T>): Promise<Cached<T>> {
    const entry = this.entry(key);
    const now = this.now();

    if (entry.value !== undefined && entry.computedAt !== undefined) {
      const age = now - entry.computedAt;
      if (age < this.options.freshMs) return this.result(entry);
      if (age < this.options.staleMs) {
        const failedRecently = entry.failedAt !== undefined && now - entry.failedAt < this.options.retryMs;
        if (!entry.pending && !failedRecently) {
          this.start(entry, compute).catch((error) => console.error("Could not update cached figures", error));
        }
        return this.result(entry);
      }
    }

    await (entry.pending ?? this.start(entry, compute));
    return { ...this.result(entry), updating: false };
  }

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {};
      this.entries.set(key, entry);
      // The oldest key goes first; a computation still running for it just finishes unseen
      if (this.entries.size > this.options.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    }
    return entry;
  }

  private start(entry: Entry<T>, compute: () => Promise<T>): Promise<void> {
    const pending = compute()
      .then(
        (value) => {
          entry.value = value;
          entry.computedAt = this.now();
          entry.failedAt = undefined;
        },
        (error) => {
          entry.failedAt = this.now();
          throw error;
        }
      )
      .finally(() => {
        if (entry.pending === pending) entry.pending = undefined;
      });
    entry.pending = pending;
    return pending;
  }

  private result(entry: Entry<T>): Cached<T> {
    return { value: entry.value as T, computedAt: new Date(entry.computedAt as number), updating: entry.pending !== undefined };
  }
}
