import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { cliSession, deviceCode, deviceFingerprint, deviceList, sha256HexSchema } from "@wenvy/contracts";
import { deviceMessage, deviceNamespace, parseDeviceKey } from "@wenvy/domain";

function apiOrigin(remote: string) {
  const url = new URL(remote);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Device commands require an HTTPS API origin.");
  }
  return url.origin;
}

function sessionFile(origin: string) {
  const id = createHash("sha256").update(origin).digest("hex");
  return join(homedir(), ".wenvy", "sessions", id + ".json");
}

function readSession(origin: string) {
  const path = sessionFile(origin);
  try {
    const session = cliSession.parse(JSON.parse(readFileSync(path, "utf8")));
    if (Date.parse(session.expiresAt) > Date.now()) return session;
    rmSync(path, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Cannot read the local device session. Run wenvy login again.");
    }
  }
  return undefined;
}

export function deviceToken(remote: string) {
  const url = new URL(remote);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/") return;
  return readSession(url.origin)?.token;
}

function saveSession(origin: string, session: ReturnType<typeof cliSession.parse>) {
  const path = sessionFile(origin);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(session), { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function request(origin: string, path: string, body?: object, token?: string) {
  const response = await fetch(origin + "/v1/cli/" + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
    ...(body && { body: JSON.stringify(body) })
  });
  if (response.status === 401 && path === "logout") return {};
  if (response.status === 401) {
    throw new Error(token ? "Session expired or revoked. Run wenvy login." :
      "Proof rejected. Check the key, complete wenvy keys add in Account and try again.");
  }
  if (response.status === 409) throw new Error("No active device with that fingerprint.");
  if (!response.ok) throw new Error("Device request failed with HTTP " + response.status);
  return await response.json() as Record<string, unknown>;
}

interface Remote { remoteUrl: string }
interface Identity extends Remote { key: string }

async function prove(options: Identity, purpose: "enroll" | "login") {
  const origin = apiOrigin(options.remoteUrl);
  const path = resolve(options.key);
  // Only OpenSSH opens the private key. Strip comments before sending the public half.
  const pub = path.endsWith(".pub") ? path : path + ".pub";
  const publicKey = readFileSync(pub, "utf8").trim().split(/\s+/u, 2).join(" ");
  const key = await parseDeviceKey(publicKey);
  if (!key) throw new Error("Only OpenSSH Ed25519 keys are supported. Generate one with ssh-keygen -t ed25519.");
  const { fingerprint } = key;
  const start = await request(origin, "challenges", { purpose, publicKey });
  if (!sha256HexSchema.safeParse(start.challenge).success) throw new Error("Invalid device challenge.");
  const challenge = start.challenge as string;
  const signed = spawnSync("ssh-keygen", ["-Y", "sign", "-q", "-n", deviceNamespace, "-f", path, "-"], {
    input: deviceMessage(origin, purpose, fingerprint, challenge), encoding: "utf8"
  });
  const match = /^-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END SSH SIGNATURE-----\s*$/u
    .exec(signed.stdout ?? "");
  if (signed.status !== 0 || !match) {
    throw new Error("OpenSSH signing failed. Check ssh-keygen, the key pair and ssh-agent.");
  }
  const signature = match[1]!.replace(/\s/gu, "");
  const result = await request(origin, "prove", { challenge, signature });
  if (result.fingerprint !== fingerprint) throw new Error("Device fingerprint mismatch.");
  if (purpose === "enroll") {
    const { code } = deviceCode.parse({ code: result.code });
    console.log("Fingerprint: " + fingerprint);
    console.log("Pairing code: " + code);
    console.log("In Dashboard → Account, enter this code within five minutes. Confirm the matching fingerprint, then run wenvy login.");
  } else {
    const session = cliSession.parse(result);
    saveSession(origin, session);
    console.log("Signed in with " + fingerprint + " until " + session.expiresAt);
  }
}

function activeSession(origin: string) {
  const session = readSession(origin);
  if (!session) throw new Error("Run wenvy login first.");
  return session;
}

export function registerDeviceCommands(program: Command, remote: string) {
  const api = (command: Command) => command.option("--remote-url <origin>", "HTTPS API origin", remote);
  const identity = (command: Command) => api(command).option("--key <path>",
    "OpenSSH Ed25519 identity or agent-backed .pub file", join(homedir(), ".ssh", "id_ed25519"));
  const keys = program.command("keys").description("Manage SSH devices for your account");
  identity(keys.command("add").description("Prove ownership and pair a key with Dashboard → Account"))
    .action((options: Identity) => prove(options, "enroll"));
  identity(program.command("login").description("Sign in with a registered device"))
    .action((options: Identity) => prove(options, "login"));
  api(keys.command("list").description("Show active and revoked devices")).action(async (options: Remote) => {
    const origin = apiOrigin(options.remoteUrl);
    const session = activeSession(origin);
    const { devices } = deviceList.parse(await request(origin, "devices", undefined, session.token));
    for (const device of devices) {
      const current = device.fingerprint === session.fingerprint ? " (current)" : "";
      console.log([device.revokedAt ? "revoked" : "active", device.fingerprint, device.label + current].join("\t"));
    }
  });
  api(keys.command("revoke <fingerprint>").description("Revoke a device by its full SHA256 fingerprint"))
    .action(async (fingerprint: string, options: Remote) => {
      const origin = apiOrigin(options.remoteUrl);
      if (!deviceFingerprint.safeParse({ fingerprint }).success) throw new Error("Copy the full SHA256 fingerprint from wenvy keys list.");
      const session = activeSession(origin);
      await request(origin, "devices/revoke", { fingerprint }, session.token);
      if (session.fingerprint === fingerprint) rmSync(sessionFile(origin), { force: true });
      console.log("Revoked " + fingerprint);
    });
  api(program.command("logout").description("End the current CLI session")).action(async (options: Remote) => {
    const origin = apiOrigin(options.remoteUrl);
    const session = readSession(origin);
    if (session) {
      await request(origin, "logout", {}, session.token);
      rmSync(sessionFile(origin), { force: true });
    }
    console.log("Signed out of " + origin);
  });
}
