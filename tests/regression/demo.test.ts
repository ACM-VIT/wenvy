import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { demoCommands } from "../../packages/terminal-client/src/demo.js";

it("runs the documented demo against an empty branch and verifies both writes", async () => {
  expect(await readFile("README.md", "utf8")).toContain(demoCommands.join("\n"));
  const dir = await mkdtemp(join(tmpdir(), "wenvy-demo-"));
  const branch = "/v1/repos/repo_01JY7X0WENVYAAA/branches/main";
  const commits: string[] = [];
  let bytes = Buffer.alloc(0);
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const head = commits.at(-1) ?? null;
    const json = (data: unknown) => res.end(JSON.stringify(data));
    if (req.url === "/health") return json({});
    if (req.headers.authorization !== "Bearer demo-only") return res.writeHead(401).end();
    if (req.url === branch + "/push/intent" || req.url === branch + "/push/commit") {
      const data = JSON.parse(body.toString());
      if (data.expectedHead !== head) return res.writeHead(409).end();
      if (req.url.endsWith("/intent")) return json({});
      if (data.parentCommitId !== head) return res.writeHead(409).end();
      commits.push(data.commitId);
      return json({ headCommit: data.commitId });
    }
    if (req.method === "PUT" && req.url?.startsWith("/v1/blobs/")) {
      bytes = body;
      return json({ objectKey: "demo.enc" });
    }
    if (req.url === branch + "/pull") {
      return json({ headCommit: head, snapshot: {
        commit: head, ciphertextSize: bytes.length,
        ciphertextSha256: createHash("sha256").update(bytes).digest("hex")
      } });
    }
    if (req.url === branch + "/blobs/" + head) return res.end(bytes);
    return res.writeHead(404).end();
  });
  try {
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test port");
    // Skip global installation. Optionally exercise a clean npm install instead of the source.
    const run = process.env.WENVY_TEST_BIN ? '"$WENVY_TEST_BIN"' : 'node --import "$TSX_PATH" "$CLI_PATH"';
    const script = [`wenvy() { ${run} "$@"; }`, ...demoCommands.slice(1)].join("\n");
    const { stdout } = await promisify(execFile)("bash", ["-eu", "-c", script], {
      cwd: dir,
      env: {
        ...process.env, CLI_PATH: resolve("packages/terminal-client/src/cli-entry.ts"),
        TSX_PATH: import.meta.resolve("tsx"), WENVY_PROJECT_DIR: dir,
        WENVY_REPO: "repo_01JY7X0WENVYAAA", WENVY_TOKEN: "demo-only",
        WENVY_API: `http://127.0.0.1:${address.port}`
      }
    });
    expect(stdout).toContain("A=one\nB=two");
    expect(stdout).not.toContain("demo-only");
    expect(new Set(commits).size).toBe(2);
    expect(await readFile(join(dir, "pulled.enc"), "utf8")).toBe("demo-two");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
