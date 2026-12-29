// Interoperability check for public test vectors only. Never use these keys for real data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sodium from "libsodium-wrappers";

await sodium.ready;
const fixture = JSON.parse(await readFile(new URL("./dummy.json", import.meta.url), "utf8"));
const bytes = hex => Buffer.from(hex, "hex");
const hex = data => Buffer.from(data).toString("hex");
const encode = data => Buffer.from(JSON.stringify(data));
const hash = data => createHash("sha256").update(data).digest("hex");
const signer = sodium.crypto_sign_seed_keypair(bytes(fixture.signingSeed)).publicKey;
assert.equal(hex(signer), fixture.signingPublicKey);

function verify([header, ciphertext, signature]) {
  if (header[1] !== 1 || (header[0] === "snapshot" && header[8] !== 1)) {
    throw new Error("unsupported-version");
  }
  if (header[0] === "team" && !["device", "recovery"].includes(header[5])) {
    throw new Error("unsupported-recipient");
  }
  assert.equal(header.at(-1), hash(signer));
  const payload = bytes(ciphertext);
  const message = encode(["wenvy-sign", 1, header, hash(payload)]);
  assert.ok(sodium.crypto_sign_verify_detached(bytes(signature), message, signer), "invalid signature");
  return payload;
}

function open(record, key) {
  const [header] = record;
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
    null, verify(record), encode(header), bytes(header.at(-2)), key
  );
}

for (const { seed, publicKey, envelope } of fixture.recipients) {
  const pair = sodium.crypto_box_seed_keypair(bytes(seed));
  assert.equal(hex(pair.publicKey), publicKey);
  assert.equal(envelope[0][6], hash(pair.publicKey));
  const team = sodium.crypto_box_seal_open(verify(envelope), pair.publicKey, pair.privateKey);
  assert.equal(hex(team), fixture.teamKey);
  const repo = open(fixture.repository, team);
  assert.equal(hex(repo), fixture.repoKey);
  assert.equal(Buffer.from(open(fixture.snapshot, repo)).toString(), fixture.plaintext);
}

for (const { field, value, error } of fixture.negative) {
  const record = structuredClone(field === "recipient" ? fixture.recipients[0].envelope : fixture.snapshot);
  record[0][{ format: 1, codec: 8, recipient: 5 }[field]] = value;
  assert.throws(() => verify(record), { message: error });
}
const changed = structuredClone(fixture.snapshot);
changed[0][5] = "other-branch";
assert.throws(() => verify(changed), /invalid signature/);
