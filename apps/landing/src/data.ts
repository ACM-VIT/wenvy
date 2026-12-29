export const problems = [
  {
    n: 'i.',
    title: 'Plaintext sprawl',
    body: 'Keys get pasted into chat, committed by accident, and copied between laptops. Once a secret is in a Slack thread, it is everywhere and nowhere.',
    tag: 'leak surface',
  },
  {
    n: 'ii.',
    title: 'Environment drift',
    body: 'Dev isn’t staging, staging isn’t production. Without a single source of truth, “works on my machine” becomes a deploy-time mystery.',
    tag: 'dev ≠ staging ≠ prod',
  },
  {
    n: 'iii.',
    title: 'No history, no blame',
    body: 'Who rotated DATABASE_URL last Tuesday, and to what? Flat files have no commits, no signatures, no audit.',
    tag: 'zero provenance',
    code: 'DATABASE_URL',
  },
  {
    n: 'iv.',
    title: 'Sharing without revoking',
    body: 'Hand someone a secret and you can never take it back. No rotation, no key hierarchy, no way to cut access when a laptop walks out the door.',
    tag: 'irreversible',
  },
] as const

export const verbs = [
  ['wenvy init', 'save repo, branch and API defaults'],
  ['wenvy doctor', 'check config, token presence and API health'],
  ['wenvy snapshot', 'print canonical values and hash'],
  ['wenvy push', 'upload a prepared file'],
  ['wenvy pull', 'download the latest file'],
] as const

export const features = [
  { n: '01', title: 'Local preview', body: 'Inspect sorted sample values and their SHA-256 digest before making a network request.', tag: 'local' },
  { n: '02', title: 'Branch updates', body: 'Supply the last commit with --expected-head so a concurrent change stops your push.', tag: 'HTTPS' },
  { n: '03', title: 'Verified download', body: 'Pull checks the downloaded bytes against the digest in the snapshot metadata before writing the file.', tag: 'SHA-256' },
] as const

export const stages = [
  { name: 'dev', cls: 'development', body: 'Editors and above push freely. Move fast, break nothing downstream.', prod: false },
  { name: 'staging', cls: 'preproduction', body: 'Editors propose; admins approve and merge. Optional required-approval counts.', prod: false },
  { name: 'production', cls: 'protected', body: 'No direct editor writes. Admin/owner only, behind freeze windows and approvals.', prod: true },
] as const
