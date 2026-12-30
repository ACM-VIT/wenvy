# CI service credentials

Organization admins and owners can manage service accounts through the signed-in
dashboard origin using a web session cookie and JSON requests.
Operations are described in `/openapi.json`.

| Action | Method and path | Fields |
| --- | --- | --- |
| List accounts | GET /v1/manage/service-accounts | organizationId |
| Create account | POST /v1/manage/service-accounts | organizationId, name |
| Suspend or resume | POST /v1/manage/service-accounts/status | organizationId, accountId, status |
| List tokens | GET /v1/manage/service-tokens | organizationId, accountId |
| Issue token | POST /v1/manage/service-tokens | organizationId, accountId, repoId, branches, capabilities, lifetimeSeconds |
| Issue replacement | POST /v1/manage/service-tokens/rotate | organizationId, accountId, tokenId, lifetimeSeconds |
| Revoke token | POST /v1/manage/service-tokens/revoke | organizationId, accountId, tokenId |

Use `pull-only` for jobs that read snapshots and `push-and-pull` for jobs that
also publish snapshots. Branch grants accept exact names, prefixes such as
`release/*`, and the wildcard `*`. Token lifetimes range from one minute to 90 days.

Save the `credential` returned by issue or rotation directly in the CI secret
store and provide it to the CLI through `WENVY_TOKEN`. Inventory responses
contain token IDs, grants and timestamps. Keep bearer values out of output,
source control and CI logs.

Rotate an active token by issuing a replacement with the same repository,
branch and capability grants. Update the CI secret and verify the replacement
before revoking the old token by ID. Existing jobs can use the old token until
it expires or is revoked. Suspension blocks every token on the service account.
Resuming restores tokens that are still active and unexpired. Each lifecycle
change writes an audit record with the administrator and affected ID.
