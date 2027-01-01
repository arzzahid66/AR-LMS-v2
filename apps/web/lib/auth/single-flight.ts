// One refresh at a time per session (M1 auth contract). Pure: no Next.js imports, unit-tested.
//
// The API rotates the refresh token on every use and treats a replayed (already rotated) token as
// theft: it then revokes all of the user's sessions. Parallel requests from one browser (page + RSC
// fetches, two tabs) would replay the same token. So, per refresh token:
// - concurrent callers share one in-flight call;
// - for a short grace time after it finishes, late callers that still send the old token get the same
//   result instead of a second call (their browser may not have stored the new cookie yet).
// In-process only: with more than one web server instance, the sticky session or a shared store is
// needed (deploy slice).

export type Refresher<T> = (key: string, run: () => Promise<T>) => Promise<T>;

export function createRefresher<T>(
  graceMs: number,
  now: () => number = Date.now,
  // A result this refuses (e.g. "API unreachable") is shared by concurrent
  // callers but not remembered: the next caller retries instead of being
  // handed a stale failure that looks like a sign-out.
  remember: (value: T) => boolean = () => true,
): Refresher<T> {
  const entries = new Map<string, { promise: Promise<T>; settledAt: number | null }>();

  const sweep = () => {
    const t = now();
    for (const [key, entry] of entries) {
      if (entry.settledAt !== null && t - entry.settledAt > graceMs) entries.delete(key);
    }
  };

  return (key, run) => {
    sweep();
    const existing = entries.get(key);
    if (existing) return existing.promise;
    const entry: { promise: Promise<T>; settledAt: number | null } = { promise: Promise.resolve() as Promise<T>, settledAt: null };
    entry.promise = run().then(
      (value) => {
        if (remember(value)) entry.settledAt = now();
        else entries.delete(key);
        return value;
      },
      (error: unknown) => {
        entries.delete(key); // a network failure may be retried right away
        throw error;
      },
    );
    entries.set(key, entry);
    return entry.promise;
  };
}
