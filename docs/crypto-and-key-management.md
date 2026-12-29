# Key management and snapshot format v1

**Proposed decision for maintainer review.** The published CLI transfers prepared bytes. It does not implement this protocol. This decision supersedes earlier planning assumptions about SSH recipients, unattended rotation and trust in server timestamps. No production approval or independent audit is implied.

## Trust and key ownership

The installed CLI and the user's operating system are trusted with plaintext. Treat the network, Worker, dashboard, queues, database and object store as untrusted for confidentiality and authorship. They handle authorization, public keys, ciphertext, signed metadata and rotation progress. An account, session or bearer token alone never unlocks a key.

| Material | Who can read it | Purpose |
|---|---|---|
| Device X25519 secret | One device, in its OS credential store | Open that device's team envelopes |
| Device Ed25519 signing secret | The signing device only, independent of X25519 | Authorize records under the device's current role |
| Optional recovery X25519 secret | User with the offline recovery backup | Open the same team keys as the enrolled user |
| Team key | Holders of a matching device or recovery envelope | Open repository keys for that team |
| Repository key | Holders of a matching team key and repository envelope | Open every snapshot for that repository key epoch across branches |

Generate independent 32-byte symmetric keys with the library CSPRNG. Use native library key generators for key pairs. Back up the recovery secret offline with its public fingerprint. Never send private material to the dashboard or logs. A lost device with no recovery or remaining device requires another authorized administrator to issue new envelopes. If no key holder remains, ciphertext is unrecoverable.

Branch policy and team roles control online operations. A holder of the team key can open any obtainable repository envelope for that key, even with a viewer role. Use separate cryptographic groups for distinct readership. Use separate repositories for branches with different confidentiality requirements.

### Enrollment and recipient verification

1. Bootstrap the organization's owner signing fingerprint through an independent trusted channel. Pin it locally. A fresh client must obtain a trusted roster checkpoint from an existing device or independently verified owner.
2. Pair a device by comparing its account, organization, encryption and signing fingerprints in person or over an authenticated independent channel. Require proof of possession of both keys through a fresh signed challenge and a sealed random challenge. Verify the offline recovery key by a local round trip before enrollment.
3. Require an authorized administrator's signed roster binding identities, key IDs, roles, status and monotonically increasing revision. Validate against the pinned owner or delegated signing chain. Reject rollback, unapproved changes and revoked keys. Email or a directory entry alone cannot approve replacement keys.
4. An administrator with the team key checks the roster again before sealing each envelope. Recipients verify the issuer, scope, epoch and their own fingerprint before opening it. Recovery permits local unwrap only. Enrolling a replacement device still needs approval.

The roster protocol and its independent review are beta gates. Until those gates close, use only local fixtures and disposable keys.

## Library and compatibility

Use [libsodium-wrappers](https://github.com/jedisct1/libsodium.js) in the Node CLI. Await initialization. The vectors use 0.9.0. Pin and review the release and transitive dependencies before shipping. Use Node SHA-256 for identifiers and digests.

- Use [sealed boxes](https://doc.libsodium.org/public-key_cryptography/sealed_boxes) for individual team envelopes. The detached signature authenticates the issuer because sealed boxes alone are anonymous.
- Use [XChaCha20-Poly1305-IETF](https://doc.libsodium.org/secret-key_cryptography/aead/chacha20-poly1305/xchacha20-poly1305_construction) in combined mode for repository envelopes and snapshots. Generate a fresh random 24-byte nonce for every encryption, including repeated plaintext. Store the 16-byte tag with the ciphertext.
- Use [Ed25519 detached signatures](https://doc.libsodium.org/public-key_cryptography/public-key_signatures) for all three record types.
- Accept only native device and recovery X25519 recipients. Reject SSH Ed25519, RSA, ECDSA, agent handles and age strings as encryption recipients. No implicit conversion, key reuse or fallback. SSH transport or account authentication can evolve independently.

## Wire format

Each file or envelope is a single UTF-8 JSON array `[header, ciphertextHex, signatureHex]`. Encode arrays with ECMAScript `JSON.stringify` without whitespace, BOM or final newline. Reject invalid UTF-8, unpaired surrogates, noncanonical re-encodings, extra fields and unknown types. Binary fields use lowercase hex. Key fingerprints are SHA-256 of the raw 32-byte public key. Symmetric key identifiers are the organization, object type, immutable object ID and positive key epoch.

The following ordered arrays define the complete allowed header metadata. Quoted strings and numbers are literals. IDs and branch are nonempty strings matching the authorized request exactly, without normalization. Epochs are positive safe integers. The parent is the prior commit ID or JSON null for the first write. Recipient type is `device` or `recovery`. Signer and recipient are public key fingerprints.

```text
["team",1,org,team,teamEpoch,recipientType,recipient,signer]
["repo",1,org,team,teamEpoch,repo,repoEpoch,nonce,signer]
["snapshot",1,org,repo,repoEpoch,branch,commit,parent,1,nonce,signer]
```

1. Seal the raw team key to one recipient per team record. Encrypt the raw repository key with the team key for each authorized team. Encrypt canonical environment bytes with the repository key. The second literal 1 in the snapshot header selects the environment codec. Only the simple fixture subset is defined here. Full reversible grammar is a separate prerequisite.
2. For both symmetric records use the exact encoded header as associated data. For every record sign the UTF-8 encoding of `["wenvy-sign",1,header,sha256Hex(ciphertextBytes)]`, including the complete sealed box or combined ciphertext in the digest. Store the detached 64-byte signature. The outer upload digest covers the entire serialized file, independently of the signed inner digest.
3. Validate shape, supported versions, expected scope, parent, active epoch and signer authorization before accepting a write. Verify signatures before unwrap or decryption. Match each link's key ID against the next record and trusted roster. Authenticate the entire payload and validate the codec before releasing any plaintext. On failure, leave outputs unchanged and emit a value-free diagnostic.
4. Keep names of environment variables, values, comments, plaintext hashes and local paths inside the client. Storage sees the headers, lengths, ciphertext digests, timing and access patterns. Transport object keys, timestamps and audit IDs are outside the signed file and cannot establish authorship.

### Version transitions

Reject unknown format and codec versions with `unsupported-version`, and unsupported recipients with `unsupported-recipient`. Never retry with an older parser or treat a legacy opaque upload as plaintext. Key rotation advances epochs without changing format. For a new format, publish vectors and compatible readers first, then raise the minimum writer version through a trusted policy checkpoint. Retain explicitly supported historical readers. Migrate with a new signed commit on an authorized device. Preserve history and refuse silent downgrade.

## Revocation and rotation

Immediately revoke online permissions, sessions and affected tokens. Invalidate pending writes and freeze affected branches until rotation completes. An authorized remaining administrator's device verifies the latest roster, creates fresh affected team **and repository** keys and issues new envelopes only to verified remaining recipients. Replace compromised recovery keys too. A removed secondary team requires a fresh repository key distributed to every remaining team. Merely wrapping the old key again leaves it usable by former readers.

The Worker may queue jobs and stage signed records. Compare the roster revision and previous epochs at atomic activation. On mismatch discard the staged generation and restart with fresh keys. Resume identical staged uploads by job ID. Never reactivate a compromised epoch after a failure. If no trusted device is available the job stays pending and writes stay frozen.

| Rotation option | Consequence | Decision |
|---|---|---|
| Administrator device | Requires an online key holder. Server handles only signed ciphertext. | v1 |
| Worker with escrowed keys | Service compromise exposes decryption authority. | Excluded |
| Customer-operated unattended agent | Adds a long-lived privileged endpoint, enrollment and revocation obligations. | Separate review before adoption |

Old envelopes, cached plaintext and downloaded history cannot be recalled. Rotate the actual downstream credentials and publish replacement values after exposure. Re-encrypting history cannot erase copies. A signature alone cannot date an old commit. Accept historical attribution only with trusted evidence of authorization at that checkpoint. Otherwise mark it unverified and block automatic restore.

## Threat review and release gates

A stolen database or session exposes metadata and can enable disruption. Signed records and pinned rosters address substitution. A malicious server can withhold records or replay a valid older chain. Pin accepted heads and roster revisions locally and reject unexpected ancestry. Fresh devices need an independent checkpoint. Global fork detection remains open. Compromised clients, malicious updates and authorized readers can disclose plaintext. Limit endpoint access and review releases.

These are proposed responsibilities by role. Maintainers must assign reviewers and record approval before enabling each capability.

| Gate | Accountable reviewer | Outstanding decision or evidence |
|---|---|---|
| Beta | CLI and security maintainers | Review dependencies, roster encoding, key storage, recovery ceremony, reversible codec and rollback tests |
| Team sharing | Access-control and security maintainers | Validate membership boundaries, cross-team approval, historical access and interrupted rotation |
| Service accounts | CI and security maintainers | Decide isolated job recipients, scope, lifetime and revocation. Tokens alone transport opaque files only. |
| Future formats | Protocol maintainers | Document migration, downgrade floor, reader retirement and cross-version vectors in a new decision |

## Interoperability fixtures

[Dummy vectors](fixtures/v1/dummy.json) contain public test secrets. Never deploy them. The outer object is a test harness. Serialize each embedded record independently. The [verifier](fixtures/v1/verify.mjs) checks both recipient paths, signature binding, restored bytes and rejection cases. It is not a production parser. Run from the repository root in Bash with Node 22+.

```bash
(
  set -e
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  cp docs/fixtures/v1/{verify.mjs,dummy.json} "$work/"
  npm install --prefix "$work" --ignore-scripts libsodium-wrappers@0.9.0
  node "$work/verify.mjs"
)
```
