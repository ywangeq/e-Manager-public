export const SENTINEL_DEFAULT_SIZE = Object.freeze({ width: 250, height: 258 });
export const SENTINEL_PARTICLE_CAPACITY = 20000;
export const SENTINEL_POINT_SCALE = 250 * .39 / 202.8;

export function normalizeSentinelScale(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(60, Math.min(250, Math.round(value / 5) * 5)) : 100;
}

export function sentinelSizeForWorkArea(percent, workArea) {
  const ratio = Math.min(normalizeSentinelScale(percent) / 100,
    workArea.width / SENTINEL_DEFAULT_SIZE.width, workArea.height / SENTINEL_DEFAULT_SIZE.height);
  return { width: Math.max(1, Math.floor(SENTINEL_DEFAULT_SIZE.width * ratio)),
    height: Math.max(1, Math.floor(SENTINEL_DEFAULT_SIZE.height * ratio)) };
}

export function sentinelParticleCount(percent) {
  return Math.min(SENTINEL_PARTICLE_CAPACITY, Math.round(5000 * (normalizeSentinelScale(percent) / 100) ** 1.4));
}

export function nextSentinelScale(percent, action) {
  if (!["increase", "decrease", "reset"].includes(action)) return normalizeSentinelScale(percent);
  return action === "reset" ? 100 : normalizeSentinelScale(percent + (action === "increase" ? 5 : -5));
}
