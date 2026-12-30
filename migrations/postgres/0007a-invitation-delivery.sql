ALTER TABLE repos DROP CONSTRAINT repos_id_check;
ALTER TABLE repos ADD CONSTRAINT repos_id_check CHECK (id ~ '^[a-zA-Z0-9_-]{1,128}$');

CREATE TABLE pending_invitation_mail (
  invitation_id uuid PRIMARY KEY REFERENCES invites(id) ON DELETE CASCADE,
  token text NOT NULL CHECK (token ~ '^[a-f0-9]{64}$'),
  origin text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_invitation_mail_created ON pending_invitation_mail(created_at);
