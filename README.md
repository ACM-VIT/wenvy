# wenvy

Wenvy is a TypeScript-first, Cloudflare-native encrypted environment state platform.

## Layout

- `apps/web-worker`: Cloudflare Worker, Hono routes, Durable Objects, Queues, Workflows.
- `apps/landing`: React/Vite landing page.
- `packages/domain`: shared type-safe domain logic and regression-tested security rules.
- `packages/terminal-client`: TypeScript `wenvy` terminal client.
- `docs`: architecture and delivery planning.

## Commands

```bash
pnpm install
pnpm check
pnpm test
pnpm build
pnpm landing:dev
pnpm cloudflare:plan
```

## Demo Quickstart

Use a fresh directory and an empty main branch. Export WENVY_REPO and inject WENVY_TOKEN from a secret manager for an existing service account with push and pull access. Keep shell tracing off. Snapshot prints values. Push and pull transfer prepared bytes without encryption or decryption. Use dummy data only. Set WENVY_API to https://api.wenvy.dev or your trusted Worker URL.

Installing and inspecting the CLI, initializing local config and printing the dummy snapshot work offline after installation. Doctor checks token presence and API health. Only the two pushes and pull require authorized access. Run in Bash with Node 22+ and stop on any error.

```bash
npm install -g wenvy@0.1.3
wenvy --help
wenvy init --repo "$WENVY_REPO" --branch main --remote-url "$WENVY_API"
wenvy doctor
printf 'B=two\nA=one\n' > demo.env
wenvy snapshot demo.env
first="commit_$(node -p 'crypto.randomUUID()')"
printf 'demo-one' > snapshot.enc
wenvy push snapshot.enc --commit-id "$first"
printf 'demo-two' > snapshot.enc
wenvy push snapshot.enc --expected-head "$first"
wenvy pull --output-file pulled.enc
cmp snapshot.enc pulled.enc
```

The first push expects an empty branch. The second names the first commit as its expected head and parent. A silent `cmp` confirms the second payload arrived unchanged. The `.enc` extension here is illustrative. Never upload a real env file or run `snapshot` on credentials in a shared terminal or CI log.

See the [roadmap](docs/roadmap-and-milestones.md) for planned encryption, signing and team workflows.

`pnpm cloudflare:plan` reads the active Cloudflare account/zone from the `cf` CLI and prints the Wrangler initialization commands. To apply them, authenticate Wrangler or provide `CLOUDFLARE_API_TOKEN`, then run:

```bash
pnpm cloudflare:init
```

## Current Runtime Direction

The MVP uses Worker HTTPS routes for terminal push/pull instead of raw SSH so the implementation stays TypeScript-only. Optional SSH compatibility can be added later as a TypeScript Node service behind Cloudflare Tunnel or Spectrum.
