import axios from "axios";
import type { Context } from "hono";
import { Hono } from "hono";
import { InMemorySessionStore } from "./session-store";
import { createTargetClient, type TargetClient } from "./target-client";
import type { ActiveCustomerQuery, CustomerQuery } from "./types";

type ProxyDeps = {
  now: () => number;
  sessions: InMemorySessionStore;
  target: TargetClient;
};

type ProxyEnv = {
  Variables: {
    deps: ProxyDeps;
  };
};

type CreateProxyAppOptions = {
  targetBaseUrl: string;
};

function getSessionId(c: Context<ProxyEnv>): string | undefined {
  return c.req.header("x-session-id") ?? c.req.query("session_id") ?? undefined;
}

function getDeps(c: Context<ProxyEnv>): ProxyDeps {
  return c.get("deps");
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

function buildCustomerQuery(c: Context<ProxyEnv>): CustomerQuery {
  const q = c.req.query();
  return {
    page: q.page ?? "1",
    pageSize: q.pageSize ?? "10",
    search: q.search ?? "",
    status: q.status ?? "",
    verified: q.verified ?? "",
    date_start: q.date_start ?? "",
    date_end: q.date_end ?? "",
    sales_id: q.sales_id ?? "",
  };
}

function buildActiveCustomerQuery(c: Context<ProxyEnv>): ActiveCustomerQuery {
  const q = c.req.query();
  return {
    page: q.page ?? "1",
    pageSize: q.pageSize ?? "10",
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

export function createProxyApp(options: CreateProxyAppOptions) {
  const app = new Hono<ProxyEnv>();
  const deps: ProxyDeps = {
    now: () => Date.now(),
    sessions: new InMemorySessionStore(),
    target: createTargetClient(options.targetBaseUrl),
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
      const query = buildCustomerQuery(c);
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
      const query = buildActiveCustomerQuery(c);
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

  return app;
}
