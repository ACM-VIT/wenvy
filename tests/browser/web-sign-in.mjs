// Run only with the disposable local stack described in docs/web-sign-in.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { createMailbox } from "../support/mailbox.mjs";

const origin = "http://127.0.0.1:4322";
const api = "http://127.0.0.1:8787";
const database = process.env.WENVY_TEST_DATABASE;
assert.ok(database && new URL(database).hostname === "127.0.0.1", "Set WENVY_TEST_DATABASE to an isolated local Postgres database");
const mailbox = createMailbox().listen(8025, "127.0.0.1");
await once(mailbox, "listening");
const email = crypto.randomUUID() + "@example.test";
const browser = await chromium.launch({
  args: ["--password-store=basic"],
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined
});
try {
  const device = async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.route("**/*", route => {
      const host = new URL(route.request().url()).hostname;
      return host === "127.0.0.1" ? route.continue() : route.abort();
    });
    await page.goto(origin);
    await page.getByRole("link", { name: "account" }).click();
    return page;
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const list = page => page.evaluate(async url => {
    const response = await fetch(url + "/v1/auth/sessions", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  }, api);
  const request = async (page, address = email) => {
    await page.getByLabel("Email address").fill(address);
    await button(page, "Send sign-in link").click();
    await button(page, "Cancel").waitFor();
  };
  const readMail = async () => {
    const response = await fetch("http://127.0.0.1:8025/emails", { headers: { "x-test-mailbox": "local" } });
    return (await response.json()).filter(m => m.to[0] === email);
  };
  const login = async (page, beforeConsume) => {
    const before = (await readMail()).length;
    await request(page);
    const deadline = Date.now() + 30000;
    let messages;
    do {
      await new Promise(resolve => setTimeout(resolve, 250));
      messages = await readMail();
    } while (messages.length === before && Date.now() < deadline);
    assert.ok(messages.length > before, "No sign-in email delivered");
    const link = messages.at(-1).text.split("\n").at(-1);
    assert.ok(link.startsWith(origin + "/#login="));
    if (!beforeConsume || await beforeConsume(link) !== false) await page.goto(link);
    await page.getByText("This browser", { exact: true }).waitFor();
    assert.ok(!page.url().includes("login="));
    assert.equal((await list(page)).body.email, email);
  };

  const syncStorageKey = "wenvy.dashboard.sync";
  const savedSync = JSON.stringify({ repo: "disposable-test-repo", branch: "main" });
  const saveSync = page => page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), {
    key: syncStorageKey, value: savedSync
  });
  const readSync = page => page.evaluate(key => sessionStorage.getItem(key), syncStorageKey);
  const sessionUrl = api + "/v1/auth/sessions";
  const blockSessions = page => page.route(sessionUrl, route => route.fulfill({
    status: 503, headers: { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" }
  }));
  const sql = statement => execFileSync("psql", [database, "-v", "ON_ERROR_STOP=1", "-c", statement]);

  const first = await device();
  await request(first, "cancel-" + email);
  await button(first, "Cancel").click();
  await button(first, "Send sign-in link").waitFor();
  assert.equal((await list(first)).status, 401);
  await login(first, async link => {
    // Fail the actual session insert for this test account, then reopen its email link.
    sql("ALTER TABLE web_sessions ADD CONSTRAINT test_sign_in_retry CHECK (email <> '" + email + "') NOT VALID");
    try {
      await first.goto(link);
      await first.getByRole("alert").filter({ hasText: "Sign-in is temporarily unavailable" }).waitFor();
    } finally {
      sql("ALTER TABLE web_sessions DROP CONSTRAINT test_sign_in_retry");
    }
    await saveSync(first);
    await blockSessions(first);
    await first.goto(link);
    await first.getByRole("alert").filter({ hasText: "The request failed" }).waitFor();
    assert.equal(await readSync(first), null, "Confirmed sign-in clears sync even when the session read fails");
    await first.unroute(sessionUrl);
    await first.evaluate(() => window.dispatchEvent(new Event("focus")));
    await first.getByText("This browser", { exact: true }).waitFor();
    // The helper normally navigates to the link after this hook. The hash was already consumed.
    return false;
  });
  const session = (await first.context().cookies()).find(c => c.name === "wenvy-session");
  assert.ok(session?.httpOnly && session.sameSite === "Strict");
  await first.reload();
  await first.getByRole("link", { name: "account" }).click();
  await button(first, "Sign out").waitFor();

  await saveSync(first);
  await first.getByRole("link", { name: "overview" }).click();
  await first.getByRole("heading", { name: "Account", exact: true }).waitFor({ state: "detached" });
  await first.getByRole("link", { name: "account" }).click();
  await button(first, "Sign out").waitFor();
  assert.equal(await readSync(first), savedSync);

  await blockSessions(first);
  await first.evaluate(() => window.dispatchEvent(new Event("focus")));
  await first.getByRole("alert").filter({ hasText: "The request failed" }).waitFor();
  assert.equal(await button(first, "Sign out").count(), 1);
  await first.unroute(sessionUrl);

  let releaseSessionRead;
  const delayedSessionRead = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Expected an Account session refresh")), 12000);
    releaseSessionRead = route => { clearTimeout(timeout); resolve(route); };
  });
  await first.route(sessionUrl, route => {
    releaseSessionRead(route);
  });
  await first.evaluate(() => window.dispatchEvent(new Event("focus")));
  const staleRead = await delayedSessionRead;
  await first.getByRole("link", { name: "overview" }).click();
  await first.getByRole("heading", { name: "Account", exact: true }).waitFor({ state: "detached" });
  await staleRead.fulfill({
    status: 401, headers: { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" }
  });
  await first.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await readSync(first), savedSync, "An Account response after unmount must leave sync intact");
  await first.unroute(sessionUrl);
  await first.getByRole("link", { name: "account" }).click();
  await button(first, "Sign out").waitFor();

  const second = await device();
  await login(second);
  await button(second, "Revoke").click();
  await button(second, "Revoke").waitFor({ state: "detached" });
  assert.equal((await list(first)).status, 401);
  assert.equal((await list(second)).body.sessions.length, 1);
  await first.reload();
  await first.getByRole("link", { name: "account" }).click();
  await login(first);
  await saveSync(first);
  await blockSessions(first);
  await button(first, "Sign out everywhere").click();
  await button(first, "Send sign-in link").waitFor();
  assert.equal(await readSync(first), null, "Confirmed sign-out clears sync when the session list is unavailable");
  await first.unroute(sessionUrl);
  assert.equal((await list(first)).status, 401);
  assert.equal((await list(second)).status, 401);

  await login(first);
  execFileSync("psql", [database, "-v", "ON_ERROR_STOP=1", "-c",
    "UPDATE web_sessions SET expires_at = now() - interval '1 second' WHERE email = '" + email + "'"]);
  assert.equal((await list(first)).status, 401);
  await first.reload();
  await first.getByRole("link", { name: "account" }).click();
  await button(first, "Send sign-in link").waitFor();
  console.log("Passed sign-in, database retry, session-list failures, cancellation, reload, device revocation, global logout and expiry.");
} finally {
  await browser.close();
  mailbox.close();
}
