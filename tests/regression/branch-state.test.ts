import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { branchState } from "../../packages/terminal-client/src/branch-state.js";

it("isolates caches and ignores interrupted writes and pruned state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wenvy-cache-"));
  const scope = { repo: "one", remoteUrl: "https://example.test", branch: "feat/a" };
  const cache = branchState(dir, scope);
  await cache.save({ head: "commit_0000000000001" });
  const directory = join(dir, "cache", "branches");
  await writeFile(join(directory, "partial.tmp"), "{");
  await cache.save({
    head: "commit_0000000000001",
    pending: { fingerprint: "a".repeat(64), commitId: "short", idempotencyKey: "retry_0000000000001" }
  });
  expect(await cache.read()).toEqual({ head: "commit_0000000000001" });
  expect((await cache.read()).head).toBe("commit_0000000000001");
  for (const change of [{ branch: "main" }, { repo: "two" }, { remoteUrl: "https://other.test" }]) {
    expect((await branchState(dir, { ...scope, ...change }).read()).head).toBeNull();
  }
  await rm(directory, { recursive: true });
  expect((await cache.read()).head).toBeNull();
});

it("recovers a failed upload and a lost commit response, then catches a stale write", async () => {
  const root = await mkdtemp(join(tmpdir(), "wenvy-retry-"));
  const file = join(root, "input.enc");
  await writeFile(file, "opaque");
  let head: string | null = null;
  const intents: { nextCommit: string; expectedHead: string | null }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (value: unknown) => res.end(JSON.stringify(value));
    if (req.method === "PUT") {
      if (intents.length === 1) return res.destroy();
      return send({ objectKey: "blob" });
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url?.endsWith("/pull")) {
      return send({ status: !head ? "empty" : body.knownHead === head ? "up-to-date" : "snapshot", headCommit: head });
    }
    if (req.url?.endsWith("/intent")) {
      intents.push(body);
      if (head === body.nextCommit) return send({ status: "duplicate" });
      if (body.expectedHead !== head) {
        res.statusCode = 409;
        return send({ status: "conflict" });
      }
      return send({ status: "accepted" });
    }
    const duplicate = head === body.commitId;
    head = body.commitId;
    if (intents.length === 2) return res.destroy();
    return send({ status: duplicate ? "duplicate" : "committed", headCommit: head, commit: head });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const run = (...args: string[]) => promisify(execFile)(process.execPath,
      ["--import", "tsx", "packages/terminal-client/src/cli-entry.ts", ...args,
        "--remote-url", "http://127.0.0.1:" + address.port, "--repo", "example", "--branch", "main"],
      { env: { ...process.env, WENVY_PROJECT_DIR: root, WENVY_TOKEN: "token-sentinel" } });
    await expect(run("push", file, "--commit-id", "short")).rejects.toThrow(/--commit-id must contain/);
    await expect(run("push", file, "--idempotency-key", "short")).rejects.toThrow(/--idempotency-key must contain/);
    expect(intents).toHaveLength(0);
    expect((await run("pull")).stdout).toContain("empty");
    await expect(run("push", file)).rejects.toThrow();
    expect((await run("pull")).stdout).toContain("empty");
    await expect(run("push", file)).rejects.toThrow();
    await run("push", file);
    expect(intents[0]).toEqual(intents[1]);
    expect(intents[1]).toEqual(intents[2]);
    await writeFile(file, "new bytes");
    await run("push", file);
    expect(intents[3]!.expectedHead).toBe(intents[0]!.nextCommit);
    expect((await run("pull")).stdout).toContain("up-to-date");
    head = "commit_external_00001";
    await expect(run("push", file)).rejects.toThrow(/reconcile/);
    expect(await readFile(file, "utf8")).toBe("new bytes");
    const dir = join(root, ".wenvy/cache/branches");
    for (const path of await readdir(dir)) expect(await readFile(join(dir, path), "utf8")).not.toMatch(/token-sentinel|new bytes/);
  } finally {
    server.close();
  }
}, 45000);
