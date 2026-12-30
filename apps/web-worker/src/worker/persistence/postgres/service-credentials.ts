import { sha256Hex } from "@wenvy/domain";
import { randomToken } from "../../magic-link.js";
import { AccessError, lockOrganization, requireRole, type Actor } from "./access.js";

interface AccountScope { organizationId: string; accountId: string }
interface TokenScope extends AccountScope { tokenId: string }

const tokenFields = `id, scope_id AS "repoId", allowed_branches AS branches,
  replace(capabilities, '_', '-') AS capabilities, created_at AS "createdAt",
  expires_at AS "expiresAt", last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"`;
const accountFields = 'id, name, status, created_at AS "createdAt", revoked_at AS "revokedAt"';

export async function listServiceAccounts(actor: Actor, organizationId: string) {
  await requireRole(actor, { organizationId }, "admin");
  const result = await actor.db.query(
    "SELECT " + accountFields + " FROM service_accounts WHERE organization_id=$1 ORDER BY name,id", [organizationId]);
  return { accounts: result.rows };
}

export async function createServiceAccount(actor: Actor, organizationId: string, id: string, name: string) {
  await lockOrganization(actor.db, organizationId);
  await requireRole(actor, { organizationId }, "admin");
  const result = await actor.db.query(
    `INSERT INTO service_accounts(id,organization_id,name,status,created_by,created_at)
     VALUES ($1,$2,$3,'active',$4,clock_timestamp()) RETURNING ` + accountFields,
    [id, organizationId, name, actor.userId]);
  return result.rows[0];
}

async function requireAccount(actor: Actor, scope: AccountScope, write = false) {
  if (write) await lockOrganization(actor.db, scope.organizationId);
  await requireRole(actor, scope, "admin");
  const result = await actor.db.query<{ status: string; revoked_at: Date | null }>(
    "SELECT status, revoked_at FROM service_accounts WHERE organization_id=$1 AND id=$2" +
    (write ? " FOR UPDATE" : ""), [scope.organizationId, scope.accountId]);
  const account = result.rows[0];
  if (!account) throw new AccessError(403, "forbidden");
  return account;
}

export async function setServiceAccountStatus(actor: Actor, scope: AccountScope, status: "active" | "suspended") {
  const account = await requireAccount(actor, scope, true);
  if (account.status === "revoked" || account.revoked_at) throw new AccessError(409, "account-revoked");
  const result = await actor.db.query(
    "UPDATE service_accounts SET status=$2 WHERE id=$1 RETURNING " + accountFields, [scope.accountId, status]);
  return result.rows[0];
}

export async function listServiceTokens(actor: Actor, scope: AccountScope) {
  await requireAccount(actor, scope);
  const result = await actor.db.query(
    "SELECT " + tokenFields + " FROM service_account_tokens WHERE service_account_id=$1 ORDER BY created_at DESC,id",
    [scope.accountId]);
  return { tokens: result.rows };
}

interface TokenGrant {
  repoId: string;
  branches: readonly string[];
  capabilities: "pull-only" | "push-and-pull";
  lifetimeSeconds: number;
}

async function insertToken(actor: Actor, scope: AccountScope, id: string, grant: TokenGrant) {
  const repo = await actor.db.query(
    `SELECT r.id FROM repos r JOIN teams t ON t.id=r.team_id AND t.deleted_at IS NULL
     WHERE r.organization_id=$1 AND r.id=$2`, [scope.organizationId, grant.repoId]);
  if (!repo.rowCount) throw new AccessError(403, "forbidden");
  const credential = "wvs1_" + randomToken();
  const result = await actor.db.query(
    `INSERT INTO service_account_tokens(id,service_account_id,token_hash,scope_type,scope_id,
      allowed_branches,capabilities,expires_at,created_at)
     VALUES ($1,$2,$3,'repo',$4,$5,$6,clock_timestamp()+$7*interval '1 second',clock_timestamp())
     RETURNING ` + tokenFields,
    [id, scope.accountId, await sha256Hex(credential), grant.repoId, JSON.stringify(grant.branches),
      grant.capabilities.replaceAll("-", "_"), grant.lifetimeSeconds]);
  return { token: result.rows[0], credential };
}

export async function issueServiceToken(actor: Actor, scope: AccountScope, id: string, grant: TokenGrant) {
  const account = await requireAccount(actor, scope, true);
  if (account.status !== "active" || account.revoked_at) throw new AccessError(409, "account-inactive");
  return insertToken(actor, scope, id, grant);
}

export async function rotateServiceToken(actor: Actor, scope: TokenScope, id: string, lifetimeSeconds: number) {
  const account = await requireAccount(actor, scope, true);
  if (account.status !== "active" || account.revoked_at) throw new AccessError(409, "account-inactive");
  const result = await actor.db.query<Omit<TokenGrant, "lifetimeSeconds">>(
    `SELECT scope_id AS "repoId", allowed_branches AS branches, replace(capabilities, '_', '-') AS capabilities
     FROM service_account_tokens WHERE service_account_id=$1 AND id=$2
       AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())`,
    [scope.accountId, scope.tokenId]);
  const grant = result.rows[0];
  if (!grant) throw new AccessError(409, "token-not-active");
  return insertToken(actor, scope, id, { ...grant, lifetimeSeconds });
}

export async function revokeServiceToken(actor: Actor, scope: TokenScope) {
  await requireAccount(actor, scope, true);
  const result = await actor.db.query(
    `UPDATE service_account_tokens SET revoked_at=COALESCE(revoked_at,clock_timestamp())
     WHERE service_account_id=$1 AND id=$2 RETURNING ` + tokenFields,
    [scope.accountId, scope.tokenId]);
  if (!result.rowCount) throw new AccessError(403, "forbidden");
  return { token: result.rows[0] };
}
