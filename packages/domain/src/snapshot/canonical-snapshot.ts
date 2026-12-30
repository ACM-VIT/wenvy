export interface CanonicalSnapshot {
  readonly canonicalText: string;
  readonly sha256Hex: string;
}

export type SnapshotInput = string | Readonly<Record<string, string>>;

export async function canonicalizeEnvSnapshot(input: SnapshotInput): Promise<CanonicalSnapshot> {
  const entries = typeof input === "string" ? parseEnvText(input) : Object.entries(input);
  const normalizedEntries = entries
    .map(([key, value]) => [normalizeKey(key), encodeValue(value)] as const)
    .sort(([leftKey], [rightKey]) => compareUtf8(leftKey, rightKey));

  const canonicalText = `${normalizedEntries
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")}\n`;

  return {
    canonicalText,
    sha256Hex: await sha256Hex(canonicalText)
  };
}

export const snapshotCodecVersion = 1;

function invalid(line: number): never {
  throw new Error('Invalid env line ' + line);
}

function validText(value: string): boolean {
  return !/[\uD800-\uDFFF]/u.test(value);
}

// Source and wire formats intentionally have separate parsers. A user value
// beginning with b64: is literal, whereas on the wire it is always an escape.
export function parseEnvText(input: string): Array<[string, string]> {
  const entries = new Map<string, string>();
  for (const [index, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([^\r]*)$/u.exec(line);
    if (!match || !match[1] || entries.has(match[1])) invalid(index + 1);
    let value = match[2]!;
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        invalid(index + 1);
      }
    } else if (value.startsWith("'")) {
      if (!/^'[^']*'$/u.test(value)) invalid(index + 1);
      value = value.slice(1, -1);
    }
    if (!validText(value)) invalid(index + 1);
    entries.set(match[1], value);
  }
  return [...entries];
}

export function decodeCanonicalSnapshot(text: string, version = snapshotCodecVersion): Record<string, string> {
  if (version !== snapshotCodecVersion) throw new Error("unsupported-version");
  if (!text) invalid(1);
  if (text === "\n") return {};
  const lines = text.split("\n");
  if (lines.pop() !== "") invalid(lines.length + 1);
  const entries = new Map<string, string>();
  let previous = "";
  for (const [index, line] of lines.entries()) {
    const split = line.indexOf("=");
    const key = line.slice(0, split);
    if (split < 1 || !keyPattern.test(key) || key <= previous) invalid(index + 1);
    const raw = line.slice(split + 1);
    let value = raw;
    if (raw.startsWith("b64:")) {
      try {
        const bytes = Uint8Array.from(atob(raw.slice(4)), char => char.charCodeAt(0));
        value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        invalid(index + 1);
      }
    }
    if (!validText(value) || encodeValue(value) !== raw) invalid(index + 1);
    entries.set(key, value);
    previous = key;
  }
  return Object.fromEntries(entries);
}

export function formatEnvText(values: Readonly<Record<string, string>>): string {
  return Object.entries(values).map(([key, value]) => {
    const literal = /^[A-Za-z0-9_./:-]*$/u.test(value) ? value : JSON.stringify(value);
    return normalizeKey(key) + "=" + literal + "\n";
  }).join("");
}

export function encodeValue(value: string): string {
  if (!validText(value)) throw new Error("Invalid environment text");
  if (!requiresBase64(value)) return value;
  return `b64:${bytesToBase64(new TextEncoder().encode(value))}`;
}

export function requiresBase64(value: string): boolean {
  return value.startsWith("b64:") || /[\r\n=\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return bytesToHex(new Uint8Array(digest));
}

const keyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function normalizeKey(key: string): string {
  if (!keyPattern.test(key)) {
    throw new Error(`Invalid env key`);
  }
  return key;
}

function compareUtf8(left: string, right: string): number {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    const diff = leftBytes[index]! - rightBytes[index]!;
    if (diff !== 0) return diff;
  }
  return leftBytes.length - rightBytes.length;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}
