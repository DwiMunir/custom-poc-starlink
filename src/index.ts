import { createProxyApp } from "./proxy/app";

function parseEnvInt(
  value: string | undefined,
  fallback: number,
  minValue: number,
  maxValue: number,
): number {
  if (!value || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  const integer = Math.trunc(parsed);
  if (integer < minValue) {
    return minValue;
  }
  if (integer > maxValue) {
    return maxValue;
  }

  return integer;
}

const port = Number(process.env.PORT ?? "3000");
const targetBaseUrl =
  process.env.TARGET_BASE_URL ??
  "https://sales.starliteindonesia.com/api/sales-kit";
const sqlitePath = process.env.SQLITE_PATH ?? "./data/starlink.sqlite";
const upstreamTimeoutMs = parseEnvInt(
  process.env.UPSTREAM_TIMEOUT_MS,
  20000,
  1000,
  120000,
);
const syncRetryCount = parseEnvInt(process.env.SYNC_RETRY_COUNT, 3, 0, 10);
const syncRetryDelayMs = parseEnvInt(
  process.env.SYNC_RETRY_DELAY_MS,
  1500,
  100,
  10000,
);
const app = createProxyApp({
  targetBaseUrl,
  sqlitePath,
  upstreamTimeoutMs,
  syncRetryCount,
  syncRetryDelayMs,
});

console.log(`Proxy backend running on http://localhost:${port}`);
console.log(`Target backend: ${targetBaseUrl}`);
console.log(`SQLite path: ${sqlitePath}`);
console.log(`Upstream timeout (ms): ${upstreamTimeoutMs}`);
console.log(`Sync retry: count=${syncRetryCount}, delayMs=${syncRetryDelayMs}`);

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 255,
};
