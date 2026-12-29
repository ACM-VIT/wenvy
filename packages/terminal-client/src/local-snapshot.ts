import { createHash } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import sodium from "libsodium-wrappers";
import { canonicalizeEnvSnapshot, decodeCanonicalSnapshot, formatEnvText, snapshotCodecVersion } from "@wenvy/domain";

export interface LocalKeys {
  org: string;
  repo: string;
  branch: string;
  epoch: number;
  repoKey: string;
  signingSeed: string;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const id = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !/[\uD800-\uDFFF]/u.test(value);

function hex(input: unknown, size?: number): Buffer {
  if (typeof input !== "string" || !/^(?:[0-9a-f]{2})+$/u.test(input) ||
      (size !== undefined && input.length !== size * 2)) throw new Error("invalid binary field");
  return Buffer.from(input, "hex");
}

function keyMaterial(keys: LocalKeys) {
  if (!id(keys.org) || !id(keys.repo) || !id(keys.branch) || !Number.isSafeInteger(keys.epoch) || keys.epoch < 1) {
    throw new Error("invalid key scope");
  }
  const pair = sodium.crypto_sign_seed_keypair(hex(keys.signingSeed, 32));
  return { ...pair, key: hex(keys.repoKey, 32), signer: hash(pair.publicKey) };
}

function signedMessage(header: unknown[], data: Uint8Array) {
  return encode(["wenvy-sign", 1, header, hash(data)]);
}

export async function encryptSnapshot(source: string, keys: LocalKeys, commit: string, parent: string | null) {
  await sodium.ready;
  if (!id(commit) || (parent !== null && !id(parent))) throw new Error("invalid commit metadata");
  const material = keyMaterial(keys);
  const nonce = sodium.randombytes_buf(24);
  const header = ["snapshot", 1, keys.org, keys.repo, keys.epoch, keys.branch, commit, parent,
    snapshotCodecVersion, sodium.to_hex(nonce), material.signer];
  const snapshot = await canonicalizeEnvSnapshot(source);
  const data = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    Buffer.from(snapshot.canonicalText), encode(header), null, nonce, material.key
  );
  const signature = sodium.crypto_sign_detached(signedMessage(header, data), material.privateKey);
  return encode([header, sodium.to_hex(data), sodium.to_hex(signature)]);
}

export async function decryptSnapshot(bytes: Buffer, keys: LocalKeys): Promise<string> {
  await sodium.ready;
  try {
    const record: unknown = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(record) || record.length !== 3 || !encode(record).equals(bytes)) throw Error();
    const [header, payload, signature] = record;
    if (!Array.isArray(header) || header.length !== 11 || header[0] !== "snapshot") throw Error();
    if (header[1] !== 1 || header[8] !== snapshotCodecVersion) throw new Error("unsupported-version");
    const material = keyMaterial(keys);
    if (header[2] !== keys.org || header[3] !== keys.repo || header[4] !== keys.epoch ||
        header[5] !== keys.branch || !id(header[6]) || !(header[7] === null || id(header[7])) ||
        header[10] !== material.signer) throw Error();
    const data = hex(payload);
    if (!sodium.crypto_sign_verify_detached(hex(signature, 64), signedMessage(header, data), material.publicKey)) {
      throw Error();
    }
    const plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null, data, encode(header), hex(header[9], 24), material.key
    );
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plaintext);
    return formatEnvText(decodeCanonicalSnapshot(text));
  } catch (error) {
    if (error instanceof Error && error.message === "unsupported-version") throw error;
    throw new Error("snapshot verification failed");
  }
}

// Create only the explicit destination after authentication. No plaintext staging files.
export function exportNew(path: string, content: string | Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, content);
  } catch (error) {
    unlinkSync(path);
    throw error;
  } finally {
    closeSync(fd);
  }
}

async function readKeys(path: string): Promise<LocalKeys> {
  await sodium.ready;
  try {
    const keys = JSON.parse(await readFile(path, "utf8")) as LocalKeys;
    keyMaterial(keys);
    return keys;
  } catch {
    throw new Error("cannot read local test key file");
  }
}

export function registerLocalCommands(program: Command) {
  program.command("snapshot:keygen")
    .description("Create a disposable offline test key bundle outside your repository")
    .requiredOption("--org <id>").requiredOption("--repo <id>").requiredOption("--branch <name>")
    .requiredOption("--output-file <path>")
    .action(async ({ org, repo, branch, outputFile }) => {
      await sodium.ready;
      const keys: LocalKeys = { org, repo, branch, epoch: 1,
        signingSeed: sodium.to_hex(sodium.randombytes_buf(32)), repoKey: sodium.to_hex(sodium.randombytes_buf(32)) };
      keyMaterial(keys);
      exportNew(outputFile, encode(keys));
    });
  program.command("snapshot:encrypt <source>")
    .description("Encrypt and sign a local env file with a disposable test bundle")
    .requiredOption("--key-file <path>").requiredOption("--output-file <path>")
    .option("--commit-id <id>").option("--parent-commit-id <id>")
    .action(async (source, opts) => {
      const keys = await readKeys(opts.keyFile);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(source));
      const commit = opts.commitId ?? "commit_" + sodium.to_hex(sodium.randombytes_buf(16));
      exportNew(opts.outputFile, await encryptSnapshot(text, keys, commit, opts.parentCommitId ?? null));
    });
  program.command("snapshot:decrypt <snapshot>")
    .description("Verify a local snapshot and export its values to a new file")
    .requiredOption("--key-file <path>").requiredOption("--output-file <path>")
    .action(async (snapshot, opts) => {
      const keys = await readKeys(opts.keyFile);
      exportNew(opts.outputFile, await decryptSnapshot(await readFile(snapshot), keys));
    });
}
