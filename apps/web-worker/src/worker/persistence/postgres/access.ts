import type { Client } from "pg";
import { compareDataRoles, maxDataRole, type DataRole } from "@wenvy/domain";

export class AccessError extends Error {
  constructor(readonly status: 403 | 409 | 429, message: string) { super(message); }
}

export interface Scope {
  organizationId: string;
  teamId?: string | undefined;
}

export interface Actor {
  db: Client;
  userId: string;
  email: string;
}

export interface AuditTarget {
  organizationId?: string;
  type: string;
  id: string;
  metadata?: Record<string, unknown>;
}

export async function audit(actor: Pick<Actor, "db" | "userId">, action: string, target: AuditTarget, result: "success" | "denied" | "failed") {
  await actor.db.query(
    `INSERT INTO audit_events(id, organization_id, actor_user_id, actor_type, action,
       target_type, target_id, result, metadata, created_at)
     VALUES(gen_random_uuid(), $1, $2, 'user', $3, $4, $5, $6, $7, clock_timestamp())`,
    [target.organizationId, actor.userId, action, target.type, target.id, result, target.metadata ?? {}]);
}

// Lock before reading any roles. A waiting transaction sees the preceding change
// in its next SELECT under READ COMMITTED, including concurrent owner demotions.
export async function lockOrganization(db: Client, id: string) {
  const org = await db.query("SELECT id FROM organizations WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", [id]);
  if (!org.rowCount) throw new AccessError(403, "forbidden");
}

export async function requireRole(actor: Actor, scope: Scope, minimum: DataRole, userId = actor.userId) {
  const result = await actor.db.query<{ org: "member" | "admin" | "owner"; team: DataRole | null }>(
    `SELECT m.role AS org, tm.role AS team FROM organization_members m
     JOIN users u ON u.id=m.user_id AND u.status='active'
     JOIN organizations o ON o.id=m.organization_id AND o.deleted_at IS NULL
     LEFT JOIN teams t ON t.organization_id=o.id AND t.id=$3 AND t.deleted_at IS NULL
     LEFT JOIN team_members tm ON tm.team_id=t.id AND tm.user_id=m.user_id AND tm.status='active'
     WHERE m.organization_id=$1 AND m.user_id=$2 AND m.status='active'
       AND ($3::uuid IS NULL OR t.id IS NOT NULL)`, [scope.organizationId, userId, scope.teamId]);
  const row = result.rows[0];
  const role = row && maxDataRole([row.org === "member" ? "none" : row.org, row.team ?? "none"]);
  if (!role || compareDataRoles(role, minimum) < 0) throw new AccessError(403, "forbidden");
  return role;
}

export async function listTeams(actor: Actor, scope: Scope) {
  await requireRole(actor, scope, "none");
  return (await actor.db.query(
    `SELECT t.id, t.name, t.slug, tm.role FROM teams t
     JOIN organization_members m ON m.organization_id=t.organization_id AND m.user_id=$2 AND m.status='active'
     LEFT JOIN team_members tm ON tm.team_id=t.id AND tm.user_id=m.user_id AND tm.status='active'
     WHERE t.organization_id=$1 AND t.deleted_at IS NULL
       AND (m.role IN ('admin','owner') OR tm.role IS NOT NULL) ORDER BY t.slug`,
    [scope.organizationId, actor.userId])).rows;
}

export async function members(actor: Actor, scope: Scope) {
  await requireRole(actor, scope, "admin");
  const source = scope.teamId ? "team_members WHERE team_id=$1" : "organization_members WHERE organization_id=$1";
  return (await actor.db.query(
    `SELECT user_id AS "userId", role FROM ` + source + " AND status='active' ORDER BY joined_at",
    [scope.teamId ?? scope.organizationId])).rows;
}

export async function setRole(actor: Actor, scope: Scope & { userId: string; role: string }, target: AuditTarget) {
  await lockOrganization(actor.db, scope.organizationId);
  const authority = await requireRole(actor, scope, "admin");
  const table = scope.teamId ? "team_members" : "organization_members";
  const column = scope.teamId ? "team_id" : "organization_id";
  const where = " WHERE " + column + "=$1 AND status='active'";
  const id = scope.teamId ?? scope.organizationId;
  const previous = (await actor.db.query("SELECT role FROM " + table + where + " AND user_id=$2",
    [id, scope.userId])).rows[0]?.role;
  if (!previous) throw new AccessError(409, "missing-member");
  if (authority !== "owner" && (scope.role === "owner" || previous === "owner")) {
    throw new AccessError(403, "owner-required");
  }
  if (previous === "owner" && scope.role !== "owner") {
    const other = await actor.db.query("SELECT 1 FROM " + table + where +
      " AND user_id<>$2 AND role='owner' AND user_id IN (SELECT id FROM users WHERE status='active')", [id, scope.userId]);
    if (!other.rowCount) throw new AccessError(409, "last-owner");
  }
  await actor.db.query("UPDATE " + table + " SET role=$3" + where + " AND user_id=$2",
    [id, scope.userId, scope.role]);
  target.metadata = { teamId: scope.teamId, previous, role: scope.role };
  return { userId: scope.userId, role: scope.role };
}

interface Invite {
  id: string;
  organizationId: string;
  teamId: string | null;
  role: string;
  created_by: string;
}

export async function redeemInvitation(actor: Actor, hash: string, target: AuditTarget) {
  const { db, userId, email } = actor;
  const invite = (await db.query<Invite>(
    `SELECT id, organization_id AS "organizationId", team_id AS "teamId", role, created_by
     FROM invites WHERE token_hash=$1 AND email=$2`, [hash, email])).rows[0];
  if (!invite) throw new AccessError(409, "invalid-invitation");
  target.organizationId = invite.organizationId;
  target.id = invite.id;
  await lockOrganization(db, invite.organizationId);
  const scope = { organizationId: invite.organizationId, teamId: invite.teamId ?? undefined };
  await requireRole(actor, scope, invite.role === "owner" ? "owner" : "admin", invite.created_by);
  const accepted = await db.query(
    `UPDATE invites SET accepted_at=clock_timestamp() WHERE id=$1 AND accepted_at IS NULL
       AND cancelled_at IS NULL AND expires_at>clock_timestamp()`, [invite.id]);
  if (!accepted.rowCount) throw new AccessError(409, "invalid-invitation");

  // A team invitation can establish basic org membership but never overwrite a role.
  const org = await db.query(
    `INSERT INTO organization_members(organization_id,user_id,role) VALUES ($1,$2,$3)
     ON CONFLICT DO NOTHING`, [invite.organizationId, userId, invite.teamId ? "member" : invite.role]);
  if (invite.teamId) {
    const team = await db.query(
      `INSERT INTO team_members(organization_id,team_id,user_id,role)
       SELECT organization_id,$2,user_id,$4 FROM organization_members
       WHERE organization_id=$1 AND user_id=$3 AND status='active' ON CONFLICT DO NOTHING`,
      [invite.organizationId, invite.teamId, userId, invite.role]);
    if (!team.rowCount) throw new AccessError(409, "membership-conflict");
  } else if (!org.rowCount) {
    throw new AccessError(409, "membership-conflict");
  }
  return { ...scope, role: invite.role, userId };
}
