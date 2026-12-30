# CLI device sign-in

Use a dedicated OpenSSH Ed25519 key pair and a signed-in [dashboard account](web-sign-in.md).
The CLI uses the local `ssh-keygen -Y sign` command. The Worker accepts SSH signatures over
HTTPS. It does not require an SSH server.

## Pair a device

If you need a new key, choose a fresh file path and run

~~~sh
ssh-keygen -t ed25519 -f ~/.ssh/wenvy
wenvy keys add --key ~/.ssh/wenvy
~~~

The CLI reads the adjacent `.pub` file and lets OpenSSH sign locally. To use a key already
loaded in your SSH agent, pass its `.pub` path to both `keys add` and `login`. Without
`--key`, the CLI uses `~/.ssh/id_ed25519`. Other key algorithms are unsupported.

1. In **Account → CLI devices**, enter the five-minute pairing code from your terminal.
2. Select **Check fingerprint**. Compare the entire SHA256 fingerprint with the terminal.
   You can also check it independently with `ssh-keygen -lf ~/.ssh/wenvy.pub`.
3. Give the device a label and select **Confirm fingerprint** only if it matches your own key.
   Never approve a code someone else sent you. Keep pairing codes out of shared logs.

## Sign in and sync

~~~sh
wenvy login --key ~/.ssh/wenvy
wenvy keys list
wenvy init --repo <repository-id> --branch main
wenvy pull --output-file snapshot.enc
wenvy logout
~~~

Login creates a 15-minute bearer session for one device. The CLI saves it per HTTPS origin
in `~/.wenvy/sessions` with file mode 0600. For a private deployment, pass the same
`--remote-url https://your-api-host` to device commands and `init`. Device commands default
to `https://api.wenvy.dev` independently of the current project's settings.

Sync uses `--token`, `WENVY_TOKEN` in the environment or project env files, then the device
session, in that order. Keep using service tokens in CI. Remove service-token overrides
when you want actions attributed to your device. Access requires active membership in
the [owning team](management.md). Viewers can pull, editors and above can push, and
archived repositories permit reads only. Device login does not provision decryption keys.

`wenvy logout` ends the cached session. To permanently revoke a key, copy its full
fingerprint from `wenvy keys list` and run `wenvy keys revoke 'SHA256:…'`. You can also
revoke a lost device from Account. Every session for that key stops working on its next
protected request. Use a fresh key to replace it. Other devices and service accounts
remain independent. Signing out of a browser ends web sessions separately.

## Operation and tests

Apply PostgreSQL migrations through `0008-cli-device-auth.sql` in order. The Worker
consumes two-minute challenges atomically. It verifies an [OpenSSH signature](https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig)
under the `cli.wenvy.dev` namespace over the API origin, purpose, fingerprint and nonce.
Only a verified pairing can be confirmed with a dashboard session. The database stores
hashes of challenges, pairing codes and session tokens. Scheduled cleanup removes expired
rows. Access checks enforce expiry immediately. Login audit events target the device ID,
and sync events record the user ID and `metadata.deviceId`.

Run `pnpm check`, `pnpm test` and `pnpm test:postgres` with OpenSSH on PATH. To exercise
the CLI with the [local browser suite](web-sign-in.md), build the CLI and start a second
local Worker connected to the same disposable database. Use a trusted development
certificate for 127.0.0.1 and a separate local state directory.

~~~sh
pnpm build
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 8788 --inspector-port 9235 \
  --local-protocol https --upstream-protocol https --local-upstream 127.0.0.1:8788 \
  --https-key-path "$TEST_KEY" --https-cert-path "$TEST_CERT" --persist-to .wrangler/device-test
~~~

In the browser test shell, set `WENVY_TEST_CLI_ORIGIN=https://127.0.0.1:8788` and
`NODE_EXTRA_CA_CERTS` to the test CA path before running `pnpm test:browser`.
The suite generates a disposable key pair and isolates session files in a temporary home.
