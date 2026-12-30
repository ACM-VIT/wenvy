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
within seven days. The email queue carries the one-time code. PostgreSQL stores its hash.
Issuing an invitation returns an ID for cancellation. Acceptance rechecks the issuer's authority
and an existing membership cannot be overwritten. A first team invitation also grants basic
organization membership. Use the role endpoint to change an existing member's access.
Web membership alone does not issue CLI credentials or encryption keys.

Run `pnpm test:postgres` as a non-root user with initdb, pg_ctl and psql on PATH.
The suite creates a temporary socket-only cluster, applies migrations, exercises the Worker,
then stops and deletes the cluster. The [browser test](web-sign-in.md) also checks delivery
and acceptance through a local mailbox.
