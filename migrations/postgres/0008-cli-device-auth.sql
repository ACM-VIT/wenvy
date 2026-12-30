CREATE TABLE user_ssh_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users,
  fingerprint text NOT NULL UNIQUE,
  public_key text NOT NULL,
  algorithm text NOT NULL DEFAULT 'ssh-ed25519' CHECK (algorithm = 'ssh-ed25519'),
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX user_ssh_keys_owner ON user_ssh_keys(user_id);

CREATE TABLE device_challenges (
  challenge_hash text PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('enroll', 'login')),
  fingerprint text NOT NULL,
  public_key text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX device_challenges_expiry ON device_challenges(expires_at);

CREATE TABLE device_enrollments (
  code_hash text PRIMARY KEY,
  fingerprint text NOT NULL,
  public_key text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX device_enrollments_expiry ON device_enrollments(expires_at);

CREATE TABLE cli_sessions (
  token_hash text PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES user_ssh_keys,
  expires_at timestamptz NOT NULL
);
CREATE INDEX cli_sessions_device ON cli_sessions(device_id);
CREATE INDEX cli_sessions_expiry ON cli_sessions(expires_at);
