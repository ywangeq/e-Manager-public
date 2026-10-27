export const DEVICE_EXECUTION_TIMING_VERSION = "device-execution-timing.v1";
export const DEVICE_EXECUTION_MAX_BUDGET_MS = 120_000;

// The authenticated claim response supplies remaining Center time. Subtract
// the entire request round trip, including time before Center issued it.
// This is conservative; it cannot renew the canonical lease.
export function createDeviceExecutionBudget(timing, requestStartedAt, monotonicNow = () => performance.now()) {
  if (!timing || Object.keys(timing).sort().join(",") !== "contractVersion,remainingMs" ||
    timing.contractVersion !== DEVICE_EXECUTION_TIMING_VERSION || !Number.isFinite(timing.remainingMs) ||
    timing.remainingMs < 0 || timing.remainingMs > DEVICE_EXECUTION_MAX_BUDGET_MS || !Number.isFinite(requestStartedAt)) return null;
  let previous = requestStartedAt;
  let invalid = false;
  return Object.freeze({ remaining() {
    const current = monotonicNow();
    if (!Number.isFinite(current) || current < previous) invalid = true;
    previous = current;
    return invalid ? 0 : Math.max(0, timing.remainingMs - (current - requestStartedAt));
  } });
}
