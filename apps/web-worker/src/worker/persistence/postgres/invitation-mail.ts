import type { WorkerEnv } from "../../worker-env.js";
import { transaction } from "./web-sessions.js";

interface PendingMail {
  id: string;
  email: string;
  token: string;
  origin: string;
  expires_at: Date;
}

// The invitation and its audit record must be committed before any mail leaves Postgres.
export async function dispatchInvitationMail(env: WorkerEnv, invitationId?: string) {
  return transaction(env.WENVY_DB.connectionString, async db => {
    if (!invitationId) {
      await db.query(
        `DELETE FROM pending_invitation_mail AS mail USING invites AS invite
         WHERE mail.invitation_id = invite.id
           AND (invite.expires_at <= now() OR invite.cancelled_at IS NOT NULL OR invite.accepted_at IS NOT NULL)`);
    }
    const { rows } = await db.query<PendingMail>(
      `SELECT invite.id, invite.email, mail.token, mail.origin, invite.expires_at
       FROM pending_invitation_mail AS mail JOIN invites AS invite ON invite.id = mail.invitation_id
       WHERE ($1::uuid IS NULL OR invite.id = $1)
         AND invite.expires_at > now() AND invite.cancelled_at IS NULL AND invite.accepted_at IS NULL
       ORDER BY mail.created_at
       LIMIT 25 FOR UPDATE OF mail SKIP LOCKED`, [invitationId ?? null]);
    for (const row of rows) {
      try {
        await env.EMAIL_QUEUE.send({
          kind: "invitation",
          deliveryId: row.id,
          email: row.email,
          token: row.token,
          origin: row.origin,
          expiresAt: row.expires_at.toISOString()
        });
      } catch {
        // Retry on the next scheduled delivery. Never log the pending mail payload.
        console.warn("invitation.queue.unavailable", { invitationId: row.id });
        continue;
      }
      await db.query("DELETE FROM pending_invitation_mail WHERE invitation_id = $1", [row.id]);
    }
  });
}
