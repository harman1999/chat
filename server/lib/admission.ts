import { BusyError } from "./busy";

/**
 * A lane: at most `limit` requests of one kind run at once in this process; the rest wait their turn, in the order they came, and are
 * turned away with a "busy" (and a time to come back) only if they would wait too long or too many are already waiting.
 *
 * Why: the database has a few connections per process (10), and a request needs several, one after another. When a whole company opens
 * the app in the same second, hundreds of requests all ask for those connections together; each one gets a little at a time, they all
 * take longer than the 5 seconds a connection may be waited for, and nearly all of them fail (measured: 982 of 1000 opening requests
 * refused, with the machine half idle). Let a few at a time through and each one is finished quickly: everyone is served, one behind
 * another, and the ones at the back of a long queue simply wait. A waiting request costs a few kilobytes; a half-finished one costs a connection.
 */
export class Lane {
  private running = 0;
  private waiting: { grant: () => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    public readonly name: string,
    private readonly limit: number,
    private readonly maxWaitMs: number,
    private readonly maxQueue: number,
  ) {}

  /** Resolves with a `release` to call when the work is done (calling it twice is harmless). Rejects with a BusyError when the wait would be too long. */
  acquire(): Promise<() => void> {
    if (this.running < this.limit) {
      this.running += 1;
      return Promise.resolve(this.releaser());
    }
    if (this.waiting.length >= this.maxQueue) return Promise.reject(this.busy());
    return new Promise((resolve, reject) => {
      const entry = {
        grant: () => {
          clearTimeout(entry.timer);
          this.running += 1;
          resolve(this.releaser());
        },
        timer: setTimeout(() => {
          this.waiting = this.waiting.filter((other) => other !== entry);
          reject(this.busy());
        }, this.maxWaitMs),
      };
      this.waiting.push(entry);
    });
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.running -= 1;
      this.waiting.shift()?.grant();
    };
  }

  private busy(): BusyError {
    return new BusyError("The server is busy. Please try again in a moment.", "busy", 2);
  }

  /** For tests and the health page. */
  get state() {
    return { running: this.running, waiting: this.waiting.length };
  }
}

const number = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

/**
 * The lanes the routes name. "open": what the app asks for when it opens and when a conversation is shown (the bootstrap and the list of messages).
 * "search": searching, the heaviest thing the database does. Settings: LANE_OPEN, LANE_SEARCH (how many at once), LANE_MAX_WAIT_MS, LANE_MAX_QUEUE.
 */
export type LaneName = "open" | "search";
const lanes = new Map<LaneName, Lane>();
export function laneFor(name: LaneName): Lane {
  let lane = lanes.get(name);
  if (!lane) {
    lane = new Lane(name, number(name === "open" ? "LANE_OPEN" : "LANE_SEARCH", name === "open" ? 4 : 3), number("LANE_MAX_WAIT_MS", 30_000), number("LANE_MAX_QUEUE", 3000));
    lanes.set(name, lane);
  }
  return lane;
}
