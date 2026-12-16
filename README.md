# Erik Tool Service Deployment

`@helloerik-ai/tool-service-deployment` is the versioned CLI for validating, building, packaging, deploying, and rolling back independently deployed Erik tool services. It is a public Git-installed package marked private to prevent npm publication. Node 24.15 or newer and pnpm 10.17.1 are required.

A tool service is not a connector. This package has no connector identities, connection lifecycle, provider behavior, browser setup, credential catalogue, or MCP transport.

## Installation

Pin a reviewed full commit. Never install a branch, tag, or floating range:

```json
{
  "devDependencies": {
    "@helloerik-ai/tool-service-deployment": "git+https://github.com/helloerik-ai/tool-service-deployment.git#<full-commit-sha>"
  }
}
```

The service installs its own Git-pinned `@helloerik-ai/tool-service-runtime`. Manifest validation and digest calculation resolve only that consumer-installed runtime.

```json
{
  "scripts": {
    "clean": "tool-service-deployment clean",
    "validate:manifest": "tool-service-deployment validate-manifest",
    "validate:environment": "tool-service-deployment validate-environment",
    "validate:environments": "tool-service-deployment validate-environments",
    "build": "pnpm clean && tsc && tool-service-deployment write-build-provenance && tool-service-deployment write-build-manifest",
    "artifact": "tool-service-deployment artifact",
    "secret-scan": "tool-service-deployment secret-scan",
    "deploy:dev": "tool-service-deployment deploy environments/dev.json",
    "rollback:dev": "tool-service-deployment rollback environments/dev.json"
  }
}
```

## Commands

| Command | Contract |
|---|---|
| `clean` | Removes consumer `dist` and `artifacts`. |
| `validate-manifest` | Parses consumer output `dist/tool-service-manifest.json` with the consumer-installed runtime. |
| `manifest-digest [manifest]` | Prints the consumer runtime's canonical digest for public-evidence verification. |
| `manifest-service-id [manifest]` | Prints the consumer runtime's parsed service identity for descriptor binding. |
| `validate-environment <descriptor> [--deployed]` | Validates one public descriptor and optionally applies deployment refusals. |
| `validate-environments` | Validates local, Dev, and Production descriptor identity and naming. |
| `write-build-provenance` | Writes clean Git identity to `dist/build-commit`; only local builds may use `development`. |
| `write-build-manifest` | Imports `dist/src/manifest.js` and retains its exported manifest. |
| `artifact` | Creates deterministic `artifacts/tool-service-<commit>.tgz` and its SHA-256 file from a clean worktree. |
| `deploy <dev-descriptor>` | Verifies, packages, and deploys a task commit to isolated Dev with guarded restoration. |
| `rollback <dev-descriptor> <commit>` | Selects a complete immutable Dev release and restores the preceding release if verification fails. |
| `secret-scan` | Refuses common committed secret forms and non-example environment files while reporting filenames only. |

## Environment Descriptors

Descriptors contain public metadata and setting names, never setting values. They use `serviceId`, `erikApiUrl`, `serviceOrigin`, `targetIdentifier`, `podName`, `deployHost`, `remoteRoot`, `requiredSettings`, and, outside local development, `expectedManifestRevision`. Every environment names `ERIK_ENVIRONMENT`, `PUBLIC_URL`, `ERIK_API_URL`, and `ERIK_TOOL_SERVICE_REGISTRATION_SECRET`; nonlocal environments also name `HOST`. Dev requires the exact `api-dev.helloerik.ai`, `<serviceId>-dev.helloerik.ai`, `<serviceId>-dev`, `pod-<serviceId>-dev-node`, and `/var/lib/pods/<serviceId>-dev/src` pairing. Production uses canonical `api.helloerik.ai` and unqualified service and target names.

`expectedManifestRevision` is explicit operator-reviewed deployment evidence, not an automatically incremented guess. The deployment CLI does not derive one from the prior revision or candidate digest. Record only a revision allocated or otherwise confirmed by the host owner for this manifest in the tracked descriptor. If the host cannot provide authoritative predeployment evidence, retain `deploymentBlockedReason`; a blocked nonlocal descriptor may omit the revision rather than inventing one. Deployment requires an unblocked descriptor and `/health` must report the exact recorded revision and runtime-calculated digest; an incorrect expectation fails verification and restores the preceding release. Each artifact retains the descriptor evidence used for that release, and manual rollback requires the canonical descriptor to match the retained target revision before switching. Automatic failure restoration uses the preceding release's retained revision evidence.

An optional non-empty `deploymentBlockedReason` is structurally valid but makes deploy and rollback refuse locally, before SSH, SCP, curl, or any other network command. Remove it only after the named provisioning or compatibility block is resolved.

Production remains outside this CLI. Deploy a clean service `main` through its configured hosting source and independently verify it. This package never provisions targets, changes DNS, installs settings, reads secrets, or deploys Production.

## Deployment Guarantees

Dev deployment accepts only a clean, non-detached `task/*` branch and the tracked, unmodified `environments/dev.json`. Before any network call it validates the descriptor, builds the retained manifest, and requires the descriptor `serviceId` to equal the runtime-parsed manifest identity. It then refuses mismatched target identity, live environment identity, API URL, public URL, `HOST`, absent registration-secret setting, occupied or lost locks, changed artifact content for an existing commit, incomplete releases, and public identity mismatch. The secret value is never read, passed, or printed; preflight checks only whether its variable is set.

Each operation has a cryptographically random lock owner. Preflight requires the service container to run as UID 1000. The artifact contains checksums for every extracted release file, and the archive digest and extracted checksums are verified before installation. Production dependencies install frozen without scripts only for a newly created release, using a bounded root exec while the extracted files remain root-owned. A completed release remains root-owned with read-only files and traversable read-only directories, preserving executable bits so the service user can run it but cannot mutate it. Reuse and restoration repeat archive, extracted-content, ownership, and permission checks; an invalid selected release is refused, while an invalid nonselected same-commit directory is quarantined and recreated from the verified artifact. Existing valid releases are never reinstalled or modified. `current` changes atomically before restart.

Public verification requires `/health` to report `status: "ready"`, the exact `buildCommit`, the descriptor's exact `expectedManifestRevision`, and the exact canonical `manifestDigest` calculated by the consumer runtime. It also requires `/.well-known/erik-tool-service.json` to be byte-equal to the retained artifact manifest. Deployment and rollback keep the lock through these checks and record the release that can be selected by the next rollback.

Preparation, restart, or public verification failure enters one restoration path. It atomically reselects the exact prior release, restarts it, and repeats exact commit, accepted manifest evidence, and byte-equal public manifest verification before reporting restoration. A newly created failed release is removed only after it is no longer selected.

## Verification

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
n exec 24.15.0 npm pack --dry-run --json
```

The compiled [`dist/`](dist/) directory is committed so a Git installation has an immediately runnable binary. Package contents are restricted by [`package.json`](package.json) to compiled code, package-owned shell machinery, the README, and the license.
