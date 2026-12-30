import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deviceMessage, deviceNamespace, sha256Hex } from "@wenvy/domain";
import { createHonoApp } from "../../apps/web-worker/src/worker/hono-app.js";
import { PostgresSessions } from "../../apps/web-worker/src/worker/persistence/postgres/web-sessions.js";
import type { AuditEventMessage, WorkerEnv } from "../../apps/web-worker/src/worker/worker-env.js";

const cluster = process.env.WENVY_TEST_CLUSTER;
const app = createHonoApp();
const api = "https://api.wenvy.dev";
const origin = "https://dash.wenvy.dev";
const url = cluster?.replace("/postgres?", "/devices?") ?? "";
const sql = (...args: string[]) => execFileSync("psql", [url, "-XAtq", "-v", "ON_ERROR_STOP=1", ...args],
  { encoding: "utf8" }).trim();
const events: AuditEventMessage[] = [];
const env = {
  WENVY_DB: { connectionString: url },
  RATE_LIMIT_COORDINATOR: { idFromName: String, get: () => ({ fetch: async () => new Response() }) },
  AUDIT_QUEUE: { send: async (event: AuditEventMessage) => events.push(event) },
  REPO_BRANCH_COORDINATOR: { idFromName: String, get: () => ({
    fetch: async () => Response.json({ status: "empty", headCommit: null, snapshot: null })
  }) }
} as unknown as WorkerEnv;

let dir: string;
function identity(name: string) {
  const path = dir + "/" + name;
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path]);
  const publicKey = readFileSync(path + ".pub", "utf8").split(" ", 2).join(" ");
  const fingerprint = execFileSync("ssh-keygen", ["-lf", path + ".pub"], { encoding: "utf8" }).split(" ")[1]!;
  return { path, publicKey, fingerprint };
}
type Identity = ReturnType<typeof identity>;
const web = (path: string, data: object, user = "alice") => app.request(api + "/v1/manage/" + path, {
  method: "POST", headers: { origin, cookie: "__Host-wenvy-session=" + user, "content-type": "application/json" },
  body: JSON.stringify(data)
}, env);
const cli = (path: string, data?: object, token = "") => app.request(api + "/v1/" + path, {
  headers: { "content-type": "application/json", authorization: "Bearer " + token },
  ...(data && { method: "POST", body: JSON.stringify(data) })
}, env);
async function proof(key: Identity, purpose: "enroll" | "login", signer = key) {
  const start = await cli("cli/challenges", { purpose, publicKey: key.publicKey });
  expect(start.status).toBe(200);
  const { challenge } = await start.json() as { challenge: string };
  const signed = execFileSync("ssh-keygen", ["-Y", "sign", "-q", "-n", deviceNamespace, "-f", signer.path, "-"], {
    input: deviceMessage(api, purpose, key.fingerprint, challenge), encoding: "utf8"
  });
  return { challenge, signature: signed.trim().split("\n").slice(1, -1).join("") };
}
async function enroll(key: Identity) {
  const response = await cli("cli/prove", await proof(key, "enroll"));
  expect(response.status).toBe(200);
  const enrollment = await response.json() as { code: string; fingerprint: string };
  expect(enrollment.fingerprint).toBe(key.fingerprint);
  const data = { ...enrollment, label: "Laptop" };
  expect((await web("devices", data, "anonymous")).status).toBe(401);
  expect((await web("devices/preview", { code: enrollment.code })).status).toBe(200);
  expect((await web("devices", data)).status).toBe(200);
  expect((await web("devices", data, "bob")).status).toBe(409);
}
async function login(key: Identity) {
  const input = await proof(key, "login");
  const results = await Promise.all([cli("cli/prove", input), cli("cli/prove", input)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  return (await results.find(r => r.ok)!.json() as { token: string }).token;
}

describe.skipIf(!cluster)("CLI device sessions", () => {
  beforeAll(async () => {
    if (!cluster || !/^postgresql:\/\/wenvy@localhost\/postgres\?host=\/tmp\/wenvy-pg\.[A-Za-z0-9]+$/u.test(cluster)) {
      throw new Error("Use the disposable test cluster");
    }
    dir = mkdtempSync("/tmp/wenvy-devices-");
    execFileSync("psql", [cluster, "-X", "-v", "ON_ERROR_STOP=1", "-c", "CREATE DATABASE devices"]);
    for (const file of readdirSync("migrations/postgres").sort()) {
      if (file.endsWith(".sql")) sql("-f", "migrations/postgres/" + file);
    }
    for (const name of ["alice", "bob"]) {
      await new PostgresSessions(url).issue(name + "@example.test", await sha256Hex(name), "test", 600);
    }
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("rejects unsupported, unregistered, mismatched, replayed and expired proofs", async () => {
    expect((await cli("cli/challenges", { purpose: "login", publicKey: "ssh-rsa AAAA" })).status).toBe(400);
    const key = identity("pending");
    expect((await cli("cli/prove", await proof(key, "login"))).status).toBe(401);
    const wrong = await proof(key, "enroll", identity("other"));
    expect((await cli("cli/prove", wrong)).status).toBe(401);
    expect(sql("-c", "SELECT count(*) FROM device_challenges")).toBe("0");
    const expired = await proof(key, "enroll");
    sql("-c", "UPDATE device_challenges SET expires_at=now()");
    expect((await cli("cli/prove", expired)).status).toBe(401);
    const valid = await proof(key, "enroll");
    const issued = await cli("cli/prove", valid);
    expect(issued.status).toBe(200);
    expect((await cli("cli/prove", valid)).status).toBe(401);
    const enrollment = await issued.json() as { code: string; fingerprint: string };
    expect((await web("devices", { ...enrollment, fingerprint: identity("mismatch").fingerprint, label: "x" })).status).toBe(409);
    sql("-c", "UPDATE device_enrollments SET expires_at=now()");
    expect((await web("devices", { ...enrollment, label: "x" })).status).toBe(409);
  });

  it("attributes sync to a device, rechecks membership and revokes only that key's sessions", async () => {
    const first = identity("first");
    const second = identity("second");
    await enroll(first);
    await enroll(second);
    const a = await login(first);
    const a2 = await login(first);
    const b = await login(second);
    const org = await (await web("organizations", { name: "Tests", slug: "tests" })).json() as { id: string; userId: string };
    const team = await (await web("teams", { name: "Tests", slug: "tests", organizationId: org.id })).json() as { id: string };
    const repo = await (await web("repositories", { name: "test", organizationId: org.id, teamId: team.id })).json() as { id: string };
    const branch = "repos/" + repo.id + "/branches/main/";
    const pull = async (token: string) => (await cli(branch + "pull", {}, token)).status;
    const service = "independent-ci";
    sql("-c", `INSERT INTO service_accounts(id,name,organization_id,status,created_at)
      VALUES ('ci','test','` + org.id + `','active',now());
      INSERT INTO service_account_tokens(id,service_account_id,token_hash,scope_type,scope_id,allowed_branches,capabilities,created_at)
      VALUES ('token','ci','` + await sha256Hex(service) + `','repo','` + repo.id + `','["main"]','pull_only',now())`);
    const access = async (token: string, repoId: string) =>
      cli("repos/" + repoId + "/branches/main/access", undefined, token);
    expect(await (await access(a, repo.id)).json()).toEqual({ pull: true, push: true });
    expect(await (await access(service, repo.id)).json()).toEqual({ pull: true, push: false });
    expect(await (await access(service, "unknown")).json()).toEqual({ pull: false, push: false });
    expect(await (await access(a, "unknown")).json()).toEqual({ pull: false, push: false });
    expect((await access("bad", repo.id)).status).toBe(401);
    expect(await pull(a)).toBe(200);
    const deviceId = sql("-c", "SELECT id FROM user_ssh_keys WHERE fingerprint='" + first.fingerprint + "'");
    expect(events.at(-1)).toMatchObject({ actorType: "user", actorUserId: org.userId, metadata: { deviceId } });
    expect(sql("-c", "SELECT count(*) FROM audit_events WHERE action='device.login' AND actor_user_id='" +
      org.userId + "' AND target_id='" + deviceId + "'")).toBe("2");
    sql("-c", "UPDATE team_members SET role='viewer'");
    expect((await cli(branch + "push/intent", {}, b)).status).toBe(403);
    expect((await web("devices/revoke", { fingerprint: first.fingerprint }, "bob")).status).toBe(409);
    expect((await cli("cli/devices/revoke", { fingerprint: first.fingerprint }, b)).status).toBe(200);
    expect(await pull(a)).toBe(401);
    expect(await pull(a2)).toBe(401);
    expect((await cli("cli/prove", await proof(first, "login"))).status).toBe(401);
    expect(await pull(b)).toBe(200);
    expect(await pull(service)).toBe(200);
    expect(events.at(-1)).toMatchObject({ actorType: "service-account", actorServiceAccountId: "ci" });
    const list = await (await cli("cli/devices", undefined, b)).json() as { devices: { revokedAt: string | null }[] };
    expect(list.devices.map(d => !!d.revokedAt)).toEqual([true, false]);
    sql("-c", "UPDATE team_members SET status='removed'");
    expect(await pull(b)).toBe(403);
    expect((await cli("cli/logout", {}, b)).status).toBe(200);
    expect((await cli("cli/devices", undefined, b)).status).toBe(401);
    const expired = await login(second);
    sql("-c", "UPDATE cli_sessions SET expires_at=now()");
    expect((await cli("cli/devices", undefined, expired)).status).toBe(401);
    expect(JSON.stringify(events)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(events)).not.toContain(b);
  });
});
