-- Legacy history has no trustworthy team attribution. Preserve it in place.
-- Only IDs explicitly registered here are reachable. See docs/management.md.
CREATE TABLE repos (
  id text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{16,128}$'),
  organization_id uuid NOT NULL,
  team_id uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(name) <= 63),
  created_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  FOREIGN KEY (organization_id, team_id) REFERENCES teams(organization_id, id),
  UNIQUE (organization_id, name)
);
CREATE INDEX repos_team ON repos(team_id, name);
