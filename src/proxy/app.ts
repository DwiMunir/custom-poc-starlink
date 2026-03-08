import axios from "axios";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  extractCustomersFromPayload,
  extractPaginationMeta,
  normalizeCustomer,
  type SyncMode,
} from "./customer-normalizer";
import { CustomerSqliteRepository } from "./customer-repository";
import { InMemorySessionStore } from "./session-store";
import { createTargetClient, type TargetClient } from "./target-client";
import type { ActiveCustomerQuery, CustomerQuery } from "./types";

type ProxyDeps = {
  now: () => number;
  sessions: InMemorySessionStore;
  target: TargetClient;
  customersDb: CustomerSqliteRepository;
  syncRetryCount: number;
  syncRetryDelayMs: number;
};

type ProxyEnv = {
  Variables: {
    deps: ProxyDeps;
  };
};

type CreateProxyAppOptions = {
  targetBaseUrl: string;
  sqlitePath: string;
  upstreamTimeoutMs: number;
  syncRetryCount: number;
  syncRetryDelayMs: number;
};

type SyncCursor = {
  startPage: number;
  pageSize: number;
  maxPages: number;
};

function getSessionId(c: Context<ProxyEnv>): string | undefined {
  return c.req.header("x-session-id") ?? c.req.query("session_id") ?? undefined;
}

function getDeps(c: Context<ProxyEnv>): ProxyDeps {
  return c.get("deps");
}

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  minValue: number,
  maxValue: number,
): number {
  if (value === undefined || value.trim() === "") {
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

function parseOptionalNonNegativeInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }

  const integer = Math.trunc(parsed);
  if (integer < 0) {
    return undefined;
  }

  return integer;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRetryableSyncError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }

  if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
    return true;
  }

  const status = error.response?.status;
  if (status === 408 || status === 429) {
    return true;
  }

  if (status !== undefined && status >= 500) {
    return true;
  }

  return !error.response;
}

async function runWithRetry<T>(
  action: () => Promise<T>,
  retries: number,
  retryDelayMs: number,
): Promise<T> {
  let attempt = 0;

  while (true) {
    try {
      return await action();
    } catch (error) {
      if (!isRetryableSyncError(error) || attempt >= retries) {
        throw error;
      }

      attempt += 1;
      await wait(retryDelayMs * attempt);
    }
  }
}

function badGatewayPayload(defaultMessage: string, data: unknown): Record<string, unknown> {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }

  return { error: defaultMessage };
}

function extractAccessToken(loginResponse: unknown): string | undefined {
  if (typeof loginResponse !== "object" || loginResponse === null) {
    return undefined;
  }

  const data = loginResponse as Record<string, unknown>;
  const directToken = data.access_token ?? data.accessToken ?? data.token;
  if (typeof directToken === "string" && directToken.length > 0) {
    return directToken;
  }

  const nested = data.data;
  if (typeof nested === "object" && nested !== null) {
    const nestedRecord = nested as Record<string, unknown>;
    const nestedToken = nestedRecord.access_token ?? nestedRecord.accessToken ?? nestedRecord.token;
    if (typeof nestedToken === "string" && nestedToken.length > 0) {
      return nestedToken;
    }
  }

  return undefined;
}

function buildCustomerQuery(
  c: Context<ProxyEnv>,
  defaults: { page: string; pageSize: string },
): CustomerQuery {
  const q = c.req.query();
  return {
    page: q.page ?? defaults.page,
    pageSize: q.pageSize ?? defaults.pageSize,
    search: q.search ?? "",
    status: q.status ?? "",
    verified: q.verified ?? "",
    date_start: q.date_start ?? "",
    date_end: q.date_end ?? "",
    sales_id: q.sales_id ?? "",
  };
}

function buildActiveCustomerQuery(
  c: Context<ProxyEnv>,
  defaults: { page: string; pageSize: string },
): ActiveCustomerQuery {
  const q = c.req.query();
  return {
    page: q.page ?? defaults.page,
    pageSize: q.pageSize ?? defaults.pageSize,
    search: q.search ?? "",
    status: q.status ?? "",
    billing: q.billing ?? "",
    verified: q.verified ?? "",
    date_start: q.date_start ?? "",
    date_end: q.date_end ?? "",
    sales_id: q.sales_id ?? "",
  };
}

function getSessionAccessToken(
  c: Context<ProxyEnv>,
): { accessToken?: string; error?: "missing_session_id" | "session_not_found" } {
  const sessionId = getSessionId(c);
  if (!sessionId) {
    return { error: "missing_session_id" };
  }

  const current = getDeps(c);
  const session = current.sessions.get(sessionId);
  if (!session) {
    return { error: "session_not_found" };
  }

  return { accessToken: session.accessToken };
}

function parseSyncCursor(c: Context<ProxyEnv>): SyncCursor {
  const q = c.req.query();
  return {
    startPage: parsePositiveInt(q.page, 1, 1, 1_000_000),
    pageSize: parsePositiveInt(q.pageSize, 50, 1, 500),
    maxPages: parsePositiveInt(q.maxPages, 100, 1, 500),
  };
}

function buildLocalCustomerFilter(c: Context<ProxyEnv>) {
  const q = c.req.query();
  const page = parsePositiveInt(q.page, 1, 1, 1_000_000);
  const pageSize = parsePositiveInt(q.pageSize, 20, 1, 500);
  const dueDays = parseOptionalNonNegativeInt(q.due_days);

  const isActiveRaw = q.is_active?.trim().toLowerCase();
  const isActive =
    isActiveRaw === "1" || isActiveRaw === "true"
      ? 1
      : isActiveRaw === "0" || isActiveRaw === "false"
        ? 0
        : undefined;

  return {
    page,
    pageSize,
    search: q.search,
    status: q.status,
    verified: q.verified,
    salesId: q.sales_id,
    billing: q.billing,
    isActive,
    expiredDate: q.expire_date ?? q.expired_date,
    expiredDateStart: q.expire_date_start ?? q.expired_date_start,
    expiredDateEnd: q.expire_date_end ?? q.expired_date_end,
    dueDays,
  };
}

async function syncCustomersFromRemote(params: {
  mode: SyncMode;
  deps: ProxyDeps;
  accessToken: string;
  startPage: number;
  pageSize: number;
  maxPages: number;
  baseQuery: Omit<CustomerQuery, "page" | "pageSize"> | Omit<ActiveCustomerQuery, "page" | "pageSize">;
}) {
  const { mode, deps, accessToken, startPage, pageSize, maxPages, baseQuery } = params;
  let pagesSynced = 0;
  let fetchedCount = 0;
  let upsertedCount = 0;
  let lastPage: number | null = null;
  let shortPageThreshold = pageSize;

  for (let index = 0; index < maxPages; index += 1) {
    const page = startPage + index;

    const pageQuery = {
      ...baseQuery,
      page: String(page),
      pageSize: String(pageSize),
    };

    const payload = await runWithRetry(
      async () =>
        mode === "active"
          ? deps.target.activeCustomers(accessToken, pageQuery as ActiveCustomerQuery)
          : deps.target.customers(accessToken, pageQuery as CustomerQuery),
      deps.syncRetryCount,
      deps.syncRetryDelayMs,
    );

    const paginationMeta = extractPaginationMeta(payload);
    const rows = extractCustomersFromPayload(payload);
    if (rows.length === 0) {
      break;
    }

    const syncedAt = new Date(deps.now()).toISOString();
    const normalizedRows = rows
      .map((row) => normalizeCustomer(row, mode, syncedAt))
      .filter((row): row is NonNullable<typeof row> => row !== null);

    lastPage = page;
    upsertedCount += deps.customersDb.upsertMany(normalizedRows);
    fetchedCount += rows.length;
    pagesSynced += 1;

    if (paginationMeta.totalPages !== undefined && page >= paginationMeta.totalPages) {
      break;
    }

    if (rows.length < shortPageThreshold) {
      if (pagesSynced === 1 && shortPageThreshold > rows.length) {
        shortPageThreshold = rows.length;
      } else {
        break;
      }
    }
  }

  const completedAt = new Date(deps.now()).toISOString();
  deps.customersDb.recordSyncRun(mode, pagesSynced, fetchedCount, upsertedCount, completedAt);

  return {
    mode,
    started_page: startPage,
    ended_page: lastPage,
    pages_synced: pagesSynced,
    fetched_count: fetchedCount,
    upserted_count: upsertedCount,
    synced_at: completedAt,
  };
}

export function createProxyApp(options: CreateProxyAppOptions) {
  const app = new Hono<ProxyEnv>();
  const deps: ProxyDeps = {
    now: () => Date.now(),
    sessions: new InMemorySessionStore(),
    target: createTargetClient(options.targetBaseUrl, options.upstreamTimeoutMs),
    customersDb: new CustomerSqliteRepository(options.sqlitePath),
    syncRetryCount: options.syncRetryCount,
    syncRetryDelayMs: options.syncRetryDelayMs,
  };

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
  });

  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "proxy-backend",
      target: options.targetBaseUrl,
      sqlite: options.sqlitePath,
      upstream_timeout_ms: options.upstreamTimeoutMs,
      sync_retry_count: options.syncRetryCount,
      sync_retry_delay_ms: options.syncRetryDelayMs,
    }),
  );

  app.post("/login", async (c) => {
    const body = await c.req
      .json<{ email?: string; password?: string }>()
      .catch(() => ({}));
    const email = body.email ?? process.env.STARLITE_EMAIL;
    const password = body.password ?? process.env.STARLITE_PASSWORD;

    if (!email || !password) {
      return c.json({ error: "email dan password wajib diisi" }, 400);
    }

    try {
      const current = getDeps(c);
      const login = await current.target.login(email, password);
      const accessToken = extractAccessToken(login);
      if (!accessToken) {
        return c.json(
          {
            error: "Token tidak ditemukan pada response login upstream",
            upstream_response: login,
          },
          502,
        );
      }

      const sessionId = current.sessions.create({
        accessToken,
        createdAt: current.now(),
      });

      return c.json({
        message: "Login berhasil via backend proxy",
        session_id: sessionId,
        upstream: {
          base_url: options.targetBaseUrl,
          endpoint: "/auth/login",
        },
      });
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 502;
        return c.json(
          badGatewayPayload("Gagal login ke backend target", error.response?.data),
          status,
        );
      }

      return c.json({ error: "Terjadi kesalahan internal" }, 500);
    }
  });

  app.get("/customers", async (c) => {
    const sessionAuth = getSessionAccessToken(c);
    if (sessionAuth.error === "missing_session_id") {
      return c.json({ error: "session_id wajib (query atau x-session-id)" }, 401);
    }
    if (!sessionAuth.accessToken) {
      return c.json({ error: "session tidak ditemukan" }, 401);
    }

    try {
      const current = getDeps(c);
      const query = buildCustomerQuery(c, { page: "1", pageSize: "10" });
      const data = await current.target.customers(sessionAuth.accessToken, query);
      return c.json(data);
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 502;
        return c.json(
          badGatewayPayload("Gagal ambil customer dari backend target", error.response?.data),
          status,
        );
      }

      return c.json({ error: "Terjadi kesalahan internal" }, 500);
    }
  });

  app.get("/customers/active", async (c) => {
    const sessionAuth = getSessionAccessToken(c);
    if (sessionAuth.error === "missing_session_id") {
      return c.json({ error: "session_id wajib (query atau x-session-id)" }, 401);
    }
    if (!sessionAuth.accessToken) {
      return c.json({ error: "session tidak ditemukan" }, 401);
    }

    try {
      const current = getDeps(c);
      const query = buildActiveCustomerQuery(c, { page: "1", pageSize: "10" });
      const data = await current.target.activeCustomers(sessionAuth.accessToken, query);
      return c.json(data);
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 502;
        return c.json(
          badGatewayPayload("Gagal ambil active customer dari backend target", error.response?.data),
          status,
        );
      }

      return c.json({ error: "Terjadi kesalahan internal" }, 500);
    }
  });

  app.post("/sync/customers", async (c) => {
    const sessionAuth = getSessionAccessToken(c);
    if (sessionAuth.error === "missing_session_id") {
      return c.json({ error: "session_id wajib (query atau x-session-id)" }, 401);
    }
    if (!sessionAuth.accessToken) {
      return c.json({ error: "session tidak ditemukan" }, 401);
    }

    const current = getDeps(c);
    const cursor = parseSyncCursor(c);
    const query = buildCustomerQuery(c, {
      page: String(cursor.startPage),
      pageSize: String(cursor.pageSize),
    });
    const { page: _ignorePage, pageSize: _ignorePageSize, ...baseQuery } = query;

    try {
      const syncResult = await syncCustomersFromRemote({
        mode: "customers",
        deps: current,
        accessToken: sessionAuth.accessToken,
        startPage: cursor.startPage,
        pageSize: cursor.pageSize,
        maxPages: cursor.maxPages,
        baseQuery,
      });

      return c.json(syncResult);
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 502;
        return c.json(
          badGatewayPayload("Gagal sinkronisasi customer dari backend target", error.response?.data),
          status,
        );
      }

      return c.json({ error: "Terjadi kesalahan internal" }, 500);
    }
  });

  app.post("/sync/customers/active", async (c) => {
    const sessionAuth = getSessionAccessToken(c);
    if (sessionAuth.error === "missing_session_id") {
      return c.json({ error: "session_id wajib (query atau x-session-id)" }, 401);
    }
    if (!sessionAuth.accessToken) {
      return c.json({ error: "session tidak ditemukan" }, 401);
    }

    const current = getDeps(c);
    const cursor = parseSyncCursor(c);
    const enforcedPageSize = 10;
    const query = buildActiveCustomerQuery(c, {
      page: String(cursor.startPage),
      pageSize: String(enforcedPageSize),
    });
    query.pageSize = String(enforcedPageSize);
    const { page: _ignorePage, pageSize: _ignorePageSize, ...baseQuery } = query;

    try {
      const syncResult = await syncCustomersFromRemote({
        mode: "active",
        deps: current,
        accessToken: sessionAuth.accessToken,
        startPage: cursor.startPage,
        pageSize: enforcedPageSize,
        maxPages: cursor.maxPages,
        baseQuery,
      });

      return c.json({ ...syncResult, effective_page_size: enforcedPageSize });
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status ?? 502;
        return c.json(
          badGatewayPayload(
            "Gagal sinkronisasi active customer dari backend target",
            error.response?.data,
          ),
          status,
        );
      }

      return c.json({ error: "Terjadi kesalahan internal" }, 500);
    }
  });

  const localCustomerHandler = (c: Context<ProxyEnv>) => {
    const current = getDeps(c);
    const result = current.customersDb.list(buildLocalCustomerFilter(c));

    return c.json(result);
  };

  app.get("/customers/local", localCustomerHandler);
  app.get("/customer/local", localCustomerHandler);

  app.get("/sync/status", (c) => {
    const current = getDeps(c);
    return c.json(current.customersDb.getSyncStatus());
  });

  return app;
}
