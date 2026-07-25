// Generated tokens carry 256 bits of entropy and are not worth brute forcing, but
// ADMIN_TOKEN is operator-chosen, so unlimited guessing is the weak link. This throttles
// repeated *authentication* failures per client address. Authorization failures (a valid
// readonly token attempting a PUT) are not counted — those are not guesses.
const MAX_TRACKED_CLIENTS = 10_000;

export interface AuthThrottleOptions {
  maxFailures?: number;
  windowMs?: number;
  now?: () => number;
}

export class AuthThrottle {
  readonly #failuresByClient = new Map<string, number[]>();
  readonly #maxFailures: number;
  readonly #windowMs: number;
  readonly #now: () => number;

  constructor({ maxFailures = 10, windowMs = 60_000, now = Date.now }: AuthThrottleOptions = {}) {
    this.#maxFailures = maxFailures;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  get retryAfterSeconds(): number {
    return Math.ceil(this.#windowMs / 1000);
  }

  isBlocked(client: string): boolean {
    return this.#recentFailures(client).length >= this.#maxFailures;
  }

  recordFailure(client: string): void {
    const recent = this.#recentFailures(client);

    // A spray across many source addresses must not grow the map without bound.
    if (recent.length === 0 && this.#failuresByClient.size >= MAX_TRACKED_CLIENTS) {
      this.#evict();
    }

    recent.push(this.#now());
    this.#failuresByClient.set(client, recent);
  }

  recordSuccess(client: string): void {
    this.#failuresByClient.delete(client);
  }

  #recentFailures(client: string): number[] {
    const cutoff = this.#now() - this.#windowMs;
    const recent = (this.#failuresByClient.get(client) ?? []).filter((at) => at > cutoff);

    if (recent.length === 0) {
      this.#failuresByClient.delete(client);
    } else {
      this.#failuresByClient.set(client, recent);
    }

    return recent;
  }

  #evict(): void {
    const cutoff = this.#now() - this.#windowMs;

    for (const [client, attempts] of this.#failuresByClient) {
      if (attempts.every((at) => at <= cutoff)) {
        this.#failuresByClient.delete(client);
      }
    }

    // Still at the cap means every tracked client is inside its window. Dropping all
    // counters fails open, which costs one window of throttling instead of unbounded memory.
    if (this.#failuresByClient.size >= MAX_TRACKED_CLIENTS) {
      this.#failuresByClient.clear();
    }
  }
}
