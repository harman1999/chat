/**
 * Thrown when work that must not pile up is already at capacity.
 *
 * `handler()` turns it into a quick 503 with Retry-After, rather than letting
 * the request wait in a long queue (or, worse, drag down everything else).
 */
export class BusyError extends Error {
  constructor(
    message = "The server is busy. Try again in a moment.",
    /** The `code` the client sees. */
    public readonly code: string = "busy",
    public readonly retryAfterSeconds = 2,
  ) {
    super(message);
    this.name = "BusyError";
  }
}

/**
 * Thrown when something the request depends on to be safe (the store behind the
 * sign-in limits, say) cannot be reached. Answered like a busy server: a clean 503
 * that asks the caller to retry, rather than a 500 or — worse — carrying on without
 * the protection.
 */
export class UnavailableError extends BusyError {
  constructor() {
    super("This is temporarily unavailable. Please try again in a minute.", "unavailable", 10);
    this.name = "UnavailableError";
  }
}
