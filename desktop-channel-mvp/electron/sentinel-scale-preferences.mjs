import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeSentinelScale } from "../shared/sentinel-scale.mjs";

// Main-owned device presentation only, independent of expanded window dimensions.
export function createSentinelScalePreferences(filePath, onFailure = () => {}) {
  let percent = 100, pending = false, timer;
  try {
    if (statSync(filePath).size <= 1024) {
      const saved = JSON.parse(readFileSync(filePath, "utf8"));
      if (saved.version === 1) percent = normalizeSentinelScale(saved.percent);
    }
  } catch { /* Missing or invalid presentation preferences use the default. */ }
  function flush() {
    clearTimeout(timer);
    if (!pending) return;
    try {
      mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const temporaryPath = `${filePath}.tmp`;
      writeFileSync(temporaryPath, JSON.stringify({ version: 1, percent }), { mode: 0o600 });
      renameSync(temporaryPath, filePath);
      pending = false;
    } catch { onFailure(); }
  }
  return { read: () => percent, flush, remember(value) {
    const next = normalizeSentinelScale(value);
    if (next === percent) return;
    percent = next; pending = true; clearTimeout(timer);
    timer = setTimeout(flush, 300); timer.unref?.();
  } };
}
