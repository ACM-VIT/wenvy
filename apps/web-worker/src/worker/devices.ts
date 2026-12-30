import type { Hono } from "hono";
import { confirmDevice, deviceChallenge, deviceCode, deviceFingerprint, deviceProof } from "@wenvy/contracts";
import { sha256Hex } from "@wenvy/domain";
import { allow, type WebContext } from "./magic-link.js";
import { manage } from "./management.js";
import { AccessError, audit } from "./persistence/postgres/access.js";
import {
  currentDevice, enrollDevice, getDevices, issueChallenge, provePossession, revokeDevice
} from "./persistence/postgres/devices.js";
import { transaction } from "./persistence/postgres/web-sessions.js";
import type { WorkerEnv } from "./worker-env.js";

async function withDevice(c: WebContext, operation: "list" | "logout" | "revoke", fingerprint?: string) {
  const token = /^Bearer (wd1_[0-9a-f]{64})$/iu.exec(c.req.header("Authorization") ?? "")?.[1];
  if (!token) return c.json({ error: "device-login-required" }, 401);
  const hash = await sha256Hex(token);
  return transaction(c.env.WENVY_DB.connectionString, async db => {
    const actor = await currentDevice(db, hash);
    if (!actor) return c.json({ error: "device-login-required" }, 401);
    const { userId, deviceId } = actor;
    if (operation === "list") return c.json(await getDevices(db, userId));
    let id = deviceId;
    if (operation === "logout") {
      await db.query("DELETE FROM cli_sessions WHERE token_hash=$1", [hash]);
    } else {
      const target = await revokeDevice(db, userId, fingerprint!);
      if (!target) return c.json({ error: "missing-active-device" }, 409);
      id = target.id;
    }
    await audit({ db, userId }, "device." + operation, { type: "device", id, metadata: { deviceId } }, "success");
    return c.json({ ok: true });
  });
}

export function registerDevices(app: Hono<{ Bindings: WorkerEnv }>) {
  app.use("/v1/cli/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (new URL(c.req.url).protocol !== "https:") return c.json({ error: "https-required" }, 403);
    if (c.req.method === "POST" && c.req.header("Content-Type")?.split(";")[0] !== "application/json") {
      return c.json({ error: "expected-json" }, 400);
    }
    return next();
  });
  app.post("/v1/cli/challenges", async c => {
    const input = deviceChallenge.parse(await c.req.json().catch(() => null));
    if (!await allow(c, "device:" + (c.req.header("CF-Connecting-IP") ?? "local"), 60)) {
      return c.json({ error: "rate-limited" }, 429);
    }
    const issued = await transaction(c.env.WENVY_DB.connectionString,
      db => issueChallenge(db, input.purpose, input.publicKey));
    return issued ? c.json(issued) : c.json({ error: "invalid-ed25519-key" }, 400);
  });
  app.post("/v1/cli/prove", async c => {
    const input = deviceProof.parse(await c.req.json().catch(() => null));
    const result = await transaction(c.env.WENVY_DB.connectionString,
      db => provePossession(db, new URL(c.req.url).origin, input.challenge, input.signature));
    return result ? c.json(result) : c.json({ error: "invalid-proof-or-unregistered-device" }, 401);
  });
  app.get("/v1/cli/devices", c => withDevice(c, "list"));
  app.post("/v1/cli/logout", c => withDevice(c, "logout"));
  app.post("/v1/cli/devices/revoke", async c => {
    const { fingerprint } = deviceFingerprint.parse(await c.req.json().catch(() => null));
    return withDevice(c, "revoke", fingerprint);
  });

  // These endpoints share dashboard origin checks and the web session with management.
  app.get("/v1/manage/devices", c => manage(c, "device.list", { type: "user", id: "self" },
    actor => getDevices(actor.db, actor.userId)));
  app.post("/v1/manage/devices/preview", async c => {
    const { code } = deviceCode.parse(await c.req.json().catch(() => null));
    const target = { type: "device", id: "pending" };
    return manage(c, "device.preview", target, async ({ db }) => {
      const key = (await db.query(
        "SELECT fingerprint FROM device_enrollments WHERE code_hash=$1 AND expires_at>clock_timestamp()",
        [await sha256Hex(code)])).rows[0];
      if (!key) throw new AccessError(409, "invalid-enrollment");
      target.id = key.fingerprint;
      return key;
    });
  });
  app.post("/v1/manage/devices", async c => {
    const { code, fingerprint, label } = confirmDevice.parse(await c.req.json().catch(() => null));
    const target = { type: "device", id: fingerprint, metadata: { fingerprint } };
    return manage(c, "device.enroll", target, async ({ db, userId }) => {
      const key = await enrollDevice(db, userId, code, fingerprint, label);
      target.id = key.id;
      return { fingerprint, label };
    });
  });
  app.post("/v1/manage/devices/revoke", async c => {
    const { fingerprint } = deviceFingerprint.parse(await c.req.json().catch(() => null));
    const target = { type: "device", id: fingerprint, metadata: { fingerprint } };
    return manage(c, "device.revoke", target, async ({ db, userId }) => {
      const key = await revokeDevice(db, userId, fingerprint);
      if (!key) throw new AccessError(409, "missing-active-device");
      target.id = key.id;
      return { revoked: true };
    });
  });
}
