import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { sha256Hex } from "@wenvy/domain";
import { createHonoApp } from "../../apps/web-worker/src/worker/hono-app.js";

it("distinguishes health, credential validity and scoped permissions without touching branch state", async () => {
  const good = "disposable-doctor-token";
  const expired = "expired-doctor-token";
  const credentials = new Map([[await sha256Hex(good), {}], [await sha256Hex(expired), { expiresAt: "2000-01-01" }]]);
  const markLastUsed = vi.fn();
  const app = createHonoApp({
    serviceAccountTokenRepository: {
      async findByTokenHash({ tokenHash }) {
        const credential = credentials.get(tokenHash);
        return credential ? {
          tokenId: "test-token",
          serviceAccountId: "test-account",
          organizationId: null,
          repoId: "git_example",
          policy: { status: "active", allowedBranches: ["preview/*"], capabilities: "pull-only", ...credential }
        } : null;
      },
      markLastUsed
    }
  });
  const paths: string[] = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url!);
    const headers = new Headers();
    if (req.headers.authorization) headers.set("Authorization", req.headers.authorization);
    const response = await app.request("http://127.0.0.1" + req.url, { headers });
    res.writeHead(response.status);
    res.end(await response.text());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const socket = server.address();
  if (!socket || typeof socket === "string") throw new Error("Missing local test address");
  const remoteUrl = "http://127.0.0.1:" + socket.port;
  const root = await mkdtemp(join(tmpdir(), "wenvy-doctor-"));
  await mkdir(join(root, ".wenvy"));
  await writeFile(join(root, ".wenvy", "config.json"), JSON.stringify({ remoteUrl, repo: "git_example", branch: "preview/a" }));

  async function doctor(token: string, ...options: string[]) {
    try {
      const result = await promisify(execFile)(process.execPath, [
        "--import", "tsx", "packages/terminal-client/src/cli-entry.ts", "doctor", ...options
      ], { env: { ...process.env, WENVY_PROJECT_DIR: root, WENVY_TOKEN: token } });
      return { success: true, output: result.stdout };
    } catch (error) {
      return { success: false, output: (error as { stdout: string }).stdout };
    }
  }

  try {
    const valid = await doctor(good);
    expect(valid).toMatchObject({ success: true });
    expect(valid.output).toMatch(/credential: valid[\s\S]*pull: allowed[\s\S]*push: denied/u);
    const wrongBranch = await doctor(good, "--branch", "production");
    expect(wrongBranch.success).toBe(false);
    expect(wrongBranch.output).toMatch(/credential: valid[\s\S]*pull: denied/u);
    const wrongRepo = await doctor(good, "--repo", "git_other");
    expect(wrongRepo.success).toBe(false);
    expect(wrongRepo.output).toMatch(/credential: valid[\s\S]*pull: denied/u);
    for (const token of ["unknown-doctor-token", expired]) {
      const invalid = await doctor(token);
      expect(invalid.success).toBe(false);
      expect(invalid.output).toMatch(/remote health[\s\S]*credential rejected/u);
      expect(invalid.output).not.toContain(token);
    }
    expect((await doctor("")).output).toContain("token missing");
    const before = paths.length;
    const local = await doctor(good, "--skip-network");
    expect(local.success).toBe(true);
    expect(local.output).toContain("Local checks passed.");
    expect(paths).toHaveLength(before);
    expect(paths.every(path => /^\/health$|\/access$/u.test(path))).toBe(true);
    expect(markLastUsed).not.toHaveBeenCalled();
    expect(valid.output).not.toContain(good);
    await new Promise<void>(resolve => server.close(() => resolve()));
    const offline = await doctor(good);
    expect(offline.success).toBe(false);
    expect(offline.output).toContain("API unreachable");
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}, 45000);
