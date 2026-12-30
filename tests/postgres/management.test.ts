import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@wenvy/domain";
import { dispatchInvitationMail } from "../../apps/web-worker/src/worker/persistence/postgres/invitation-mail.js";
import { createHonoApp } from "../../apps/web-worker/src/worker/hono-app.js";
import { PostgresSessions } from "../../apps/web-worker/src/worker/persistence/postgres/web-sessions.js";
import { PostgresRepoMetadataRepository } from "../../apps/web-worker/src/worker/persistence/postgres/repo-metadata-repository.js";
import { PostgresServiceAccountTokenRepository } from "../../apps/web-worker/src/worker/persistence/postgres/service-account-token-repository.js";
import type { WorkerEnv } from "../../apps/web-worker/src/worker/worker-env.js";

const url = process.env.WENVY_TEST_CLUSTER!;
if (url && !/^postgresql:\/\/wenvy@localhost\/postgres\?host=\/tmp\/wenvy-pg\.[A-Za-z0-9]+$/u.test(url)) {
  throw new Error("Use pnpm test:postgres with its disposable cluster");
}
const sql = (...args: string[]) => execFileSync("psql", [url, "-XAtq", "-v", "ON_ERROR_STOP=1", ...args],
  { encoding: "utf8" }).trim();
const app = createHonoApp();
const mail = new Map<string, string>();
const sendCounts = new Map<string, number>();
let queueUnavailable = false;
const env = {
  WENVY_DB: { connectionString: url },
  AUDIT_QUEUE: { send: async () => {} },
  REPO_BRANCH_COORDINATOR: {
    idFromName: (name: string) => name,
    get: () => ({ fetch: async () => Response.json({ passedAuthorization: true }) })
  },
  RATE_LIMIT_COORDINATOR: {
    idFromName: (key: string) => key,
    get: (key: string) => ({
      fetch: async (_url: string, { body }: { body: string }) => {
        const { limit } = JSON.parse(body);
        const count = (sendCounts.get(key) ?? 0) + 1;
        sendCounts.set(key, count);
        return new Response(null, { status: count <= limit ? 200 : 429 });
      }
    })
  },
  EMAIL_QUEUE: { send: async (msg: { email: string; token: string }) => {
    if (queueUnavailable) throw new Error("fixture: queue unavailable");
    mail.set(msg.email, msg.token);
  } }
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
      if (file.startsWith("0007-")) {
        sql("-c", `INSERT INTO commits VALUES ('commit_legacy_123456','git_acm_wenvy',now());
          INSERT INTO blobs VALUES ('blob_legacy','r2','legacy-key',repeat('a',64),10,now());
          INSERT INTO snapshots VALUES ('commit_legacy_123456','blob_legacy',1,now());
          INSERT INTO branches VALUES ('git_acm_wenvy','main','commit_legacy_123456',now(),now());`);
      }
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

  it("creates exactly one session for concurrent redemptions of the same login link", async () => {
    const sessions = new PostgresSessions(url);
    const tokenHash = await sha256Hex("redemption-fixture");
    const login = { tokenHash, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const emailAddress = "redemption@example.test";
    const [first, second] = await Promise.all([
      sessions.issue(emailAddress, "redemption-first", "agent", 3600, login),
      sessions.issue(emailAddress, "redemption-second", "agent", 3600, login)
    ]);
    expect(Number(first) + Number(second)).toBe(1);
    const issued = first ? "redemption-first" : "redemption-second";
    expect(await sessions.revoke(issued, "current")).toBe("current");
    expect(await sessions.issue(emailAddress, "redemption-replay", "agent", 3600, login)).toBe(false);
  });

  it("manages scoped CI tokens with overlapping rotation and immediate revocation", async () => {
    const team = await create("ci-owner");
    const foreign = await create("ci-other", "other");
    const repo = await call("owner", "repositories", { ...team, name: "ci" });
    const otherRepo = await call("other", "repositories", { ...foreign, name: "ci" });
    const { organizationId } = team;
    await join(team, "viewer", "admin");
    await call("viewer", "service-accounts", { organizationId, name: "Denied" }, 403);
    const account = await call("owner", "service-accounts", { organizationId, name: "CI" });
    const scope = { organizationId, accountId: account.id };
    const query = new URLSearchParams(scope);
    expect((await call("owner", "service-accounts?organizationId=" + organizationId)).accounts)
      .toMatchObject([{ id: account.id, status: "active" }]);
    await call("other", "service-tokens?" + new URLSearchParams({ ...scope, organizationId: foreign.organizationId }), undefined, 403);

    const grant = {
      ...scope, repoId: repo.id, branches: ["release/*"], capabilities: "pull-only", lifetimeSeconds: 3600
    };
    await call("owner", "service-tokens", { ...grant, branches: ["release*"] }, 400);
    await call("owner", "service-tokens", { ...grant, repoId: otherRepo.id }, 403);
    const first = await call("owner", "service-tokens", grant);
    expect(first.credential).toMatch(/^wvs1_[a-f0-9]{64}$/u);
    expect(sql("-c", "SELECT token_hash FROM service_account_tokens WHERE id='" + first.token.id + "'"))
      .toBe(await sha256Hex(first.credential));
    const access = async (credential: string, action: "pull" | "push/intent", branch = "release/v1", repoId = repo.id) => {
      const path = "https://api.wenvy.dev/v1/repos/" + repoId + "/branches/" + encodeURIComponent(branch) + "/" + action;
      return (await app.request(path, {
        method: "POST", headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json" },
        body: JSON.stringify(action === "pull" ? {} : {
          expectedHead: null, nextCommit: "commit_fixture_000001", idempotencyKey: "retry_fixture_000001"
        })
      }, env)).status;
    };
    expect(await access(first.credential, "pull")).toBe(200);
    expect(await access(first.credential, "push/intent")).toBe(403);
    expect(await access(first.credential, "pull", "main")).toBe(403);
    expect(await access(first.credential, "pull", "release/v1", otherRepo.id)).toBe(401);

    const next = await call("owner", "service-tokens/rotate", { ...scope, tokenId: first.token.id, lifetimeSeconds: 1800 });
    expect(next.token).toMatchObject({ repoId: repo.id, branches: ["release/*"], capabilities: "pull-only" });
    expect(await access(first.credential, "pull")).toBe(200);
    expect(await access(next.credential, "pull")).toBe(200);
    await call("owner", "service-tokens/revoke", { ...scope, tokenId: first.token.id });
    expect(await access(first.credential, "pull")).toBe(403);
    expect(await access(next.credential, "pull")).toBe(200);

    const writer = await call("owner", "service-tokens", { ...grant, capabilities: "push-and-pull" });
    expect(await access(writer.credential, "push/intent")).toBe(200);
    await call("owner", "service-accounts/status", { ...scope, status: "suspended" });
    expect(await access(writer.credential, "pull")).toBe(403);
    expect(await access(next.credential, "pull")).toBe(403);
    await call("owner", "service-tokens", grant, 409);
    await call("owner", "service-accounts/status", { ...scope, status: "active" });
    expect(await access(writer.credential, "pull")).toBe(200);
    expect(await access(first.credential, "pull")).toBe(403);
    sql("-c", "UPDATE service_account_tokens SET expires_at=now() WHERE id='" + writer.token.id + "'");
    expect(await access(writer.credential, "pull")).toBe(403);
    expect((await app.request(address + "service-tokens?" + query, {
      headers: { Origin: origin, Authorization: "Bearer " + next.credential }
    }, env)).status).toBe(401);
    const inventory = JSON.stringify(await call("owner", "service-tokens?" + query));
    expect(inventory).not.toMatch(/wvs1_|credential|token_hash|tokenHash/u);
    const audit = sql("-c", "SELECT action FROM audit_events WHERE target_id='" + next.token.id + "'");
    expect(audit).toBe("service-token.rotate");
  }, 20000);

  it("prunes old inactive sessions without removing active or recently inactive sessions", async () => {
    const sessions = new PostgresSessions(url);
    for (const id of ["old-expired", "old-revoked", "recent-expired", "active"]) {
      await sessions.issue("cleanup@example.test", id, "agent", 3600);
    }
    sql("-c", `UPDATE web_sessions SET expires_at=now()-interval '8 days' WHERE session_token_hash='old-expired';
      UPDATE web_sessions SET revoked_at=now()-interval '8 days' WHERE session_token_hash='old-revoked';
      UPDATE web_sessions SET expires_at=now()-interval '1 day' WHERE session_token_hash='recent-expired'`);
    expect(await sessions.pruneInactive()).toBe(2);
    expect(sql("-c", "SELECT session_token_hash FROM web_sessions WHERE email='cleanup@example.test' ORDER BY 1"))
      .toBe("active\nrecent-expired");
  });

  it("queues mail only for committed invitations and retries when the queue is unavailable", async () => {
    const scope = await create("mail-delivery");
    const recipient = email("delayed");
    const input = { ...scope, email: recipient, role: "viewer" };
    sql("-c", "ALTER TABLE audit_events ADD CONSTRAINT test_rollback CHECK (action <> 'invitation.issue') NOT VALID");
    try {
      await call("owner", "invitations", input, 500);
      expect(mail.has(recipient)).toBe(false);
      expect(sql("-c", "SELECT count(*) FROM invites WHERE email='delayed@example.test'")).toBe("0");
    } finally {
      sql("-c", "ALTER TABLE audit_events DROP CONSTRAINT test_rollback");
    }
    queueUnavailable = true;
    try {
      const { id } = await call("owner", "invitations", input);
      expect(mail.has(recipient)).toBe(false);
      expect(sql("-c", "SELECT invitation_id FROM pending_invitation_mail")).toBe(id);
    } finally {
      queueUnavailable = false;
    }
    await dispatchInvitationMail(env);
    const token = mail.get(recipient);
    expect(token).toBeTruthy();
    await dispatchInvitationMail(env);
    expect(sql("-c", "SELECT count(*) FROM pending_invitation_mail")).toBe("0");
    expect(sql("-c", "SELECT token_hash FROM invites WHERE email='delayed@example.test'")).toBe(await sha256Hex(token!));
  });

  it("limits invitations by recipient across organizations and by sender across recipients", async () => {
    sendCounts.clear();
    const first = await create("limit-first");
    const second = await create("limit-second", "other");
    const recipient = email("rate-target");
    try {
      for (let index = 0; index < 5; index++) {
        await call("owner", "invitations", { ...first, email: recipient, role: "viewer" });
      }
      await call("other", "invitations", { ...second, email: recipient.toUpperCase(), role: "viewer" }, 429);
      for (let index = 5; index < 30; index++) {
        await call("owner", "invitations", { ...first, email: email("fixture-" + index), role: "viewer" });
      }
      await call("owner", "invitations", { ...first, email: email("over-limit"), role: "viewer" }, 429);
      expect(sql("-c", "SELECT count(*) FROM invites WHERE email='rate-target@example.test'")).toBe("5");
      expect(mail.has(email("over-limit"))).toBe(false);
    } finally {
      sendCounts.clear();
    }
  }, 15000);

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

  it("provisions a stable CLI ID, checks team scope and creates a visible empty branch", async () => {
    const scope = await create("catalog");
    const other = await create("elsewhere", "other");
    await join(scope, "admin", "admin");
    await join(scope, "viewer", "viewer");
    const input = { ...scope, name: "backend" };
    await call("viewer", "repositories", input, 403);
    await call("admin", "repositories", { ...scope, name: "../bad" }, 400);
    const { id } = await call("admin", "repositories", input);
    await call("admin", "repositories", input, 409);
    await call("other", "repositories", { ...other, name: "backend" });
    const repo = { ...scope, repoId: id };
    const list = "branches?" + new URLSearchParams(repo);
    await call("other", list, undefined, 403);
    await call("other", "branches", { ...other, repoId: id, name: "main" }, 403);
    await call("viewer", "branches", { ...repo, name: "main" }, 403);
    await call("admin", "branches", { ...repo, name: "dev/../main" }, 400);
    const name = "feature/test";
    await call("admin", "branches", { ...repo, name });
    await call("admin", "branches", { ...repo, name }, 409);
    expect((await call("viewer", list)).branches).toEqual([{ name, headCommit: null }]);
    expect((await call("viewer", "repositories?" + new URLSearchParams(scope))).repositories)
      .toEqual([{ id, name: "backend", archivedAt: null }]);
    const dir = mkdtempSync("/tmp/wenvy-init-");
    try {
      execFileSync("pnpm", ["exec", "tsx", "packages/terminal-client/src/cli-entry.ts",
        "init", "--repo", id, "--branch", name], { env: { ...process.env, WENVY_PROJECT_DIR: dir } });
      expect(JSON.parse(readFileSync(dir + "/.wenvy/config.json", "utf8"))).toMatchObject({ repo: id, branch: name });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  it("keeps commits bound to their original repository across teams", async () => {
    const metadata = new PostgresRepoMetadataRepository(url);
    const commit = "commit_shared_123456";
    const intent = { expectedHead: null, nextCommit: commit, idempotencyKey: "idempotency_shared" };
    const snapshot = {
      ...intent, commit, parentCommit: null, createdAt: new Date().toISOString(),
      objectKey: "primary-key", ciphertextSha256: "a".repeat(64), ciphertextSize: 10, repoKeyVersion: 1
    };
    async function provision(user: string) {
      const team = await create("history-" + user, user);
      const { id } = await call(user, "repositories", { ...team, name: "primary" });
      const ref = { repoId: id, branch: "main" };
      expect((await metadata.createPushIntent(ref, intent)).status).toBe("accepted");
      return ref;
    }
    const first = await provision("owner");
    expect((await metadata.finalizePush(first, snapshot)).status).toBe("committed");
    const second = await provision("other");
    await expect(metadata.finalizePush(second, { ...snapshot, objectKey: "other-key" }))
      .rejects.toThrow("commit-conflict");
    expect((await metadata.pullBranch(first, {})).snapshot?.objectKey).toBe("primary-key");
    expect((await metadata.pullBranch(second, {})).status).toBe("empty");
  });

  it("keeps legacy history private until assigned and protects archived data on both write paths", async () => {
    const team = await create("legacy");
    const repoId = "git_acm_wenvy";
    const scope = { ...team, repoId };
    const list = "branches?" + new URLSearchParams(scope);
    const metadata = new PostgresRepoMetadataRepository(url);
    const tokens = new PostgresServiceAccountTokenRepository(url);
    const ref = { repoId, branch: "main" };
    const tokenHash = await sha256Hex("fixture");
    const lookup = () => tokens.findByTokenHash({ tokenHash, repoId });
    sql("-c", `INSERT INTO service_accounts(id,name,status,created_at)
      VALUES ('account','ci','active',now());
      INSERT INTO service_account_tokens(id,service_account_id,token_hash,scope_type,scope_id,
        allowed_branches,capabilities,created_at)
      VALUES ('token','account','${tokenHash}','repo','${repoId}','["main"]','push_and_pull',now())`);
    await call("owner", list, undefined, 403);
    expect(await lookup()).toBeNull();
    await expect(metadata.pullBranch(ref, {})).rejects.toThrow("unassigned-repository");

    sql("-c", `INSERT INTO repos(id,organization_id,team_id,name)
      VALUES ('${repoId}','${team.organizationId}','${team.teamId}','original')`);
    expect(await lookup()).toBeNull();
    sql("-c", `UPDATE service_accounts SET organization_id=gen_random_uuid()::text WHERE id='account'`);
    expect(await lookup()).toBeNull();
    sql("-c", `UPDATE service_accounts SET organization_id='${team.organizationId}' WHERE id='account'`);
    expect((await lookup())?.policy.capabilities).toBe("push-and-pull");
    const before = await metadata.pullBranch(ref, {});
    expect(before).toMatchObject({ status: "snapshot", snapshot: { objectKey: "legacy-key" } });
    const renamed = await call("owner", "repositories/rename", { ...scope, name: "renamed" });
    expect(renamed.id).toBe(repoId);
    expect(await metadata.pullBranch(ref, {})).toEqual(before);
    const intent = { nextCommit: "commit_legacy_654321", idempotencyKey: "idempotency_123456", expectedHead: before.headCommit };
    expect((await metadata.createPushIntent(ref, intent)).status).toBe("accepted");
    await call("owner", "repositories/archive", scope);
    expect((await lookup())?.policy.capabilities).toBe("pull-only");
    await call("owner", "repositories/rename", { ...scope, name: "again" }, 409);
    await call("owner", "branches", { ...scope, name: "main2" }, 409);
    await expect(metadata.createPushIntent(ref, intent)).rejects.toThrow("repository-archived");
    await expect(metadata.finalizePush(ref, {
      ...intent, commit: intent.nextCommit, parentCommit: before.headCommit, createdAt: new Date().toISOString(),
      objectKey: "new", ciphertextSha256: "b".repeat(64), ciphertextSize: 20, repoKeyVersion: 1
    })).rejects.toThrow("repository-archived");
    for (const path of ["repos/" + repoId + "/branches/main/push/intent",
      "repos/" + repoId + "/branches/main/push/commit", "blobs/commit_legacy_654321"]) {
      const response = await app.request("https://api.wenvy.dev/v1/" + path, {
        method: path.startsWith("blobs/") ? "PUT" : "POST",
        headers: { Authorization: "Bearer fixture", "x-wenvy-repo-id": repoId, "x-wenvy-branch": "main" }
      }, env);
      expect(response.status).toBe(403);
    }
    expect((await call("owner", list)).branches).toEqual([{ name: "main", headCommit: before.headCommit }]);
    expect(await metadata.pullBranch(ref, {})).toEqual(before);
  });
});
