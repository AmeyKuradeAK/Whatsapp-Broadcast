// Injectable clock. Pure functions in this package take the current time as an
// argument, and stateful helpers take a Clock so tests can move time forward.

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export interface ManualClock {
  readonly now: Clock;
  advanceMs(ms: number): void;
}

export function createManualClock(start: Date): ManualClock {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advanceMs(ms: number) {
      current += ms;
    },
  };
}
