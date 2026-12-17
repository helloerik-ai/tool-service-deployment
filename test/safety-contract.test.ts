import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('deployment and rollback retain every critical guard in operation order', async () => {
    const deploy = await readFile('shell/deploy.sh', 'utf8');
    const rollback = await readFile('shell/rollback.sh', 'utf8');
    const acquisition = await readFile('shell/acquire-lock.sh', 'utf8');
    const lockRelease = await readFile('shell/release-lock.sh', 'utf8');
    const verification = await readFile('shell/public-verification.sh', 'utf8');
    const postDeploy = await readFile('shell/post-deploy.sh', 'utf8');
    const restoration = await readFile('shell/restore-release.sh', 'utf8');
    const contracts = [
        { name: 'descriptor before deploy network', text: deploy, before: 'validate-environment "$descriptor" --deployed', after: 'ssh "$host"' },
        { name: 'descriptor before rollback network', text: rollback, before: 'validate-environment "$descriptor" --deployed', after: 'ssh "$host"' },
        { name: 'manifest identity before deploy network', text: deploy, before: 'manifest-service-id', after: 'ssh "$host"' },
        { name: 'canonical descriptor', text: deploy, required: '[ "$descriptor" = environments/dev.json ]' },
        { name: 'canonical rollback descriptor', text: rollback, required: '[ "$descriptor" = environments/dev.json ]' },
        { name: 'regular descriptor', text: deploy, required: '[ ! -L "$descriptor" ]' },
        { name: 'non-detached task branch', text: deploy, required: 'git symbolic-ref --quiet --short HEAD' },
        { name: 'non-detached rollback branch', text: rollback, required: 'git symbolic-ref --quiet --short HEAD' },
        { name: 'target marker', text: deploy, required: '[ "$(cat "$marker")" = "$target" ]' },
        { name: 'operation lock owner', text: deploy, required: '[ "$(cat "$lock/owner")" = "$owner" ]' },
        { name: 'path validation before lock mutation', text: acquisition, before: '[ ! -L "$root" ]', after: 'mkdir "$claim"' },
        { name: 'all lock paths validated before first mutation', text: acquisition, before: '[ ! -L "$claim" ]', after: 'mkdir "$root/releases"' },
        { name: 'path validation before lock cleanup', text: lockRelease, before: '[ ! -L "$claim" ]', after: 'rm -f "$lock"' },
        { name: 'path validation before release staging', text: deploy, before: 'Commit release path must not be a symlink', after: 'staging=$(mktemp' },
        { name: 'path validation before restoration mutation', text: restoration, before: 'Failed release path must not be a symlink', after: 'rm -f "$root/current"' },
        { name: 'artifact digest', text: deploy, required: 'incoming_digest=$(sha256sum "$artifact"' },
        { name: 'extracted content integrity', text: deploy, required: 'sha256sum -c release-content.sha256' },
        { name: 'immutable commit release', text: deploy, required: 'Existing immutable commit release has a different artifact digest' },
        { name: 'never reinstall existing release', text: deploy, required: 'if [ "$created" -eq 1 ]; then' },
        { name: 'root installation while selected', text: deploy, required: 'podman exec --user 0 "$pod" sh /app/current/tool-service-deployment/post-deploy.sh' },
        { name: 'root-owned release including symlinks', text: deploy, required: 'chown -hR root:root "$release"' },
        { name: 'read-only release files preserving executability', text: deploy, required: 'find "$release" -type f -exec chmod a-w' },
        { name: 'private runtime file', text: deploy, required: 'node --env-file=/run/tool-service/runtime.env' },
        { name: 'protected inherited settings removed', text: deploy, required: 'env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST' },
        { name: 'exact environment identity', text: deploy, required: 'process.env.ERIK_ENVIRONMENT !== "dev"' },
        { name: 'exact API identity', text: deploy, required: 'process.env.ERIK_API_URL !== api' },
        { name: 'exact public URL identity', text: deploy, required: 'process.env.PUBLIC_URL !== origin' },
        { name: 'exact host binding', text: deploy, required: 'process.env.HOST !== "0.0.0.0"' },
        { name: 'secret presence without value expansion', text: deploy, required: 'Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")' },
        { name: 'nonroot service user', text: deploy, required: 'process.getuid?.() !== 1000' },
        { name: 'atomic selection', text: deploy, required: 'mv -Tf "$root/current.next" "$root/current"' },
        { name: 'restoration', text: deploy, required: 'restore_previous_release deployment 1 "$commit"' },
        { name: 'restoration content integrity', text: restoration, required: 'sha256sum -c release-content.sha256' },
        { name: 'restoration read-only check', text: restoration, required: 'find "$root/$previous" ! -type l -perm /222' },
        { name: 'rollback preflight read-only check', text: rollback, required: 'find "$release" ! -type l -perm /222' },
        { name: 'rollback target recording', text: rollback, required: 'rollback-target.next' },
        { name: 'exact health commit', text: verification, required: 'health.buildCommit !== commit' },
        { name: 'exact accepted manifest revision', text: verification, required: 'health.manifestRevision !== Number(process.argv[3])' },
        { name: 'accepted manifest digest', text: verification, required: 'health.manifestDigest !== digest' },
        { name: 'byte-equal manifest', text: verification, required: '= "$expected_manifest"' },
        { name: 'bounded public verification connection', text: verification, required: '--connect-timeout 5' },
        { name: 'bounded public verification request', text: verification, required: '--max-time 10' },
        { name: 'frozen production install', text: postDeploy, required: 'pnpm install --frozen-lockfile --prod --ignore-scripts' },
    ];
    const assertContracts = (values: typeof contracts): void => {
        for (const contract of values) {
            if (contract.required) assert.ok(contract.text.includes(contract.required), contract.name);
            if (contract.before && contract.after) {
                assert.ok(contract.text.indexOf(contract.before) >= 0 && contract.text.indexOf(contract.before) < contract.text.indexOf(contract.after), contract.name);
            }
        }
    };
    assertContracts(contracts);
    const symlinkConfinement = 'target=$(readlink -f "$link")';
    const confinementCheck = 'case "$target" in "$root"|"$root"/*)';
    const symlinkExistence = '[ -e "$target" ] || exit 1';
    const ownershipCheck = '! -user root -print -quit';
    const permissionCheck = '! -type l -perm /222 -print -quit';
    const rootSymlinkCheck = '[ ! -L "$root" ]';
    const releasesSymlinkCheck = '[ ! -L "$root/releases" ]';
    const releaseSymlinkCheck = '[ ! -L "$checked_release" ]';
    const rollbackReleaseSymlinkCheck = '[ ! -L "$release" ]';
    const restorationReleaseSymlinkCheck = '[ ! -L "$root/$previous" ]';
    assert.equal(deploy.split(symlinkConfinement).length - 1, 1, 'deployment symlink confinement copy');
    assert.equal(restoration.split(symlinkConfinement).length - 1, 1, 'restoration symlink confinement copy');
    assert.equal(rollback.split(symlinkConfinement).length - 1, 2, 'rollback symlink confinement copies');
    for (const [name, value] of [
        ['private runtime file', 'node --env-file=/run/tool-service/runtime.env'],
        ['protected inherited settings', 'env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST'],
        ['inherited registration secret', '-u ERIK_TOOL_SERVICE_REGISTRATION_SECRET node'],
        ['environment identity', 'process.env.ERIK_ENVIRONMENT !== "dev"'],
        ['API identity', 'process.env.ERIK_API_URL !== api'],
        ['public URL identity', 'process.env.PUBLIC_URL !== origin'],
        ['host binding', 'process.env.HOST !== "0.0.0.0"'],
        ['secret presence', 'Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")'],
        ['service UID', 'process.getuid?.() !== 1000'],
    ] as const) {
        const operations = `${deploy}\n${rollback}`;
        assert.equal(operations.split(value).length - 1, 4, `${name} checks`);
        assert.notEqual(operations.replace(value, '').split(value).length - 1, 4, `${name} weakening`);
    }
    for (const [name, value, count] of [
        ['symlink existence', symlinkExistence, 4],
        ['release-root confinement', confinementCheck, 4],
        ['root ownership', ownershipCheck, 4],
        ['non-symlink permissions', permissionCheck, 4],
        ['non-symlink remote root', rootSymlinkCheck, 9],
        ['non-symlink releases container', releasesSymlinkCheck, 9],
        ['non-symlink release root', releaseSymlinkCheck, 2],
        ['non-symlink rollback and deploy release', rollbackReleaseSymlinkCheck, 2],
        ['non-symlink restoration release', restorationReleaseSymlinkCheck, 1],
    ] as const) {
        const allOperations = `${acquisition}\n${deploy}\n${restoration}\n${rollback}`;
        assert.equal(allOperations.split(value).length - 1, count, `${name} copies`);
        assert.notEqual(allOperations.replace(value, '').split(value).length - 1, count, `${name} weakening`);
    }
    for (const weakened of contracts.filter(contract => contract.required)) {
        const mutation = contracts.map(contract => contract === weakened
            ? { ...contract, text: contract.text.split(contract.required!).join('') }
            : contract);
        assert.throws(() => assertContracts(mutation), new RegExp(weakened.name));
    }
    assert.notEqual(deploy.replace(symlinkConfinement, '').split(symlinkConfinement).length - 1, 1);
    assert.notEqual(restoration.replace(symlinkConfinement, '').split(symlinkConfinement).length - 1, 1);
    assert.notEqual(rollback.replace(symlinkConfinement, '').split(symlinkConfinement).length - 1, 2);
});

test('package remains service-specific and contains no connector or MCP behavior', async () => {
    for (const path of ['src/cli.ts', 'src/environment.ts', 'shell/deploy.sh', 'shell/rollback.sh']) {
        const source = await readFile(path, 'utf8');
        assert.doesNotMatch(source, /connector|mcp/i, path);
    }
    const readme = await readFile('README.md', 'utf8');
    assert.doesNotMatch(readme, /@helloerik-ai\/connector-|erik-connector\.json|connectorOrigin|mcp[-_/]/i);
});

test('deployment shell checks only registration-secret presence and never expands its value', async () => {
    for (const path of ['shell/deploy.sh', 'shell/rollback.sh']) {
        const source = await readFile(path, 'utf8');
        const presenceChecks = source.match(/Object\.hasOwn\(process\.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET"\)/g) ?? [];
        assert.ok(presenceChecks.length >= 2, path);
        assert.doesNotMatch(source, /process\.env\.ERIK_TOOL_SERVICE_REGISTRATION_SECRET/);
        assert.doesNotMatch(source, /\$\{ERIK_TOOL_SERVICE_REGISTRATION_SECRET[^}]*\}/);
        assert.doesNotMatch(source, /printenv|env\s*\|/);
    }
});
