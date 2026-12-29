export const demoSetup = "Use a fresh directory and an empty main branch. Export WENVY_REPO and inject WENVY_TOKEN from a secret manager for an existing service account with push and pull access. Keep shell tracing off. Snapshot prints values. Push and pull transfer prepared bytes without encryption or decryption. Use dummy data only. Set WENVY_API to https://api.wenvy.dev or your trusted Worker URL.";

export const demoCommands = [
  "npm install -g wenvy@0.1.3",
  "wenvy --help",
  "wenvy init --repo \"$WENVY_REPO\" --branch main --remote-url \"$WENVY_API\"",
  "wenvy doctor",
  "printf 'B=two\\nA=one\\n' > demo.env",
  "wenvy snapshot demo.env",
  "first=\"commit_$(node -p 'crypto.randomUUID()')\"",
  "printf 'demo-one' > snapshot.enc",
  "wenvy push snapshot.enc --commit-id \"$first\"",
  "printf 'demo-two' > snapshot.enc",
  "wenvy push snapshot.enc --expected-head \"$first\"",
  "wenvy pull --output-file pulled.enc",
  "cmp snapshot.enc pulled.enc"
] as const;
