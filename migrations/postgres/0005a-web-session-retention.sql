CREATE INDEX IF NOT EXISTS web_sessions_inactive_at
  ON web_sessions (LEAST(expires_at, revoked_at));
