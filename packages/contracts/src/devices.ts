import { z } from "zod";
import { sha256HexSchema } from "./http-contracts.js";

export const deviceChallenge = z.strictObject({
  purpose: z.enum(["enroll", "login"]),
  publicKey: z.string().max(100).regex(/^ssh-ed25519 [A-Za-z0-9+/]{68}$/u, "Use an OpenSSH Ed25519 public key")
});
export const deviceProof = z.strictObject({
  challenge: sha256HexSchema,
  signature: z.string().max(512).regex(/^[A-Za-z0-9+/]+={0,2}$/u)
});
export const deviceCode = z.strictObject({ code: sha256HexSchema });
export const deviceFingerprint = z.strictObject({ fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u) });
export const confirmDevice = deviceCode.extend({
  ...deviceFingerprint.shape,
  label: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} ._-]+$/u)
});
export const cliSession = z.strictObject({
  token: z.string().regex(/^wd1_[a-f0-9]{64}$/u),
  expiresAt: z.string().datetime(),
  ...deviceFingerprint.shape
});
export const deviceList = z.strictObject({
  devices: z.array(z.strictObject({
    ...deviceFingerprint.shape,
    label: confirmDevice.shape.label,
    revokedAt: z.string().datetime().nullable(),
    lastUsedAt: z.string().datetime().nullable()
  }))
});
