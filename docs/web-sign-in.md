# Dashboard sign-in

The Worker accepts JSON requests from https://dash.wenvy.dev. Local HTTP development uses the same loopback hostname on both ports, with the dashboard on 4322. A ten-minute, single-use token is paired with a random HttpOnly cookie. Requesting another link replaces that browser's pending cookie. The dashboard receives the token in the URL fragment. The API never takes a browser fingerprint from the request body.

Configure LOGIN_FROM with a verified sender and RESEND_API_KEY as a Worker secret. Keep LOCAL_MAIL_SINK unset outside local development. The email queue uses [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys) across retries. Monitor mail.delivery.failed for terminal failures. Queue bodies contain sensitive short-lived data. Restrict access and do not log them.

For local tests set LOCAL_MAIL_SINK=true in .dev.vars and use only disposable addresses. Start the in-memory sink from the repository root with

~~~bash
node --input-type=module -e 'import { createMailbox } from "./tests/support/mailbox.mjs"; createMailbox().listen(8025,"127.0.0.1")'
~~~

Read test mail from http://127.0.0.1:8025/emails using the X-Test-Mailbox header set to local. Stop the sink to discard the messages. Local sign-ins cannot send through the external provider.

## Web sessions and browser verification

Apply migrations/postgres/0005-web-sessions.sql before enabling login. Each successful redemption issues a seven-day, host-only HttpOnly session cookie. On HTTPS the name has a __Host- prefix and Secure is required. All account requests require the exact dashboard origin. The server stores only a hash of the bearer cookie and checks expiry, status and revocation on each request. Users can sign out from Account, revoke another browser or end all sessions. These sessions do not authorize service-token sync.

For the browser test, create an empty disposable database on loopback. Set WENVY_TEST_DATABASE to its connection URL in each relevant shell. The test forces a session insert failure and updates expiry for its randomly generated test address. Stop any manually started mailbox first. Use three terminals from the repository root.

~~~bash
# 1. Worker
for migration in migrations/postgres/*.sql; do
  psql "$WENVY_TEST_DATABASE" -v ON_ERROR_STOP=1 -f "$migration" || exit 1
done
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_WENVY_DB="$WENVY_TEST_DATABASE"
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 8787 --local-upstream 127.0.0.1:8787 --upstream-protocol http --var LOCAL_MAIL_SINK:true

# 2. Dashboard
VITE_WENVY_API_URL=http://127.0.0.1:8787 pnpm dashboard:dev

# 3. Disposable browsers and mailbox
pnpm exec playwright install chromium
pnpm test:browser
~~~

Keep the port on the local upstream so Wrangler preserves the dashboard origin in response headers. The browser suite starts and stops its own loopback mailbox. It uses disposable Playwright profiles and can use an installed Chromium through CHROMIUM_EXECUTABLE.

Apply `0005a-web-session-retention.sql` after `0005-web-sessions.sql`. The scheduled
Worker removes up to 1,000 sessions per run once they have been expired or revoked
for seven days.

Apply `0005b-web-session-redemption.sql` before deploying the updated sign-in Worker.
The browser-bound link becomes used when the PostgreSQL session insert commits.
If session storage is temporarily unavailable, reopen the same email link in the
requesting browser before it expires.
