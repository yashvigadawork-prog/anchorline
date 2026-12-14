// Clocks (spec Part 7.2, 6.2). The only place in src/ that may read the machine time.
// Jobs and the simulation get "now" from a Clock, so a test can move time by hand.
import type { Clock, FakeClock as FakeClockType } from "./types";

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/** Time moves only when a test moves it. `sleep` advances time at once, so retry tests take no real time. */
export class FakeClockImpl implements FakeClockType {
  #ms: number;
  constructor(start: Date) {
    this.#ms = start.getTime();
  }
  now(): Date {
    return new Date(this.#ms);
  }
  set(at: Date): void {
    this.#ms = at.getTime();
  }
  advance(ms: number): void {
    this.#ms += ms;
  }
  sleep(ms: number): Promise<void> {
    this.advance(ms);
    return Promise.resolve();
  }
}

export const createFakeClock = (start: Date): FakeClockType => new FakeClockImpl(start);
