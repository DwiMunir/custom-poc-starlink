import type { Context } from "hono";
import { Hono } from "hono";
import { TargetTokenStore } from "./token-store";

type TargetDeps = {
  now: () => number;
  expiresInSeconds: number;
  tokens: TargetTokenStore;
};

type TargetEnv = {
  Variables: {
    deps: TargetDeps;
  };
};

const DEFAULT_USERS = {
  demo: "demo123",
  admin: "admin123",
};

function getDeps(c: Context<TargetEnv>): TargetDeps {
  return c.get("deps");
}

export function createTargetApp() {
  const app = new Hono<TargetEnv>();
  const deps: TargetDeps = {
    now: () => Date.now(),
    expiresInSeconds: 60,
    tokens: new TargetTokenStore(DEFAULT_USERS),
  };

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, service: "mock-target" }));

  app.post("/auth/login", async (c) => {
    const body = await c.req
      .json<{ username?: string; password?: string }>()
      .catch(() => ({}));
    const username = body.username;
    const password = body.password;

    if (!username || !password) {
      return c.json({ error: "username dan password wajib diisi" }, 400);
    }

    const current = getDeps(c);
    const isValid = current.tokens.validateUser(username, password);
    if (!isValid) {
      return c.json({ error: "kredensial tidak valid" }, 401);
    }

    return c.json(current.tokens.issueTokens(username, current.expiresInSeconds, current.now()));
  });

  app.post("/auth/refresh", async (c) => {
    const body = await c.req.json<{ refresh_token?: string }>().catch(() => ({}));
    const refreshToken = body.refresh_token;
    if (!refreshToken) {
      return c.json({ error: "refresh_token wajib diisi" }, 400);
    }

    const current = getDeps(c);
    const refreshed = current.tokens.refresh(refreshToken, current.expiresInSeconds, current.now());
    if (!refreshed) {
      return c.json({ error: "refresh_token tidak valid" }, 401);
    }

    return c.json(refreshed);
  });

  app.get("/customers", (c) => {
    const authHeader = c.req.header("authorization");
    const token = authHeader?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return c.json({ error: "Bearer token wajib" }, 401);
    }

    const current = getDeps(c);
    const username = current.tokens.resolveUser(token, current.now());
    if (!username) {
      return c.json({ error: "token tidak valid" }, 401);
    }

    if (username === "expired") {
      return c.json({ error: "token expired" }, 401);
    }

    return c.json({
      requested_by: username,
      customers: [
        { id: "CUST-001", name: "Andi Wijaya", city: "Jakarta" },
        { id: "CUST-002", name: "Siti Rahma", city: "Bandung" },
        { id: "CUST-003", name: "Budi Santoso", city: "Surabaya" },
      ],
    });
  });

  return app;
}
