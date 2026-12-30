import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function testCliDevice(page, manage, organizationId, remote) {
  assert.equal(new URL(remote).hostname, "127.0.0.1");
  assert.equal(new URL(remote).protocol, "https:");
  const home = mkdtempSync(join(tmpdir(), "wenvy-cli-device-"));
  const key = join(home, "device");
  // Check the actual CLI's outgoing requests before they reach the HTTPS Worker.
  const guard = `const send = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      const payload = JSON.stringify({ url, ...init });
      if (/PRIVATE KEY|private-comment-fixture/.test(payload)) throw Error("Sensitive key data in HTTP request");
      if (url.endsWith("/challenges")) {
        const { publicKey } = JSON.parse(init.body);
        if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(publicKey)) throw Error("Unexpected public key");
      }
      return send(url, init);
    };`;
  const cli = (args, status = 0) => {
    const child = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(guard),
      "packages/terminal-client/dist/cli-entry.js", ...args, "--remote-url", remote], {
      encoding: "utf8", timeout: 20000, env: { ...process.env, HOME: home, WENVY_PROJECT_DIR: home, WENVY_TOKEN: "" }
    });
    assert.equal(child.status, status, child.stderr);
    assert.doesNotMatch(child.stdout + child.stderr, /PRIVATE KEY|private-comment-fixture|wd1_[a-f0-9]{64}/u);
    return child.stdout;
  };
  try {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "private-comment-fixture", "-f", key]);
    const fingerprint = execFileSync("ssh-keygen", ["-lf", key + ".pub"], { encoding: "utf8" }).split(" ")[1];
    const output = cli(["keys", "add", "--key", key]);
    assert.ok(output.includes(fingerprint));
    const code = /Pairing code: ([a-f0-9]{64})/u.exec(output)?.[1];
    assert.ok(code);
    const button = name => page.getByRole("button", { name, exact: true });
    await page.getByLabel("Pairing code").fill(code);
    await button("Check fingerprint").click();
    await page.getByText(fingerprint, { exact: true }).waitFor();
    await page.getByLabel("Device label").fill("Test laptop");
    await button("Confirm fingerprint").click();
    await page.getByText("Test laptop", { exact: true }).waitFor();
    cli(["login", "--key", key]);
    const folder = join(home, ".wenvy/sessions");
    const file = join(folder, readdirSync(folder)[0]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.doesNotMatch(readFileSync(file, "utf8"), /PRIVATE KEY/u);
    assert.match(cli(["keys", "list"]), /active.*Test laptop/u);
    const team = await manage("teams", { name: "CLI", slug: "cli", organizationId });
    const repo = await manage("repositories", { organizationId, teamId: team.id, name: "demo" });
    const sync = ["pull", "--repo", repo.id, "--branch", "main"];
    assert.equal(JSON.parse(cli(sync)).status, "empty");
    cli(["logout"]);
    assert.deepEqual(readdirSync(folder), []);
    cli(["login", "--key", key]);
    cli(["keys", "revoke", fingerprint]);
    cli(["login", "--key", key], 1);
    console.log("Passed HTTPS CLI pairing, fingerprint confirmation, login, list, pull, logout and revocation.");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
