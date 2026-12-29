# Dashboard sign-in

The Worker accepts JSON requests from https://dash.wenvy.dev. Local HTTP development uses the same loopback hostname on both ports, with the dashboard on 4322. A ten-minute, single-use token is paired with a random HttpOnly cookie. Requesting another link replaces that browser's pending cookie. The dashboard receives the token in the URL fragment. The API never takes a browser fingerprint from the request body.

Configure LOGIN_FROM with a verified sender and RESEND_API_KEY as a Worker secret. Keep LOCAL_MAIL_SINK unset outside local development. The email queue uses [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys) across retries. Monitor mail.delivery.failed for terminal failures. Queue bodies contain sensitive short-lived data. Restrict access and do not log them.

For local tests set LOCAL_MAIL_SINK=true in .dev.vars and use only disposable addresses. Start the in-memory sink from the repository root with

~~~bash
node --input-type=module -e 'import { createMailbox } from "./tests/support/mailbox.mjs"; createMailbox().listen(8025,"127.0.0.1")'
~~~

Read test mail from http://127.0.0.1:8025/emails using the X-Test-Mailbox header set to local. Stop the sink to discard the messages. Local sign-ins cannot send through the external provider.
