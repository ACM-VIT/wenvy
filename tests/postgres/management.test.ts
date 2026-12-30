import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@wenvy/domain";
import { createHonoApp } from "../../apps/web-worker/src/worker/hono-app.js";
import { PostgresSessions } from "../../apps/web-worker/src/worker/persistence/postgres/web-sessions.js";
import type { WorkerEnv } from "../../apps/web-worker/src/worker/worker-env.js";

const url = process.env.WENVY_TEST_CLUSTER!;
if (url && !/^postgresql:\/\/wenvy@localhost\/postgres\?host=\/tmp\/wenvy-pg\.[A-Za-z0-9]+$/u.test(url)) {
  throw new Error("Use pnpm test:postgres with its disposable cluster");
}
const sql = (...args: string[]) => execFileSync("psql", [url, "-XAtq", "-v", "ON_ERROR_STOP=1", ...args],
  { encoding: "utf8" }).trim();
const app = createHonoApp();
const mail = new Map<string, string>();
const env = {
  WENVY_DB: { connectionString: url },
  EMAIL_QUEUE: { send: async (msg: { email: string; token: string }) => mail.set(msg.email, msg.token) }
} as unknown as WorkerEnv;
const email = (user: string) => user + "@example.test";
const address = "https://api.wenvy.dev/v1/manage/";
const origin = "https://dash.wenvy.dev";
function request(user: string, path: string, data?: object) {
  return app.request(address + path, {
    headers: { origin, cookie: "__Host-wenvy-session=" + user, "Content-Type": "application/json" },
    ...(data && { method: "POST", body: JSON.stringify(data) })
  }, env);
}
async function call(user: string, path: string, data?: object, status = 200) {
  const response = await request(user, path, data);
  const body = await response.json() as Record<string, any>;
  expect(response.status, path + " " + JSON.stringify(body)).toBe(status);
  return body;
}
async function create(slug: string, founder = "owner") {
  const org = await call(founder, "organizations", { name: slug, slug });
  const team = await call(founder, "teams", { name: slug, slug, organizationId: org.id });
  return { organizationId: org.id as string, teamId: team.id as string };
}
async function invite(scope: object, user: string, role: string, issuer = "owner") {
  const invitation = await call(issuer, "invitations", { ...scope, role, email: email(user) });
  expect(invitation).not.toHaveProperty("token");
  return { token: mail.get(email(user))!, invitationId: invitation.id };
}
async function join(scope: object, user: string, role: string) {
  const { token } = await invite(scope, user, role);
  return call(user, "invitations/accept", { token });
}

describe.skipIf(!url)("management on migrated PostgreSQL", () => {
  beforeAll(async () => {
    for (const file of readdirSync("migrations/postgres").sort()) {
      if (file.endsWith(".sql")) sql("-f", "migrations/postgres/" + file);
    }
    const sessions = new PostgresSessions(url);
    for (const user of ["owner", "viewer", "editor", "admin", "other"]) {
      expect(await sessions.issue(email(user), await sha256Hex(user), "test", 3600)).toBe(true);
    }
  });

  it("restricts web routes and binds invitations to one verified identity and scope", async () => {
    await call("missing", "organizations", undefined, 401);
    expect((await app.request(address + "organizations")).status).toBe(403);
    const scope = await create("invites");
    const { token } = await invite(scope, "viewer", "viewer");
    await call("other", "invitations/accept", { token }, 409);
    await call("viewer", "invitations/accept", { token, role: "owner" }, 400);
    const attempts = await Promise.all([1, 2].map(() => request("viewer", "invitations/accept", { token })));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await call("owner", "members?" + new URLSearchParams(scope))).members).toHaveLength(2);
    const second = await invite(scope, "viewer", "admin");
    await call("viewer", "invitations/accept", { token: second.token }, 409);
    const cancelled = await invite(scope, "other", "editor");
    await call("owner", "invitations/cancel", { organizationId: scope.organizationId, invitationId: cancelled.invitationId });
    await call("other", "invitations/accept", { token: cancelled.token }, 409);
    const expired = await invite(scope, "other", "editor");
    sql("-c", "UPDATE invites SET expires_at=now() WHERE id='" + expired.invitationId + "'");
    await call("other", "invitations/accept", { token: expired.token }, 409);
    expect(sql("-c", "SELECT count(*) FROM invites WHERE token_hash='" + token + "'")).toBe("0");
  });

  it("separates team and organization authority, rechecks grantors and audits changes", async () => {
    const scope = await create("roles");
    const foreign = await create("foreign", "other");
    const org = { organizationId: scope.organizationId };
    await call("owner", "teams", { ...org, name: "Private", slug: "private" });
    const viewer = await join(scope, "viewer", "viewer");
    await join(scope, "editor", "editor");
    const admin = await join(scope, "admin", "admin");
    const change = { ...scope, userId: viewer.userId, role: "editor" };
    for (const user of ["viewer", "editor"]) {
      await call(user, "members/role", change, 403);
      await call(user, "invitations", { ...scope, email: email("other"), role: "viewer" }, 403);
      expect((await call(user, "teams?organizationId=" + scope.organizationId)).teams).toHaveLength(1);
    }
    await call("admin", "members/role", change);
    await call("admin", "members/role", { ...change, role: "owner" }, 403);
    await call("admin", "teams", { ...org, name: "Denied", slug: "denied" }, 403);
    await call("admin", "teams?organizationId=" + foreign.organizationId, undefined, 403);
    await call("owner", "invitations", { ...scope, teamId: foreign.teamId, email: email("other"), role: "editor" }, 403);
    const pending = await invite(scope, "other", "viewer", "admin");
    await call("owner", "members/role", { ...scope, userId: admin.userId, role: "editor" });
    await call("other", "invitations/accept", { token: pending.token }, 403);
    expect(sql("-c", "SELECT result FROM audit_events WHERE actor_user_id='" + admin.userId +
      "' AND target_id='" + viewer.userId + "' AND action='member.role' ORDER BY result")).toBe("denied\nsuccess");
  });

  it.each(["organization", "team"])("serializes concurrent %s owner demotions", async level => {
    const team = await create("race-" + level);
    const scope = level === "team" ? team : { organizationId: team.organizationId };
    const peer = await join(scope, "other", "owner");
    const owner = (await call("owner", "members?" + new URLSearchParams(scope))).members
      .find((m: { userId: string }) => m.userId !== peer.userId);
    const demote = (user: string, userId: string) => request(user, "members/role",
      { ...scope, userId, role: level === "team" ? "viewer" : "member" });
    const results = await Promise.all([demote("owner", owner.userId), demote("other", peer.userId)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  });
});
