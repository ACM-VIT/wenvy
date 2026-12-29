import { afterEach, expect, it, vi } from "vitest";
import { createHonoApp } from "../../apps/web-worker/src/worker/hono-app.js";
import { AuthTokenCoordinator } from "../../apps/web-worker/src/worker/durable-objects/auth-token-coordinator.js";
import { RateLimitCoordinator } from "../../apps/web-worker/src/worker/durable-objects/rate-limit-coordinator.js";
import { sendLoginMail } from "../../apps/web-worker/src/worker/queue-consumers/login-mail.js";
import type { WorkerEnv } from "../../apps/web-worker/src/worker/worker-env.js";

function namespace(Coordinator: typeof AuthTokenCoordinator | typeof RateLimitCoordinator) {
  const objects = new Map<string, InstanceType<typeof Coordinator>>();
  return {
    idFromName: (key: string) => key,
    get(key: string) {
      if (!objects.has(key)) {
        const data = new Map();
        let lock = Promise.resolve();
        const storage = {
          get: (k: string) => data.get(k),
          put: (k: string, value: unknown) => data.set(k, value),
          setAlarm: vi.fn(),
          transaction(fn: (tx: unknown) => Promise<unknown>) {
            const result = lock.then(() => fn(storage));
            lock = result.then(() => {});
            return result;
          }
        };
        objects.set(key, new Coordinator({ storage } as unknown as DurableObjectState, {}));
      }
      return { fetch: (url: string, init: RequestInit) => objects.get(key)!.fetch(new Request(url, init)) };
    }
  };
}

export function loginHarness() {
  const app = createHonoApp();
  const send = vi.fn(async (_msg: unknown) => {});
  const env = {
    AUTH_TOKEN_COORDINATOR: namespace(AuthTokenCoordinator),
    RATE_LIMIT_COORDINATOR: namespace(RateLimitCoordinator),
    EMAIL_QUEUE: { send },
    RESEND_API_KEY: "disposable",
    LOGIN_FROM: "example@example.test"
  } as unknown as WorkerEnv;
  const post = (action: string, body: unknown, cookie = "", origin = "https://dash.wenvy.dev") =>
    app.request("https://api.wenvy.dev/v1/auth/magic-link/" + action, {
      method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body)
    }, env);
  const request = () => post("request", { email: "test@example.test" });
  return { post, env, send, request };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("binds a queued link to the initiating cookie and redeems it once under contention", async () => {
  const { post, env, send, request } = loginHarness();
  const result = await request();
  expect(result.status).toBe(202);
  expect(await result.json()).toEqual({ accepted: true });
  expect(result.headers.get("access-control-allow-credentials")).toBe("true");
  const header = result.headers.get("set-cookie")!;
  expect(header).toMatch(/__Host-wenvy-login=.*Secure.*HttpOnly|__Host-wenvy-login=.*HttpOnly.*Secure/i);
  const browser = header.split(";")[0]!;
  let mail = "";
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    mail = JSON.parse(options.body).text;
    return new Response("{}");
  }));
  const msg = { body: send.mock.calls[0]![0], ack: vi.fn(), retry: vi.fn(), attempts: 1 };
  await sendLoginMail({ messages: [msg] } as unknown as MessageBatch<unknown>, env);
  expect(msg.ack).toHaveBeenCalledOnce();
  const token = mail.split("#login=")[1]!;
  expect((await post("consume", { token }, browser, "https://wenvy.dev")).status).toBe(403);
  expect((await post("consume", { token }, "__Host-wenvy-login=wrong")).status).toBe(409);
  const redeem = () => post("consume", { token }, browser);
  const results = await Promise.all([redeem(), redeem()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  for (const response of results) expect(await response.text()).not.toContain("example.test");
});

it("expires links and throttles requests independently of account existence", async () => {
  vi.useFakeTimers();
  const { post, request, send } = loginHarness();
  const first = await request();
  for (let i = 1; i < 5; i++) expect((await request()).status).toBe(202);
  expect((await request()).status).toBe(429);
  vi.advanceTimersByTime(601000);
  const { token } = send.mock.calls[0]![0] as { token: string };
  expect((await post("consume", { token }, first.headers.get("set-cookie")!.split(";")[0])).status).toBe(409);
});

it("keeps the provider idempotency key on retry and reports only safe terminal metadata", async () => {
  const { env, send, request } = loginHarness();
  await request();
  const deliveries = new Set();
  const sink = vi.fn(async (_url, opts) => {
    deliveries.add(opts.headers.get("Idempotency-Key"));
    if (deliveries.size === 1 && sink.mock.calls.length === 1) throw Error("timeout");
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", sink);
  const msg = { id: "fixture", attempts: 1, body: send.mock.calls[0]![0], retry: vi.fn(), ack: vi.fn() };
  const deliver = () => sendLoginMail({ messages: [msg] } as unknown as MessageBatch<unknown>, env);
  await deliver();
  expect(msg.retry).toHaveBeenCalledOnce();
  await deliver();
  expect(deliveries.size).toBe(1);
  expect(msg.ack).toHaveBeenCalledOnce();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  sink.mockResolvedValueOnce(new Response("sensitive data", { status: 400 }));
  await deliver();
  expect(log.mock.calls).toEqual([["mail.delivery.failed", { messageId: "fixture", status: 400 }]]);
});
