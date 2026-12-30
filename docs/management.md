# Managing organizations and teams

Apply the numbered PostgreSQL migrations in order. Set up [dashboard sign-in and mail](web-sign-in.md).
Use the signed-in dashboard origin with credentials included and JSON for writes. All paths below
start with `/v1/manage/`. Read requests take query parameters and writes take a JSON object.
See `/openapi.json` for request schemas. Success returns HTTP 200. Validation, session,
permission and state conflicts return 400, 401, 403 and 409 respectively.

| Method and path | Fields | Result |
| --- | --- | --- |
| GET organizations | none | organizations with ID, slug, name and local role |
| POST organizations | name, slug | organization and creator IDs, initial owner role |
| GET teams | organizationId | visible teams with local roles |
| POST teams | organizationId, name, slug | team ID and initial owner role |
| GET members | organizationId, optional teamId | members with userId and role |
| POST members/role | organizationId, optional teamId, userId, role | changed userId and role |
| POST invitations | organizationId, optional teamId, email, role | invitation ID and expiry |
| POST invitations/cancel | organizationId, invitationId | cancellation confirmation |
| POST invitations/accept | token | scope, userId and granted role |

An organization slug is globally unique. Team slugs are unique within an organization.
Omitting teamId selects the organization scope (member, admin or owner). Team roles are viewer,
editor, admin and owner. Only organization admins and owners can create teams. Organization
admins and owners have the same management authority in each team, combined with any higher
local team role. An ordinary member can only see teams they belong to. Admins can manage
non-owner roles in their scope. Only owners can grant or change ownership. Each scope must
retain a local owner.

The recipient signs in with the invited address and enters the emailed code under **Account**
within seven days. The invitation stores a hash of the code. Pending delivery stores
the code until it reaches the email queue or the invitation expires. The Worker retries
pending delivery every five minutes. Invitation sends return 429 after 30 requests per
sender or five per recipient in a ten-minute window.
Issuing an invitation returns an ID for cancellation. Acceptance rechecks the issuer's authority
and an existing membership cannot be overwritten. A first team invitation also grants basic
organization membership. Use the role endpoint to change an existing member's access.
Web membership alone does not issue CLI credentials or encryption keys.

Run `pnpm test:postgres` as a non-root user with initdb, pg_ctl and psql on PATH.
The suite creates a temporary socket-only cluster, applies migrations, exercises the Worker,
then stops and deletes the cluster. The [browser test](web-sign-in.md) also checks delivery
and acceptance through a local mailbox.

## Repositories and branches

Use the same `/v1/manage/` prefix and session. Every request includes `organizationId` and
`teamId`. Team viewers and above can list repositories and branches. Creating, renaming
and archiving repositories and provisioning empty branches require admin or owner authority.

| Method and path | Additional fields | Result |
| --- | --- | --- |
| GET repositories | none | repositories with id, name and archivedAt |
| POST repositories | name | new repository with a stable id |
| POST repositories/rename | repoId, name | repository with its original id |
| POST repositories/archive | repoId | repository with an archive timestamp |
| GET branches | repoId | branches with name and headCommit |
| POST branches | repoId, name | empty branch with null headCommit |

Repository names use lowercase letters and digits separated by single hyphens, up to 63
characters. Names are unique within the organization and remain reserved after archival.
Branch names are case-sensitive, up to 128 characters, and can include slash-separated
segments such as `feature/demo`. Create the branch you want to use, then run
`wenvy init --repo <returned-id> --branch main` for a branch named `main`.
Renames preserve the ID in local configs, tokens, branches, commits and blob metadata.
Archival preserves reads, prevents further changes and reduces existing service tokens
to pull-only for that repository. For personal CLI access, use device sign-in. CI can use
a scoped service token. See [CLI device sign-in](cli-devices.md).

### Assigning preexisting repositories

Migration `0007-repository-owners.sql` creates a catalog alongside existing history.
Pause writes during rollout. Apply migrations in order, establish organizations and teams,
and inventory unmapped IDs before enabling the updated sync endpoints.

~~~sql
SELECT repo_id FROM (
  SELECT repo_id FROM commits
  UNION SELECT repo_id FROM branches
  UNION SELECT repo_id FROM repo_push_idempotency
  UNION SELECT scope_id FROM service_account_tokens WHERE scope_type = 'repo'
) AS legacy
EXCEPT SELECT id FROM repos;
~~~

Apply `0007a-invitation-delivery.sql` before assigning legacy IDs. It allows older short
IDs such as `git_acm_wenvy`. Confirm each ID and primary team with the maintainer. Leave disputed IDs out of `repos`.
An unmapped ID has no web or sync access. Use psql variables for each verified assignment
and confirm exactly one row was inserted. Use the original ID verbatim.

~~~sql
INSERT INTO repos (id, organization_id, team_id, name)
SELECT :'legacy_id', organization_id, id, :'repo_name'
FROM teams
WHERE id = :'team_id' AND organization_id = :'org_id' AND deleted_at IS NULL;
~~~

Review all tokens on each service account before assigning it to an organization.
The account's `organization_id` must equal the repository's organization UUID as text.
Accounts with missing or mismatched ownership cannot authenticate for that repository.
For a verified, unassigned account whose tokens all belong to the same organization, use

~~~sql
UPDATE service_accounts SET organization_id = :'org_id'
WHERE id = :'account_id' AND organization_id IS NULL;
~~~

Do not infer ownership from names or bearer tokens. Split accounts spanning multiple
organizations and reissue their credentials separately. Check branch heads and a read
with an authorized token before resuming writes.
