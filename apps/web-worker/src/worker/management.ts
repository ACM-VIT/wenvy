import type { Hono } from "hono";
import type { z } from "zod";
import { sha256Hex } from "@wenvy/domain";
import {
  cancelInvitation, changeRole, consumeTokenRequestSchema, createOrganization, createTeam,
  issueInvitation, memberScope, organizationScope, createRepository, renameRepository,
  teamScope, repositoryScope, createBranch
} from "@wenvy/contracts";
import { allow, dashboardOnly, dashboardOrigin, randomToken, sessionHash, type WebContext } from "./magic-link.js";
import { currentWebSession, transaction } from "./persistence/postgres/web-sessions.js";
import {
  AccessError, audit, listTeams, lockOrganization, members, redeemInvitation, requireRole,
  setRole, type Actor, type AuditTarget
} from "./persistence/postgres/access.js";
import {
  listRepositories, provisionRepository, updateRepository, listBranches, provisionBranch
} from "./persistence/postgres/repo-metadata-repository.js";
import { dispatchInvitationMail } from "./persistence/postgres/invitation-mail.js";
import type { WorkerEnv } from "./worker-env.js";

export async function manage(c: WebContext, action: string, target: AuditTarget,
  run: (actor: Actor) => Promise<object>) {
  const hash = await sessionHash(c);
  if (!hash) return c.json({ error: "signed-out" }, 401);
  return transaction(c.env.WENVY_DB.connectionString, async db => {
    const session = await currentWebSession(db, hash);
    if (!session) return c.json({ error: "signed-out" }, 401);
    const actor = { db, userId: session.user_id, email: session.email };
    const write = c.req.method === "POST";
    if (write) await db.query("SAVEPOINT mutation");
    try {
      const result = await run(actor);
      if (write) await audit(actor, action, target, "success");
      return c.json(result);
    } catch (error) {
      const failure = error instanceof AccessError ? error :
        error instanceof Error && "code" in error && error.code === "23505" ?
          new AccessError(409, "already-exists") : null;
      if (!failure) throw error;
      if (write) {
        await db.query("ROLLBACK TO SAVEPOINT mutation");
        await audit(actor, action, target, failure.status === 403 ? "denied" : "failed");
      }
      return c.json({ error: failure.message }, failure.status);
    }
  });
}

async function body<T>(c: WebContext, schema: z.ZodType<T>) {
  return schema.parse(await c.req.json().catch(() => null));
}

export function registerManagement(app: Hono<{ Bindings: WorkerEnv }>) {
  app.use("/v1/manage/*", dashboardOnly);

  app.get("/v1/manage/organizations", c =>
    manage(c, "organization.list", { type: "user", id: "self" }, async ({ db, userId }) => ({
      organizations: (await db.query(
        `SELECT o.id, o.name, o.slug, m.role FROM organizations o JOIN organization_members m
         ON o.id=m.organization_id WHERE m.user_id=$1 AND m.status='active' AND o.deleted_at IS NULL
         ORDER BY o.slug`, [userId])).rows
    })));

  app.post("/v1/manage/organizations", async c => {
    const { name, slug } = await body(c, createOrganization);
    const id = crypto.randomUUID();
    return manage(c, "organization.create", { type: "organization", id, organizationId: id }, async ({ db, userId }) => {
      await db.query("INSERT INTO organizations(id,name,slug,created_by) VALUES ($1,$2,$3,$4)", [id, name, slug, userId]);
      await db.query("INSERT INTO organization_members(organization_id,user_id,role) VALUES ($1,$2,'owner')", [id, userId]);
      return { id, name, slug, userId, role: "owner" };
    });
  });

  app.get("/v1/manage/teams", c => {
    const scope = organizationScope.parse(c.req.query());
    return manage(c, "team.list", { type: "organization", id: scope.organizationId },
      async actor => ({ teams: await listTeams(actor, scope) }));
  });

  app.post("/v1/manage/teams", async c => {
    const input = await body(c, createTeam);
    const { name, slug, organizationId } = input;
    const id = crypto.randomUUID();
    return manage(c, "team.create", { type: "team", id, organizationId }, async actor => {
      await lockOrganization(actor.db, organizationId);
      await requireRole(actor, input, "admin");
      await actor.db.query("INSERT INTO teams(organization_id,id,name,slug,created_by) VALUES ($1,$2,$3,$4,$5)",
        [organizationId, id, name, slug, actor.userId]);
      await actor.db.query("INSERT INTO team_members(organization_id,team_id,user_id,role) VALUES ($1,$2,$3,'owner')",
        [organizationId, id, actor.userId]);
      return { id, name, slug, role: "owner" };
    });
  });

  app.get("/v1/manage/members", c => {
    const scope = memberScope.parse(c.req.query());
    return manage(c, "member.list", { type: "organization", id: scope.organizationId },
      async actor => ({ members: await members(actor, scope) }));
  });

  app.post("/v1/manage/members/role", async c => {
    const input = await body(c, changeRole);
    const target = { type: "user", id: input.userId, organizationId: input.organizationId,
      metadata: { teamId: "teamId" in input ? input.teamId : null, role: input.role } };
    return manage(c, "member.role", target, actor => setRole(actor, input, target));
  });

  app.post("/v1/manage/invitations", async c => {
    const input = await body(c, issueInvitation);
    const { organizationId, email, role } = input;
    const teamId = "teamId" in input ? input.teamId : undefined;
    const id = crypto.randomUUID();
    const response = await manage(c, "invitation.issue", { type: "invitation", id, organizationId, metadata: { teamId, role } },
      async actor => {
        await lockOrganization(actor.db, organizationId);
        await requireRole(actor, input, role === "owner" ? "owner" : "admin");
        if (!await allow(c, "invite:sender:" + actor.userId, 30) ||
            !await allow(c, "invite:recipient:" + email, 5)) {
          throw new AccessError(429, "invitation-rate-limited");
        }
        const token = randomToken();
        const result = await actor.db.query(
          `INSERT INTO invites(id,organization_id,team_id,email,role,token_hash,expires_at,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,now()+interval '7 days',$7) RETURNING expires_at`,
          [id, organizationId, teamId, email, role, await sha256Hex(token), actor.userId]);
        const expiresAt = result.rows[0].expires_at.toISOString();
        await actor.db.query(
          "INSERT INTO pending_invitation_mail(invitation_id,token,origin) VALUES ($1,$2,$3)",
          [id, token, dashboardOrigin(c)]);
        return { id, expiresAt };
      });
    if (response.ok) {
      await dispatchInvitationMail(c.env, id).catch(() => console.warn("invitation.dispatch.failed", { invitationId: id }));
    }
    return response;
  });

  app.post("/v1/manage/invitations/cancel", async c => {
    const { organizationId, invitationId: id } = await body(c, cancelInvitation);
    return manage(c, "invitation.cancel", { type: "invitation", id, organizationId }, async actor => {
      await lockOrganization(actor.db, organizationId);
      const row = (await actor.db.query("SELECT team_id,role FROM invites WHERE organization_id=$1 AND id=$2",
        [organizationId, id])).rows[0];
      if (!row) throw new AccessError(403, "forbidden");
      await requireRole(actor, { organizationId, teamId: row.team_id }, row.role === "owner" ? "owner" : "admin");
      const result = await actor.db.query(
        "UPDATE invites SET cancelled_at=now() WHERE id=$1 AND accepted_at IS NULL AND cancelled_at IS NULL", [id]);
      if (!result.rowCount) throw new AccessError(409, "invalid-invitation");
      return { id, cancelled: true };
    });
  });

  app.post("/v1/manage/invitations/accept", async c => {
    const { token } = await body(c, consumeTokenRequestSchema);
    const hash = await sha256Hex(token);
    const target = { type: "invitation", id: "unknown" };
    return manage(c, "invitation.accept", target, actor => redeemInvitation(actor, hash, target));
  });

  app.get("/v1/manage/repositories", c => {
    const scope = teamScope.parse(c.req.query());
    return manage(c, "repository.list", { type: "team", id: scope.teamId },
      actor => listRepositories(actor, scope));
  });

  app.post("/v1/manage/repositories", async c => {
    const scope = await body(c, createRepository);
    const id = "repo_" + crypto.randomUUID();
    const target = { type: "repository", id, organizationId: scope.organizationId,
      metadata: { teamId: scope.teamId, name: scope.name } };
    return manage(c, "repository.create", target, actor => provisionRepository(actor, scope, id, scope.name));
  });

  app.post("/v1/manage/repositories/rename", async c => {
    const scope = await body(c, renameRepository);
    const target = { type: "repository", id: scope.repoId, organizationId: scope.organizationId,
      metadata: { name: scope.name } };
    return manage(c, "repository.rename", target, actor => updateRepository(actor, scope, { name: scope.name }));
  });

  app.post("/v1/manage/repositories/archive", async c => {
    const scope = await body(c, repositoryScope);
    const target = { type: "repository", id: scope.repoId, organizationId: scope.organizationId };
    return manage(c, "repository.archive", target, actor => updateRepository(actor, scope, "archive"));
  });

  app.get("/v1/manage/branches", c => {
    const scope = repositoryScope.parse(c.req.query());
    return manage(c, "branch.list", { type: "repository", id: scope.repoId }, actor => listBranches(actor, scope));
  });

  app.post("/v1/manage/branches", async c => {
    const scope = await body(c, createBranch);
    const target = { type: "repo-branch", id: scope.repoId + ":" + scope.name, organizationId: scope.organizationId };
    return manage(c, "branch.create", target, actor => provisionBranch(actor, scope, scope.name));
  });
}
