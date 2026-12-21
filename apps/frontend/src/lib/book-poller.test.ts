import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBookPoller,
  DEFAULT_STALL_LIMIT_MS,
  getStallLimitMs,
  POLL_INTERVAL_MS,
  type PollOutcome
} from "./book-poller";

const setup = (
  overrides: {
    hidden?: () => boolean;
    tick?: () => Promise<PollOutcome>;
  } = {}
) => {
  const tick = vi.fn(overrides.tick ?? (() => Promise.resolve<PollOutcome>("continue")));
  const onStall = vi.fn();
  const poller = createBookPoller({
    intervalMs: POLL_INTERVAL_MS,
    stallMs: DEFAULT_STALL_LIMIT_MS,
    startedAt: Date.now(),
    tick,
    onStall,
    isHidden: overrides.hidden ?? (() => false)
  });

  return { tick, onStall, poller };
};

describe("book poller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("looks about every 3 seconds, never twice at once", async () => {
    let release: (() => void) | undefined;
    const { tick, poller } = setup({
      tick: () =>
        new Promise<PollOutcome>((resolve) => {
          release = () => resolve("continue");
        })
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(9_000);
    expect(tick).toHaveBeenCalledTimes(1);

    release?.();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(tick).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it("stops when a look says stop", async () => {
    const { tick, poller } = setup({ tick: () => Promise.resolve("stop") });

    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(tick).toHaveBeenCalledTimes(1);
    expect(poller.isRunning()).toBe(false);
  });

  it("keeps going after a failed look", async () => {
    const tick = vi
      .fn<() => Promise<PollOutcome>>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue("continue");
    const { poller } = setup({ tick });

    poller.start();
    await vi.advanceTimersByTimeAsync(9_000);

    expect(tick).toHaveBeenCalledTimes(3);
    poller.stop();
  });

  it("pauses while hidden and looks at once when visible again", async () => {
    let hidden = true;
    const { tick, poller } = setup({ hidden: () => hidden });

    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tick).not.toHaveBeenCalled();

    hidden = false;
    poller.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(tick).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it("does not double up when resumed while a look is already scheduled", async () => {
    const { tick, poller } = setup();

    poller.start();
    poller.resume();
    await vi.advanceTimersByTimeAsync(0);

    expect(tick).not.toHaveBeenCalled();
    poller.stop();
  });

  it("stops at the stall limit, once, and reports it", async () => {
    const { tick, onStall, poller } = setup();

    poller.start();
    await vi.advanceTimersByTimeAsync(DEFAULT_STALL_LIMIT_MS + POLL_INTERVAL_MS);

    expect(onStall).toHaveBeenCalledTimes(1);
    expect(poller.isRunning()).toBe(false);
    const looks = tick.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(looks);
    expect(looks).toBeLessThanOrEqual(DEFAULT_STALL_LIMIT_MS / POLL_INTERVAL_MS);
  });

  it("ignores a look that finishes after stop (unmount)", async () => {
    let release: (() => void) | undefined;
    const { tick, poller } = setup({
      tick: () =>
        new Promise<PollOutcome>((resolve) => {
          release = () => resolve("continue");
        })
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(3_000);
    poller.stop();
    release?.();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("does nothing after stop, even if started or resumed", async () => {
    const { tick, poller } = setup();

    poller.stop();
    poller.start();
    poller.resume();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(tick).not.toHaveBeenCalled();
  });

  it("reads the stall limit from one constant, with a public override", () => {
    expect(getStallLimitMs()).toBe(10 * 60 * 1_000);

    vi.stubEnv("NEXT_PUBLIC_BOOK_STALL_LIMIT_MS", "5000");
    expect(getStallLimitMs()).toBe(5_000);

    vi.stubEnv("NEXT_PUBLIC_BOOK_STALL_LIMIT_MS", "nonsense");
    expect(getStallLimitMs()).toBe(DEFAULT_STALL_LIMIT_MS);
  });
});
