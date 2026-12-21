/** How often the reader looks for new pages and pictures. */
export const POLL_INTERVAL_MS = 3_000;

/**
 * How long the reader keeps watching a book that is still being made,
 * measured from when the page was opened (the API does not expose the
 * creation time). Overridable with `NEXT_PUBLIC_BOOK_STALL_LIMIT_MS`.
 */
export const DEFAULT_STALL_LIMIT_MS = 10 * 60 * 1_000;

export const getStallLimitMs = (): number => {
  const configured = Number(process.env.NEXT_PUBLIC_BOOK_STALL_LIMIT_MS);

  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_STALL_LIMIT_MS;
};

export type PollOutcome = "continue" | "stop";

export interface BookPollerOptions {
  readonly intervalMs: number;
  readonly stallMs: number;
  /** Milliseconds timestamp the stall limit is measured from. */
  readonly startedAt: number;
  /** One look at the book. "stop" ends polling for good. */
  readonly tick: () => Promise<PollOutcome>;
  /** Called once when the stall limit is reached; polling has stopped. */
  readonly onStall: () => void;
  readonly isHidden: () => boolean;
  readonly now?: () => number;
}

export interface BookPoller {
  /** Schedules the first look after one interval. */
  start: () => void;
  /** Looks again now if polling was paused while the tab was hidden. */
  resume: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

/**
 * Polls one look at a time (never overlapping), pauses while the tab is
 * hidden, and stops at the stall limit or when asked. Free of any DOM or
 * framework so it can be tested with fake timers.
 */
export const createBookPoller = (options: BookPollerOptions): BookPoller => {
  const now = options.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let inFlight = false;

  const stop = (): void => {
    stopped = true;

    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = (): void => {
    if (!stopped) {
      timer = setTimeout(() => void run(), options.intervalMs);
    }
  };

  const run = async (): Promise<void> => {
    timer = undefined;

    if (stopped) {
      return;
    }

    if (now() - options.startedAt >= options.stallMs) {
      stop();
      options.onStall();
      return;
    }

    if (options.isHidden()) {
      // Paused: `resume` restarts when the tab is visible again.
      return;
    }

    inFlight = true;
    let outcome: PollOutcome;

    try {
      outcome = await options.tick();
    } catch {
      // A failed look keeps the last good content and tries again.
      outcome = "continue";
    } finally {
      inFlight = false;
    }

    if (outcome === "stop") {
      stop();
      return;
    }

    schedule();
  };

  return {
    start: () => {
      if (!stopped && timer === undefined && !inFlight) {
        schedule();
      }
    },
    resume: () => {
      if (!stopped && timer === undefined && !inFlight) {
        void run();
      }
    },
    stop,
    isRunning: () => !stopped
  };
};
