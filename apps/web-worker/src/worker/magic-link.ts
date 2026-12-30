import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { sha256Hex } from "@wenvy/domain";
import { consumeTokenRequestSchema } from "@wenvy/contracts";
import { PostgresSessions, type SessionStore } from "./persistence/postgres/web-sessions.js";
import type { WorkerEnv } from "./worker-env.js";

export type WebContext = Context<{ Bindings: WorkerEnv }>;
const lifetime = 600;
const requestSchema = z.object({ email: z.string().trim().max(254).email().toLowerCase() }).strict();

export function localApi(c: WebContext) {
  const url = new URL(c.req.url);
  return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
}

export function dashboardOrigin(c: WebContext) {
  return localApi(c) ? "http://" + new URL(c.req.url).hostname + ":4322" : "https://dash.wenvy.dev";
}

export function cookieName(c: WebContext, name: string) {
  return (localApi(c) ? "" : "__Host-") + "wenvy-" + name;
}

export function writeCookie(c: WebContext, name: string, value: string, maxAge: number) {
  setCookie(c, cookieName(c, name), value, {
    path: "/", httpOnly: true, secure: !localApi(c), sameSite: "Strict", maxAge
  });
}

export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
}

export async function allow(c: WebContext, key: string, limit: number) {
  const namespace = c.env.RATE_LIMIT_COORDINATOR;
  const bucket = await sha256Hex(key);
  const response = await namespace.get(namespace.idFromName(bucket)).fetch("https://rate-limit/consume", {
    method: "POST",
    body: JSON.stringify({ key: bucket, limit, windowSeconds: lifetime, nowEpochSeconds: Math.floor(Date.now() / 1000) })
  });
  return response.ok;
}

const sessionSeconds = 60 * 60 * 24 * 7;

export async function sessionHash(c: WebContext) {
  const token = getCookie(c, cookieName(c, "session"));
  return token ? sha256Hex(token) : null;
}

export const dashboardOnly: MiddlewareHandler<{ Bindings: WorkerEnv }> = async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.header("Origin") !== dashboardOrigin(c)) return c.json({ error: "untrusted-origin" }, 403);
  if (c.req.method === "POST" && c.req.header("Content-Type")?.split(";")[0] !== "application/json") {
    return c.json({ error: "expected-json" }, 400);
  }
  return next();
};

export function registerMagicLinks(app: Hono<{ Bindings: WorkerEnv }>, store?: SessionStore) {
  const sessions = (c: WebContext) => store ?? new PostgresSessions(c.env.WENVY_DB.connectionString);
  app.use("/v1/auth/*", dashboardOnly);

  app.post("/v1/auth/magic-link/request", async c => {
    const { email } = requestSchema.parse(await c.req.json().catch(() => null));
    if (!await allow(c, "ip:" + (c.req.header("CF-Connecting-IP") ?? "local"), 30) ||
        !await allow(c, "email:" + email, 5)) {
      return c.json({ error: "rate-limited" }, 429);
    }
    const browser = randomToken();
    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + lifetime * 1000).toISOString();
    const namespace = c.env.AUTH_TOKEN_COORDINATOR;
    const result = await namespace.get(namespace.idFromName(tokenHash)).fetch("https://auth-token/register", {
      method: "POST", body: JSON.stringify({
        tokenHash, email, expiresAt, browserFingerprintHash: await sha256Hex(browser)
      })
    });
    if (!result.ok) return c.json({ error: "sign-in-unavailable" }, 503);
    await c.env.EMAIL_QUEUE.send({
      deliveryId: crypto.randomUUID(), email, token, origin: dashboardOrigin(c), expiresAt
    });
    writeCookie(c, "login", browser, lifetime);
    return c.json({ accepted: true }, 202);
  });

  app.post("/v1/auth/magic-link/consume", async c => {
    const { token } = consumeTokenRequestSchema.parse(await c.req.json().catch(() => null));
    const cookie = getCookie(c, cookieName(c, "login"));
    if (!cookie) return c.json({ error: "browser-mismatch" }, 403);
    const namespace = c.env.AUTH_TOKEN_COORDINATOR;
    const tokenHash = await sha256Hex(token);
    const result = await namespace.get(namespace.idFromName(tokenHash)).fetch("https://auth-token/verify", {
      method: "POST", body: JSON.stringify({ browserFingerprintHash: await sha256Hex(cookie) })
    });
    if (!result.ok) return c.json({ error: "invalid-or-expired-link" }, 409);
    const { email, expiresAt } = await result.json<{ email: string; expiresAt: string }>();
    const session = randomToken();
    const agent = (c.req.header("User-Agent") ?? "Unknown browser").slice(0, 250);
    let issued: boolean;
    try {
      issued = await sessions(c).issue(email, await sha256Hex(session), agent, sessionSeconds, { tokenHash, expiresAt });
    } catch {
      return c.json({ error: "sign-in-unavailable" }, 503);
    }
    if (!issued) return c.json({ error: "invalid-or-expired-link" }, 409);
    writeCookie(c, "session", session, sessionSeconds);
    writeCookie(c, "login", "", 0);
    return c.json({ status: "consumed", consumedAt: new Date().toISOString() });
  });

  app.post("/v1/auth/magic-link/cancel", c => {
    writeCookie(c, "login", "", 0);
    return c.json({ cancelled: true });
  });

  app.get("/v1/auth/sessions", async c => {
    const hash = await sessionHash(c);
    const account = hash && await sessions(c).list(hash);
    if (!account) return c.json({ error: "signed-out" }, 401);
    return c.json(account);
  });

  app.post("/v1/auth/sessions/revoke", async c => {
    const hash = await sessionHash(c);
    if (!hash) return c.json({ error: "signed-out" }, 401);
    const { target } = z.object({ target: z.union([z.enum(["current", "all"]), z.string().uuid()]) })
      .strict().parse(await c.req.json().catch(() => null));
    const result = await sessions(c).revoke(hash, target);
    if (result === "unauthorized") return c.json({ error: "signed-out" }, 401);
    if (result === "missing") return c.json({ error: "session-not-found" }, 404);
    if (result === "current") writeCookie(c, "session", "", 0);
    return c.json({ signedOut: result === "current" });
  });
}
