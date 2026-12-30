import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { parseEnvText } from "@wenvy/domain";
import { decryptSnapshot, encryptSnapshot, exportNew } from "../../packages/terminal-client/src/local-snapshot.js";

const keys = { org: "org_demo", repo: "repo_demo_0000001", epoch: 1, branch: "main",
  signingSeed: "01".repeat(32), repoKey: "05".repeat(32) };

it("reads the public v1 snapshot from the trust-model proposal (0b1fbd6)", async () => {
  const record = [
    [
        "snapshot",
        1,
        "org_demo",
        "repo_demo_0000001",
        1,
        "main",
        "commit_demo_00001",
        null,
        1,
        "3a4211377eebec77e1cd3cc07742ca4616f58f69d54b8248",
        "34750f98bd59fcfc946da45aaabe933be154a4b5094e1c4abf42866505f3c97e"
    ],
    "c9fe7958a072bd76e90f5a2a060bfe70eb515aec30274e79bcdc7bad",
    "c65f2030d08d079a34d02d79d10cae76b810848ee00fa3ac5575ea593a4dbf02020346640cc0d44bd93eff4c480fff1bdd2a79eae3b29c591de2a95ca6a5a102"
];
  expect(await decryptSnapshot(Buffer.from(JSON.stringify(record)), keys)).toBe("A=one\nB=two\n");
});

it("uses distinct nonces and verifies scope, signature, codec and authenticated bytes", async () => {
  const source = "A=\"line\\nsecret\"\nB=b64:ABC\n";
  const seal = () => encryptSnapshot(source, keys, "commit", null);
  const first = await seal();
  const second = await seal();
  expect(first.equals(second)).toBe(false);
  for (const bytes of [first, second]) {
    expect(bytes.toString()).not.toContain("secret");
    expect(parseEnvText(await decryptSnapshot(bytes, keys))).toEqual(parseEnvText(source));
  }
  for (const bad of [first.subarray(2), Buffer.concat([first, Buffer.from("\n")])]) {
    await expect(decryptSnapshot(bad, keys)).rejects.toThrow("verification failed");
  }
  for (const change of [{ repoKey: "09".repeat(32) }, { signingSeed: "08".repeat(32) }, { branch: "dev" }]) {
    await expect(decryptSnapshot(first, { ...keys, ...change })).rejects.toThrow("verification failed");
  }
  for (const position of [1, 8, 6, 9]) {
    const record = JSON.parse(first.toString());
    record[0][position] = position === 6 ? "other" : 2;
    await expect(decryptSnapshot(Buffer.from(JSON.stringify(record)), keys)).rejects.toThrow(
      [1, 8].includes(position) ? "unsupported-version" : "verification failed"
    );
  }
});

it("exports only to a new private file and leaves no temporary files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wenvy-export-"));
  const path = join(dir, "out.env");
  exportNew(path, "A=first\n");
  expect(() => exportNew(path, "A=second\n")).toThrow();
  expect(await readFile(path, "utf8")).toBe("A=first\n");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(await readdir(dir)).toEqual(["out.env"]);
});
