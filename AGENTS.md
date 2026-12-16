# Tool Service Deployment Repository Instructions

This repository owns the shared tool-service deployment CLI and its package-owned shell machinery. Keep service behavior and product authorization outside this package.

## Boundaries

1. Keep Production deployment outside the CLI. Production uses a clean service `main` and its configured hosting source.
2. Resolve `@helloerik-ai/tool-service-runtime` from the consuming service. Do not copy or reinterpret its manifest protocol here.
3. Accept build identity only from clean Git metadata. Environment variables and descriptor values are not provenance.
4. Descriptors contain public deployment identity and setting names only. Never read, print, package, or install secret values.
5. Preserve target identity, operation-unique lock ownership, artifact digest, immutable release, exact public evidence, atomic selection, and verified restoration guards together.
6. Do not add MCP libraries, transports, connector identities, connector paths, or connector lifecycle behavior.
7. Deploy and rollback only from the canonical tracked `environments/dev.json` on a clean, non-detached `task/*` branch. Bind its `serviceId` to the runtime-parsed manifest before network access.
8. Completed releases are root-owned and read-only. Verify retained archive and extracted-content integrity before reuse, switch, or restoration; never reinstall an existing valid release.
9. Live preflight may compare nonsecret environment identity and check whether the registration-secret variable is set. It must never expand, read, pass, or print the secret value.

## Package Changes

Node 24.15 or newer and pnpm 10.17.1 are required. TypeScript is strict NodeNext. Keep [`dist/`](dist/) committed and every runtime shell file in the [`package.json`](package.json) `files` list.

Before handover, run:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
n exec 24.15.0 npm pack --dry-run --json
```

Do not publish to npm. Consumers install a reviewed full Git commit.
