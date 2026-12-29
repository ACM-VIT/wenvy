# Environment codec v1

Source files use UTF-8, LF or CRLF, and one assignment per line. Ignore blank lines and whole-line comments beginning with # after optional whitespace. Keys match the ASCII pattern [A-Za-z_][A-Za-z0-9_]* and occur once. The first equals sign separates the key. Preserve all unquoted value whitespace, inline #, dollar signs and additional equals signs. No interpolation or shell evaluation occurs.

A leading single quote starts a literal enclosed in single quotes without embedded quotes. A leading double quote starts a JSON string. Use JSON escapes such as \n for multiline values. Physical line breaks inside a value are unsupported. Use the Wenvy parser to read exported files. Do not source them in a shell.

The snapshot header selects codec 1. Sort keys by byte order and use LF with exactly one final newline, including an empty map. Values starting with b64: or containing an equals sign, CR, LF, DEL or ASCII controls other than tab use b64: followed by standard padded base64 of UTF-8 bytes. Other values remain literal. Decode only canonical wire text with the wire decoder. Re-encoding must yield identical bytes.

Existing ordinary snapshots retain their hashes. Older output stripped trailing whitespace, retained quote marks and could confuse literal b64: values with escapes. Rebuild affected snapshots from reviewed source files, quoting literal quote characters as needed. Lost whitespace cannot be recovered from a digest. Never guess the encoding of unversioned data.

## Offline test workflow

Build the workspace first. Run these commands with synthetic data only in a new private directory outside the checkout, with the built CLI available as wenvy.

~~~bash
printf 'A=one\nB=two\n' > input.env
wenvy snapshot:keygen --org demo --repo example --branch main --output-file test-key.json
wenvy snapshot:encrypt input.env --key-file test-key.json --output-file snapshot.enc
wenvy snapshot:decrypt snapshot.enc --key-file test-key.json --output-file restored.env
cmp input.env restored.env
~~~

This implements the snapshot record from the [v1 proposal](https://github.com/AdityaVKochar/wenvy/pull/2). Each signed header binds the scope, key epoch, commit, parent, codec, nonce and signer. Use --commit-id and --parent-commit-id to supply local metadata. The standalone reader verifies the bundle and record, not remote ancestry or authorization. Encryption does not invoke push. Export restores values, without comments or formatting, and refuses existing destinations. A nonzero exit means the operation failed.

The disposable file contains both the repository key and a signing seed in plaintext. Keep it private, never add it to a snapshot or Git, and discard it and test exports after the exercise. This is an offline test provider only. Device storage, enrollment, roster checks and integration with push/pull remain separate work.
