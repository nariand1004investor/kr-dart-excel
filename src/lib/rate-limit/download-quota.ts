import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const DAILY_DOWNLOAD_LIMIT = 30;
export const QUOTA_COOKIE_NAME = "dart_dl_quota";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UPSTASH_TIMEOUT_MS = 5000;

export interface DownloadQuotaWindow {
  dateKey: string;
  resetAt: string;
  resetEpochSeconds: number;
  ttlSeconds: number;
}

export interface DownloadQuotaResult {
  limit: number;
  used: number;
  remaining: number;
  resetAt: string;
  resetEpochSeconds: number;
  allowed: boolean;
  mode: "upstash" | "cookie";
  setCookieHeader?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Computes the current KST (UTC+9) date key and next KST midnight reset boundary.
 */
export function getKstQuotaWindow(now: Date = new Date()): DownloadQuotaWindow {
  const kstDate = new Date(now.getTime() + KST_OFFSET_MS);
  const year = kstDate.getUTCFullYear();
  const month = kstDate.getUTCMonth() + 1;
  const day = kstDate.getUTCDate();

  const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
  const nextKstMidnightUtcMs =
    Date.UTC(year, month - 1, day + 1, 0, 0, 0) - KST_OFFSET_MS;

  const nextKstDate = new Date(nextKstMidnightUtcMs + KST_OFFSET_MS);
  const resetAt = `${nextKstDate.getUTCFullYear()}-${pad2(
    nextKstDate.getUTCMonth() + 1
  )}-${pad2(nextKstDate.getUTCDate())}T00:00:00+09:00`;

  const resetEpochSeconds = Math.floor(nextKstMidnightUtcMs / 1000);
  const ttlSeconds = Math.max(
    1,
    Math.ceil((nextKstMidnightUtcMs - now.getTime()) / 1000)
  );

  return {
    dateKey,
    resetAt,
    resetEpochSeconds,
    ttlSeconds,
  };
}

function getBaseSecret(): string {
  return (
    process.env.RATE_LIMIT_SECRET?.trim() ||
    process.env.DART_API_KEY?.trim() ||
    "local-dev-quota-secret"
  );
}

function getSigningKey(): Buffer {
  return createHash("sha256")
    .update(`dart-download-quota-v1:${getBaseSecret()}`)
    .digest();
}

function computeHmacSignature(payload: string): string {
  return createHmac("sha256", getSigningKey())
    .update(payload)
    .digest("base64url");
}

export function signQuotaCookieValue(dateKey: string, count: number): string {
  const safeCount = Number.isSafeInteger(count) && count >= 0 ? count : 0;
  const payload = `${dateKey}:${safeCount}`;
  return `${payload}.${computeHmacSignature(payload)}`;
}

export function verifyQuotaCookieValue(
  rawValue: string | null | undefined,
  expectedDateKey: string
): number {
  if (!rawValue) {
    return 0;
  }

  const parts = rawValue.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return 0;
  }

  const [payload, providedSig] = parts;
  const expectedSig = computeHmacSignature(payload);

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return 0;
  }

  const match = payload.match(/^(\d{4}-\d{2}-\d{2}):(\d+)$/);
  if (!match || match[1] !== expectedDateKey) {
    return 0;
  }

  const parsed = Number(match[2]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function readCookieFromRequest(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }

  const prefix = `${name}=`;
  for (const segment of cookieHeader.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed.startsWith(prefix)) {
      continue;
    }
    const rawValue = trimmed.slice(prefix.length);
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }

  return null;
}

export function buildQuotaSetCookieHeader(
  value: string,
  ttlSeconds: number
): string {
  const secureFlag = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${QUOTA_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlSeconds}${secureFlag}`;
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/+$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    return null;
  }
  return { url, token };
}

function extractClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) {
    return cfIp;
  }

  return "unknown";
}

function buildRedisKey(request: Request, dateKey: string): string {
  const ip = extractClientIp(request);
  const ipHash = createHash("sha256")
    .update(`ip:${getBaseSecret()}:${ip}`)
    .digest("hex")
    .slice(0, 32);
  return `dart:dl-quota:${dateKey}:${ipHash}`;
}

async function readUpstashCount(
  cfg: { url: string; token: string },
  key: string
): Promise<number> {
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["GET", key]),
    cache: "no-store",
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Upstash GET failed with HTTP ${res.status}`);
  }

  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) {
    throw new Error(`Upstash GET error: ${data.error}`);
  }
  if (data.result === null || data.result === undefined) {
    return 0;
  }

  const count = Number(data.result);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

async function consumeUpstashCount(
  cfg: { url: string; token: string },
  key: string,
  resetEpochSeconds: number
): Promise<number> {
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      ["INCR", key],
      ["EXPIREAT", key, resetEpochSeconds],
    ]),
    cache: "no-store",
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Upstash pipeline failed with HTTP ${res.status}`);
  }

  const results = (await res.json()) as Array<{
    result?: unknown;
    error?: string;
  }>;
  if (!Array.isArray(results) || results[0]?.error) {
    throw new Error(results?.[0]?.error || "Upstash pipeline returned error");
  }

  const count = Number(results[0]?.result);
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error("Upstash INCR returned invalid count");
  }
  return count;
}

function readCookieQuota(
  request: Request,
  window: DownloadQuotaWindow
): DownloadQuotaResult {
  const rawCookie = readCookieFromRequest(request, QUOTA_COOKIE_NAME);
  const used = verifyQuotaCookieValue(rawCookie, window.dateKey);
  const remaining = Math.max(0, DAILY_DOWNLOAD_LIMIT - used);
  const allowed = remaining > 0;

  let setCookieHeader: string | undefined;
  if (!allowed) {
    const signed = signQuotaCookieValue(
      window.dateKey,
      Math.min(used, DAILY_DOWNLOAD_LIMIT)
    );
    setCookieHeader = buildQuotaSetCookieHeader(signed, window.ttlSeconds);
  }

  return {
    limit: DAILY_DOWNLOAD_LIMIT,
    used,
    remaining,
    resetAt: window.resetAt,
    resetEpochSeconds: window.resetEpochSeconds,
    allowed,
    mode: "cookie",
    setCookieHeader,
  };
}

function consumeCookieQuota(
  request: Request,
  window: DownloadQuotaWindow
): DownloadQuotaResult {
  const rawCookie = readCookieFromRequest(request, QUOTA_COOKIE_NAME);
  const currentUsed = verifyQuotaCookieValue(rawCookie, window.dateKey);
  const nextUsed = currentUsed + 1;
  const remaining = Math.max(0, DAILY_DOWNLOAD_LIMIT - nextUsed);
  const signed = signQuotaCookieValue(window.dateKey, nextUsed);
  const setCookieHeader = buildQuotaSetCookieHeader(signed, window.ttlSeconds);

  return {
    limit: DAILY_DOWNLOAD_LIMIT,
    used: nextUsed,
    remaining,
    resetAt: window.resetAt,
    resetEpochSeconds: window.resetEpochSeconds,
    allowed: nextUsed <= DAILY_DOWNLOAD_LIMIT,
    mode: "cookie",
    setCookieHeader,
  };
}

export async function getDownloadQuota(
  request: Request,
  now: Date = new Date()
): Promise<DownloadQuotaResult> {
  const window = getKstQuotaWindow(now);
  const upstash = getUpstashConfig();

  if (upstash) {
    try {
      const key = buildRedisKey(request, window.dateKey);
      const used = await readUpstashCount(upstash, key);
      const remaining = Math.max(0, DAILY_DOWNLOAD_LIMIT - used);
      return {
        limit: DAILY_DOWNLOAD_LIMIT,
        used,
        remaining,
        resetAt: window.resetAt,
        resetEpochSeconds: window.resetEpochSeconds,
        allowed: remaining > 0,
        mode: "upstash",
      };
    } catch (error) {
      console.warn(
        "[download-quota] Upstash read failed, falling back to signed cookie:",
        error instanceof Error ? error.message : error
      );
    }
  }

  return readCookieQuota(request, window);
}

export async function consumeDownloadQuota(
  request: Request,
  now: Date = new Date()
): Promise<DownloadQuotaResult> {
  const window = getKstQuotaWindow(now);
  const upstash = getUpstashConfig();

  if (upstash) {
    try {
      const key = buildRedisKey(request, window.dateKey);
      const nextUsed = await consumeUpstashCount(
        upstash,
        key,
        window.resetEpochSeconds
      );
      const remaining = Math.max(0, DAILY_DOWNLOAD_LIMIT - nextUsed);
      return {
        limit: DAILY_DOWNLOAD_LIMIT,
        used: nextUsed,
        remaining,
        resetAt: window.resetAt,
        resetEpochSeconds: window.resetEpochSeconds,
        allowed: nextUsed <= DAILY_DOWNLOAD_LIMIT,
        mode: "upstash",
      };
    } catch (error) {
      console.warn(
        "[download-quota] Upstash consume failed, falling back to signed cookie:",
        error instanceof Error ? error.message : error
      );
    }
  }

  return consumeCookieQuota(request, window);
}

export function buildQuotaHeaders(
  quota: DownloadQuotaResult
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(quota.limit),
    "X-RateLimit-Remaining": String(quota.remaining),
    "X-RateLimit-Reset": String(quota.resetEpochSeconds),
    "Cache-Control": "no-store",
  };

  if (quota.setCookieHeader) {
    headers["Set-Cookie"] = quota.setCookieHeader;
  }

  return headers;
}
