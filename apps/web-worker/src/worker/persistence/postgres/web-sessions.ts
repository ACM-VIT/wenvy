import { Client } from "pg";

export interface WebSession {
  id: string;
  userAgent: string;
  createdAt: Date;
  expiresAt: Date;
}

interface LoginRedemption {
  tokenHash: string;
  expiresAt: string;
}

export interface SessionStore {
  issue(email: string, hash: string, agent: string, seconds: number, login?: LoginRedemption): Promise<boolean>;
  list(hash: string): Promise<{ email: string; current: string; sessions: WebSession[] } | null>;
  revoke(hash: string, target: string): Promise<"unauthorized" | "missing" | "current" | "other">;
}

export async function transaction<T>(connectionString: string, run: (client: Client) => Promise<T>) {
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query("BEGIN");
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    await db.end();
  }
}

export async function currentWebSession(db: Client, hash: string) {
  const active = await db.query<{ id: string; user_id: string; email: string }>(
    `SELECT s.id, s.user_id, s.email FROM web_sessions s JOIN users u ON u.id = s.user_id
     JOIN user_emails e ON e.email = s.email AND e.user_id = s.user_id
     WHERE s.session_token_hash = $1 AND s.revoked_at IS NULL
       AND s.expires_at > now() AND u.status = 'active'`, [hash]);
  return active.rows[0];
}

export class PostgresSessions implements SessionStore {
  constructor(private readonly connectionString: string) {}

  pruneInactive() {
    return transaction(this.connectionString, async db => {
      const result = await db.query(
        `WITH inactive AS (
           SELECT id FROM web_sessions
           WHERE LEAST(expires_at, revoked_at) <= now() - interval '7 days'
           ORDER BY LEAST(expires_at, revoked_at)
           LIMIT 1000 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM web_sessions USING inactive WHERE web_sessions.id = inactive.id`);
      return result.rowCount ?? 0;
    });
  }

  issue(email: string, hash: string, agent: string, seconds: number, login?: LoginRedemption) {
    return transaction(this.connectionString, async db => {
      // Serialize simultaneous first sign-ins for the same address.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [email]);
      const existing = await db.query("SELECT user_id FROM user_emails WHERE email = $1", [email]);
      let userId = existing.rows[0]?.user_id;
      if (!userId) {
        const created = await db.query("INSERT INTO users DEFAULT VALUES RETURNING id");
        userId = created.rows[0].id;
        await db.query("INSERT INTO user_emails(email, user_id) VALUES ($1, $2)", [email, userId]);
      }
      const result = await db.query(
        `INSERT INTO web_sessions(user_id, email, session_token_hash, user_agent, expires_at, login_token_hash)
         SELECT id, $2, $3, $4, now() + $5 * interval '1 second', $6
         FROM users WHERE id = $1 AND status = 'active'
           AND ($7::timestamptz IS NULL OR $7 > clock_timestamp())
         ON CONFLICT (login_token_hash) DO NOTHING`,
        [userId, email, hash, agent, seconds, login?.tokenHash ?? null, login?.expiresAt ?? null]);
      return result.rowCount === 1;
    });
  }

  list(hash: string) {
    return transaction(this.connectionString, async db => {
      const session = await currentWebSession(db, hash);
      if (!session) return null;
      const active = await db.query<WebSession>(
        `SELECT id, user_agent AS "userAgent", created_at AS "createdAt", expires_at AS "expiresAt"
         FROM web_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC`, [session.user_id]);
      return { email: session.email, current: session.id, sessions: active.rows };
    });
  }

  revoke(hash: string, target: string) {
    return transaction<"unauthorized" | "missing" | "current" | "other">(this.connectionString, async db => {
      const session = await currentWebSession(db, hash);
      if (!session) return "unauthorized";
      const id = target === "current" ? session.id : target === "all" ? null : target;
      const revoked = await db.query(
        `UPDATE web_sessions SET revoked_at = now()
         WHERE user_id = $1 AND ($2::uuid IS NULL OR id = $2::uuid)
           AND revoked_at IS NULL AND expires_at > now() RETURNING id`, [session.user_id, id]);
      if (!revoked.rowCount) return "missing";
      return revoked.rows.some(row => row.id === session.id) ? "current" : "other";
    });
  }
}
