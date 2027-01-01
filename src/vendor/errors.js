// vendored from delegate-fetch-js/src/errors.js — edit there, then bun scripts/sync-vendor.mjs
// failure taxonomy, pond pattern: wall (environment) re-delegates
// attempt-free + breaker; permanent (terminal) fails now; transient
// (ordinary) consumes attempts. adapters classify, core routes.
export const WALL = "wall", PERMANENT = "permanent", TRANSIENT = "transient";
export const FAILURE_CLASSES = [WALL, PERMANENT, TRANSIENT];
export const POND_NAMES = {wall: "environment", transient: "ordinary", permanent: "terminal"};
export class FetchError extends Error {
  constructor(failureClass, reason) {
    if (!FAILURE_CLASSES.includes(failureClass)) throw new Error(`bad failure class: ${failureClass}`);
    super(String(reason).slice(0, 1000));
    this.failure_class = failureClass;
    this.reason = this.message;
  }
  view() { return {failure_class: this.failure_class, pond_class: POND_NAMES[this.failure_class], error: this.reason}; }
}
export const wall = r => new FetchError(WALL, r);
export const permanent = r => new FetchError(PERMANENT, r);
export const transient = r => new FetchError(TRANSIENT, r);
