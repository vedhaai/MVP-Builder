export type ProviderErrorCode =
  | "auth"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "unavailable"
  | "unsupported";

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    /** For rate limits: how long to wait before retrying. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface RetryOptions {
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Random source for jitter; injectable for tests. */
  random?: () => number;
  /** Give up waiting if the provider asks for longer than this. */
  maxWaitMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Retry rate limits (waiting until the reset time) and outages (exponential backoff with
 * jitter). Other errors are thrown immediately. If still failing, the last error is thrown
 * so the caller can mark the step blocked and show the reason.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const max = opts.maxAttempts ?? 5;
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  const maxWait = opts.maxWaitMs ?? 15 * 60_000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ProviderError) || attempt >= max) throw err;
      if (err.code === "rate_limited") {
        const wait = err.retryAfterMs;
        if (wait === undefined || wait > maxWait) throw err;
        await sleep(wait);
      } else if (err.code === "unavailable") {
        const base = Math.min(1000 * 2 ** (attempt - 1), 30_000);
        await sleep(base / 2 + random() * (base / 2));
      } else {
        throw err;
      }
    }
  }
}
