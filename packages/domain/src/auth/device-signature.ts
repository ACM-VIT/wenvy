// OpenSSH PROTOCOL.sshsig v1. Restrict the envelope to Ed25519, our namespace,
// no reserved data and SHA-512. Web Crypto verifies the actual signature.
export const deviceNamespace = "cli.wenvy.dev";
const algorithm = "ssh-ed25519";
const magic = "SSHSIG";

function uint32(n: number) {
  return String.fromCharCode(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}
function field(binary: string) { return uint32(binary.length) + binary; }
function bytes(binary: string) { return Uint8Array.from(binary, c => c.charCodeAt(0)); }
function binary(buffer: ArrayBuffer) { return String.fromCharCode(...new Uint8Array(buffer)); }

export async function parseDeviceKey(publicKey: string) {
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]{68})$/u.exec(publicKey);
  if (!match) return null;
  const blob = atob(match[1]!);
  const prefix = field(algorithm) + uint32(32);
  if (!blob.startsWith(prefix) || blob.length !== prefix.length + 32) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes(blob));
  const fingerprint = "SHA256:" + btoa(binary(digest)).replace(/=+$/u, "");
  return { fingerprint, blob, raw: bytes(blob.slice(prefix.length)) };
}

export function deviceMessage(origin: string, purpose: "enroll" | "login", fingerprint: string, challenge: string) {
  return ["wenvy-device-v1", origin, purpose, fingerprint, challenge].join("\n");
}

export async function verifyDeviceSignature(publicKey: string, message: string, signature: string) {
  const key = await parseDeviceKey(publicKey);
  if (!key || !/^[A-Za-z0-9+/]+={0,2}$/u.test(signature)) return false;
  const parameters = field(deviceNamespace) + field("") + field("sha512");
  const signatureHeader = field(algorithm) + uint32(64);
  const prefix = magic + uint32(1) + field(key.blob) + parameters + uint32(signatureHeader.length + 64) + signatureHeader;
  try {
    const blob = atob(signature);
    if (!blob.startsWith(prefix) || blob.length !== prefix.length + 64) return false;
    const digest = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(message));
    const signed = bytes(magic + parameters + field(binary(digest)));
    const imported = await crypto.subtle.importKey("raw", key.raw, "Ed25519", false, ["verify"]);
    return crypto.subtle.verify("Ed25519", imported, bytes(blob.slice(prefix.length)), signed);
  } catch {
    return false;
  }
}
