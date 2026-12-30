import type { Client } from "pg";
import {
  canRead, canWrite, deviceMessage, parseDeviceKey, sha256Hex, verifyDeviceSignature, type DataRole
} from "@wenvy/domain";
import { randomToken } from "../../magic-link.js";
import { AccessError, audit } from "./access.js";
import { transaction } from "./web-sessions.js";

interface Device {
  userId: string;
  deviceId: string;
  fingerprint: string;
}

export async function issueChallenge(db: Client, purpose: "enroll" | "login", publicKey: string) {
  const key = await parseDeviceKey(publicKey);
  if (!key) return null;
  const challenge = randomToken();
  // Don't disclose registration status until possession has been proved.
  await db.query(
    `INSERT INTO device_challenges(challenge_hash,purpose,fingerprint,public_key,expires_at)
     VALUES ($1,$2,$3,$4,clock_timestamp()+interval '2 minutes')`,
    [await sha256Hex(challenge), purpose, key.fingerprint, publicKey]);
  return { challenge };
}

export async function provePossession(db: Client, origin: string, challenge: string, signature: string) {
  // DELETE ... RETURNING gives exactly one request the right to try a proof.
  // Invalid proofs return normally so that the deletion commits.
  const claim = (await db.query<{
    purpose: "enroll" | "login"; fingerprint: string; public_key: string;
  }>(`DELETE FROM device_challenges WHERE challenge_hash=$1 AND expires_at>clock_timestamp()
      RETURNING purpose,fingerprint,public_key`, [await sha256Hex(challenge)])).rows[0];
  if (!claim) return null;
  const message = deviceMessage(origin, claim.purpose, claim.fingerprint, challenge);
  if (!await verifyDeviceSignature(claim.public_key, message, signature)) return null;
  if (claim.purpose === "enroll") {
    const code = randomToken();
    await db.query(
      `INSERT INTO device_enrollments(code_hash,fingerprint,public_key,expires_at)
       VALUES ($1,$2,$3,clock_timestamp()+interval '5 minutes')`,
      [await sha256Hex(code), claim.fingerprint, claim.public_key]);
    return { code, fingerprint: claim.fingerprint };
  }
  const device = (await db.query<Device>(
    `UPDATE user_ssh_keys k SET last_used_at=clock_timestamp() FROM users u
     WHERE k.user_id=u.id AND u.status='active' AND k.revoked_at IS NULL
       AND k.fingerprint=$1 AND k.public_key=$2
     RETURNING k.user_id AS "userId", k.id AS "deviceId", k.fingerprint`,
    [claim.fingerprint, claim.public_key])).rows[0];
  if (!device) return null;
  const token = "wd1_" + randomToken();
  const session = await db.query(
    `INSERT INTO cli_sessions(device_id,token_hash,expires_at)
     VALUES ($1,$2,clock_timestamp()+interval '15 minutes') RETURNING expires_at`,
    [device.deviceId, await sha256Hex(token)]);
  await audit({ db, userId: device.userId }, "device.login",
    { type: "device", id: device.deviceId, metadata: { fingerprint: device.fingerprint } }, "success");
  return { token, fingerprint: device.fingerprint, expiresAt: session.rows[0].expires_at.toISOString() };
}

export async function enrollDevice(db: Client, userId: string, code: string, fingerprint: string, label: string) {
  const device = (await db.query<{ id: string }>(
    `WITH pending AS (
       DELETE FROM device_enrollments WHERE code_hash=$1 AND fingerprint=$2 AND expires_at>clock_timestamp()
       RETURNING fingerprint,public_key
     ) INSERT INTO user_ssh_keys(user_id,fingerprint,public_key,label)
       SELECT $3,fingerprint,public_key,$4 FROM pending RETURNING id`,
    [await sha256Hex(code), fingerprint, userId, label])).rows[0];
  if (!device) throw new AccessError(409, "invalid-enrollment");
  return device;
}

export async function getDevices(db: Client, userId: string) {
  const result = await db.query(
    `SELECT fingerprint,label,last_used_at AS "lastUsedAt",revoked_at AS "revokedAt"
     FROM user_ssh_keys WHERE user_id=$1 ORDER BY created_at`, [userId]);
  return { devices: result.rows };
}

export async function revokeDevice(db: Client, userId: string, fingerprint: string) {
  const key = (await db.query<{ id: string }>(
    `UPDATE user_ssh_keys SET revoked_at=clock_timestamp()
     WHERE user_id=$1 AND fingerprint=$2 AND revoked_at IS NULL RETURNING id`,
    [userId, fingerprint])).rows[0];
  if (!key) return null;
  await db.query("DELETE FROM cli_sessions WHERE device_id=$1", [key.id]);
  return key;
}

export async function currentDevice(db: Client, hash: string) {
  return (await db.query<Device>(
    `SELECT k.user_id AS "userId", k.id AS "deviceId", k.fingerprint FROM cli_sessions s
     JOIN user_ssh_keys k ON k.id=s.device_id JOIN users u ON u.id=k.user_id
     WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND k.revoked_at IS NULL AND u.status='active'`,
    [hash])).rows[0];
}

async function repositoryAccess(db: Client, userId: string, repoId: string) {
  // Data access requires direct membership of the owning team.
  return (await db.query<{ organization_id: string; role: DataRole; archived_at: Date | null }>(
      `SELECT r.organization_id,tm.role,r.archived_at FROM repos r
       JOIN organizations o ON o.id=r.organization_id AND o.deleted_at IS NULL
       JOIN teams t ON t.id=r.team_id AND t.deleted_at IS NULL
       JOIN organization_members m ON m.organization_id=o.id AND m.user_id=$2 AND m.status='active'
       JOIN team_members tm ON tm.team_id=t.id AND tm.user_id=m.user_id AND tm.status='active'
       WHERE r.id=$1`, [repoId, userId])).rows[0];
}

export function inspectDeviceAccess(connection: string, token: string, repoId: string) {
  return transaction(connection, async db => {
    const device = await currentDevice(db, await sha256Hex(token));
    if (!device) return null;
    const access = await repositoryAccess(db, device.userId, repoId);
    return {
      pull: !!access && canRead(access.role),
      push: !!access && !access.archived_at && canWrite(access.role)
    };
  });
}

export async function authorizeDevice(connection: string, token: string, input: {
  repoId: string; branch: string; operation: "pull" | "push"; action: string;
}) {
  return transaction(connection, async db => {
    const device = await currentDevice(db, await sha256Hex(token));
    if (!device) return null;
    const access = await repositoryAccess(db, device.userId, input.repoId);
    const allowed = access && (input.operation === "pull" ? canRead(access.role) :
      !access.archived_at && canWrite(access.role));
    await audit({ db, userId: device.userId }, input.action + ".authorize", {
      type: "repo-branch", id: input.repoId + ":" + input.branch,
      ...(access && { organizationId: access.organization_id }),
      metadata: { deviceId: device.deviceId, fingerprint: device.fingerprint }
    }, allowed ? "success" : "denied");
    if (!allowed) return false;
    return { ...device, organizationId: access.organization_id };
  });
}

export function cleanExpiredDevices(connection: string) {
  return transaction(connection, async db => {
    await db.query("DELETE FROM device_challenges WHERE expires_at<=now()");
    await db.query("DELETE FROM device_enrollments WHERE expires_at<=now()");
    await db.query("DELETE FROM cli_sessions WHERE expires_at<=now()");
  });
}
