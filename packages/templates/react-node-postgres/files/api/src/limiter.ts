/** Counts failures per key in memory: `limit` in a window of `windowMs`. One process only, so a fleet needs a shared store. */
export class FailureLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  blocked(key: string): boolean {
    const hit = this.hits.get(key);
    if (!hit) return false;
    if (hit.resetAt <= this.now()) {
      this.hits.delete(key);
      return false;
    }
    return hit.count >= this.limit;
  }

  fail(key: string): void {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    const hit = this.hits.get(key);
    if (hit && hit.resetAt > t) hit.count += 1;
    else this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
  }

  clear(key: string): void {
    this.hits.delete(key);
  }
}
