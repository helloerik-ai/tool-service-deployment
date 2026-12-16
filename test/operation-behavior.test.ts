import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('shell files have valid syntax', async () => {
    for (const name of ['acquire-lock.sh', 'create-artifact.sh', 'deploy.sh', 'operation.sh', 'post-deploy.sh', 'public-verification.sh', 'release-lock.sh', 'restore-release.sh', 'rollback.sh', 'secret-scan.sh']) {
        const result = spawnSync('sh', ['-n', resolve('shell', name)], { encoding: 'utf8' });
        assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    }
});

test('same-process operations generate distinct cryptographically random lock owners', () => {
    const command = `. "${resolve('shell/operation.sh')}"; new_lock_owner deploy-${'a'.repeat(40)}; new_lock_owner deploy-${'a'.repeat(40)}`;
    const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const owners = result.stdout.trim().split('\n');
    assert.equal(owners.length, 2);
    assert.notEqual(owners[0], owners[1]);
    for (const owner of owners) assert.match(owner!, new RegExp(`^deploy-${'a'.repeat(40)}-[0-9a-f]{32}$`));
});

test('lock acquisition verifies target identity and release removes only its owner', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'tool-service-lock-'));
    const root = join(targetRoot, 'src');
    const bin = join(targetRoot, 'bin');
    await mkdir(root);
    await mkdir(bin);
    await writeFile(join(targetRoot, 'target-id'), 'connections-dev\n');
    await writeFile(join(bin, 'ln'), '#!/bin/sh\n[ "$1" = -sT ] || exit 2\n[ ! -e "$3" ] && [ ! -L "$3" ] || exit 1\nexec /bin/ln -s "$2" "$3"\n', { mode: 0o755 });
    const acquire = resolve('shell/acquire-lock.sh');
    const release = resolve('shell/release-lock.sh');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    assert.notEqual(spawnSync('sh', [acquire, root, 'other-dev', 'owner-one'], { env }).status, 0);
    assert.equal(spawnSync('sh', [acquire, root, 'connections-dev', 'owner-one'], { env }).status, 0);
    assert.equal(await readlink(join(root, '.deploy-lock')), '.deploy-lock-claims/owner-one');
    assert.notEqual(spawnSync('sh', [acquire, root, 'connections-dev', 'owner-two'], { env }).status, 0);
    assert.equal(spawnSync('sh', [release, root, 'owner-two']).status, 0);
    assert.equal(await readlink(join(root, '.deploy-lock')), '.deploy-lock-claims/owner-one');
    assert.equal(spawnSync('sh', [release, root, 'owner-one']).status, 0);
    await assert.rejects(access(join(root, '.deploy-lock')));
});

test('lock acquisition refuses symlinked release and lock paths before writing through them', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'tool-service-lock-paths-'));
    const outside = await mkdtemp(join(tmpdir(), 'tool-service-lock-paths-outside-'));
    const acquire = resolve('shell/acquire-lock.sh');
    await writeFile(join(targetRoot, 'target-id'), 'connections-dev\n');
    await symlink(outside, join(targetRoot, 'src'));
    const linkedRoot = spawnSync('sh', [acquire, join(targetRoot, 'src'), 'connections-dev', 'owner-root'], { encoding: 'utf8' });
    assert.notEqual(linkedRoot.status, 0);
    assert.match(linkedRoot.stderr, /release root must be a real directory/);
    await assert.rejects(access(join(outside, '.deploy-lock-claims')));
    await unlink(join(targetRoot, 'src'));

    const root = join(targetRoot, 'src');
    await mkdir(root);
    await symlink(outside, join(root, 'releases'));
    const linkedReleases = spawnSync('sh', [acquire, root, 'connections-dev', 'owner-releases'], { encoding: 'utf8' });
    assert.notEqual(linkedReleases.status, 0);
    assert.match(linkedReleases.stderr, /releases container must be a real directory/);
    await assert.rejects(access(join(outside, 'owner-releases')));
    await unlink(join(root, 'releases'));

    await mkdir(join(root, 'releases'));
    await symlink(outside, join(root, '.deploy-lock-claims'));
    const linkedClaims = spawnSync('sh', [acquire, root, 'connections-dev', 'owner-claims'], { encoding: 'utf8' });
    assert.notEqual(linkedClaims.status, 0);
    assert.match(linkedClaims.stderr, /lock claims must use a real directory/);
    await assert.rejects(access(join(outside, 'owner-claims')));
    const release = spawnSync('sh', [resolve('shell/release-lock.sh'), root, 'owner-claims'], { encoding: 'utf8' });
    assert.notEqual(release.status, 0);
    assert.match(release.stderr, /lock claims must use a real directory/);
    await assert.rejects(access(join(outside, 'owner-claims')));
});

function remoteBlock(source: string, index: number): string {
    const blocks = [...source.matchAll(/<<'REMOTE'\n([\s\S]*?)\nREMOTE/g)];
    assert.ok(blocks[index]?.[1], `remote block ${index}`);
    return blocks[index]![1]!;
}

async function remotePathFixture(prefix: string, variant: 'root' | 'releases' | 'release') {
    const targetRoot = await mkdtemp(join(tmpdir(), prefix));
    const outside = await mkdtemp(join(tmpdir(), `${prefix}outside-`));
    const commit = 'c'.repeat(40);
    const root = join(targetRoot, 'src');
    const actualRoot = variant === 'root' ? outside : root;
    if (variant === 'root') await symlink(outside, root);
    else await mkdir(root);
    const releases = join(actualRoot, 'releases');
    if (variant === 'releases') await symlink(outside, releases);
    else await mkdir(releases);
    if (variant === 'release') {
        const dist = join(outside, 'dist');
        await mkdir(dist);
        const artifact = 'retained artifact';
        await writeFile(join(outside, '.artifact.tgz'), artifact);
        await writeFile(join(outside, '.artifact.sha256'), `${createHash('sha256').update(artifact).digest('hex')}\n`);
        await writeFile(join(outside, '.ready'), '');
        await writeFile(join(dist, 'build-commit'), `${commit}\n`);
        await writeFile(join(dist, 'tool-service-manifest.json'), '{}');
        await writeFile(join(dist, 'deployment-evidence.json'), '{}');
        const retained = ['dist/build-commit', 'dist/deployment-evidence.json', 'dist/tool-service-manifest.json'];
        await writeFile(join(outside, 'release-content.sha256'), `${retained.map(path => {
            const content = path === 'dist/build-commit' ? `${commit}\n` : '{}';
            return `${createHash('sha256').update(content).digest('hex')}  ${path}`;
        }).join('\n')}\n`);
        await symlink(outside, join(releases, commit));
    }
    await writeFile(join(targetRoot, 'target-id'), 'connections-dev\n');
    await mkdir(join(actualRoot, '.deploy-lock'));
    await writeFile(join(actualRoot, '.deploy-lock/owner'), 'owner\n');
    return { targetRoot, outside, commit, root, actualRoot, releases };
}

test('remote deployment refuses symlinked release paths before staging', async () => {
    const deploy = await readFile('shell/deploy.sh', 'utf8');
    const script = remoteBlock(deploy, 2);
    for (const variant of ['root', 'releases', 'release'] as const) {
        const fixture = await remotePathFixture(`tool-service-deploy-${variant}-`, variant);
        const bin = join(fixture.targetRoot, 'bin');
        await mkdir(bin);
        await writeFile(join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = podman ] && [ "$2" = exec ]\n', { mode: 0o755 });
        await writeFile(join(bin, 'find'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        await writeFile(join(bin, 'sha256sum'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const artifact = join(fixture.targetRoot, 'artifact.tgz');
        const checksum = `${artifact}.sha256`;
        await writeFile(artifact, 'artifact');
        await writeFile(checksum, `${createHash('sha256').update('artifact').digest('hex')}  ${artifact.split('/').pop()}\n`);
        const result = spawnSync('sh', ['-s', '--', fixture.root, 'pod', 'connections-dev', fixture.commit, 'owner', artifact, checksum,
            'https://api-dev.helloerik.ai', 'https://connections-dev.helloerik.ai'], {
            input: script, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        assert.notEqual(result.status, 0, variant);
        assert.match(result.stderr, /release paths must be real directories|release path must not be a symlink/, variant);
        assert.equal((await readdir(fixture.releases)).some(name => name.startsWith(`.${fixture.commit}.`)), false, variant);
    }
});

test('remote rollback refuses symlinked release paths before selection', async () => {
    const rollback = await readFile('shell/rollback.sh', 'utf8');
    const script = remoteBlock(rollback, 0);
    for (const variant of ['root', 'releases', 'release'] as const) {
        const fixture = await remotePathFixture(`tool-service-rollback-${variant}-`, variant);
        const bin = join(fixture.targetRoot, 'bin');
        await mkdir(bin);
        await writeFile(join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = podman ] && [ "$2" = exec ]\n', { mode: 0o755 });
        await writeFile(join(bin, 'find'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const result = spawnSync('sh', ['-s', '--', fixture.root, 'connections-dev', 'pod', fixture.commit,
            'https://api-dev.helloerik.ai', 'https://connections-dev.helloerik.ai'], {
            input: script, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        assert.notEqual(result.status, 0, variant);
        assert.match(result.stderr, /not a complete installed release/, variant);
        await assert.rejects(access(join(fixture.actualRoot, 'current')), variant);
    }
});

test('restoration verifies retained digest, atomically selects prior release, restarts, then removes failed release', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'tool-service-restore-'));
    const root = join(targetRoot, 'src');
    const prior = 'a'.repeat(40);
    const failed = 'b'.repeat(40);
    const priorRelease = join(root, 'releases', prior);
    const failedRelease = join(root, 'releases', failed);
    const bin = join(targetRoot, 'bin');
    await mkdir(join(root, '.deploy-lock'), { recursive: true });
    await mkdir(join(priorRelease, 'dist'), { recursive: true });
    await mkdir(failedRelease, { recursive: true });
    await mkdir(bin);
    await writeFile(join(targetRoot, 'target-id'), 'connections-dev\n');
    await writeFile(join(root, '.deploy-lock/owner'), 'owner\n');
    await writeFile(join(root, '.deploy-lock/created'), '1\n');
    await writeFile(join(root, '.deploy-lock/switch-intent'), '');
    await writeFile(join(root, '.deploy-lock/previous'), `releases/${prior}\n`);
    const artifact = 'retained artifact';
    await writeFile(join(priorRelease, '.artifact.tgz'), artifact);
    await writeFile(join(priorRelease, '.artifact.sha256'), `${createHash('sha256').update(artifact).digest('hex')}\n`);
    await writeFile(join(priorRelease, '.ready'), '');
    await writeFile(join(priorRelease, 'dist/build-commit'), `${prior}\n`);
    await writeFile(join(priorRelease, 'dist/tool-service-manifest.json'), '{}');
    await writeFile(join(priorRelease, 'dist/deployment-evidence.json'), '{"expectedManifestRevision":2}');
    const retainedFiles = ['dist/build-commit', 'dist/deployment-evidence.json', 'dist/tool-service-manifest.json'];
    await writeFile(join(priorRelease, 'release-content.sha256'), `${retainedFiles.map(path => {
        const content = path === 'dist/build-commit' ? `${prior}\n`
            : path === 'dist/deployment-evidence.json' ? '{"expectedManifestRevision":2}' : '{}';
        return `${createHash('sha256').update(content).digest('hex')}  ${path}`;
    }).join('\n')}\n`);
    execFileSync('ln', ['-s', `releases/${failed}`, join(root, 'current')]);
    await writeFile(join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = podman ] && [ "$2" = restart ]\n', { mode: 0o755 });
    await writeFile(join(bin, 'find'), '#!/bin/sh\n[ "${WRITABLE:-0}" -eq 0 ] || printf "%s\\n" "$1/tampered"\n', { mode: 0o755 });
    await writeFile(join(bin, 'mv'), '#!/bin/sh\nif [ "$1" = -Tf ]; then shift; source=$1; destination=$2; rm -f "$destination"; exec /bin/mv "$source" "$destination"; fi\nexec /bin/mv "$@"\n', { mode: 0o755 });
    const args = [resolve('shell/restore-release.sh'), root, 'pod', 'connections-dev', 'owner', failed, '1'];
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    await writeFile(join(priorRelease, 'dist/tool-service-manifest.json'), '{"tampered":true}');
    const tampered = spawnSync('sh', args, { encoding: 'utf8', env });
    assert.notEqual(tampered.status, 0);
    assert.match(tampered.stderr, /does not match its retained artifact/);
    assert.equal(await readlink(join(root, 'current')), `releases/${failed}`);
    await writeFile(join(priorRelease, 'dist/tool-service-manifest.json'), '{}');
    const writable = spawnSync('sh', args, { encoding: 'utf8', env: { ...env, WRITABLE: '1' } });
    assert.notEqual(writable.status, 0);
    assert.match(writable.stderr, /not root-owned|writable/);
    assert.equal(await readlink(join(root, 'current')), `releases/${failed}`);
    const realPriorRelease = `${priorRelease}-real`;
    await rename(priorRelease, realPriorRelease);
    await symlink(realPriorRelease, priorRelease);
    const symlinked = spawnSync('sh', args, { encoding: 'utf8', env });
    assert.notEqual(symlinked.status, 0);
    assert.match(symlinked.stderr, /incomplete during restoration/);
    assert.equal(await readlink(join(root, 'current')), `releases/${failed}`);
    await unlink(priorRelease);
    await rename(realPriorRelease, priorRelease);
    const result = spawnSync('sh', args, { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), prior);
    assert.equal(await readlink(join(root, 'current')), `releases/${prior}`);
    await assert.rejects(access(failedRelease));
});

test('restoration without a prior release refuses a symlinked failed release before mutation', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'tool-service-empty-restore-'));
    const outside = await mkdtemp(join(tmpdir(), 'tool-service-empty-restore-outside-'));
    const root = join(targetRoot, 'src');
    const failed = 'b'.repeat(40);
    await mkdir(join(root, '.deploy-lock'), { recursive: true });
    await mkdir(join(root, 'releases'));
    await writeFile(join(targetRoot, 'target-id'), 'connections-dev\n');
    await writeFile(join(root, '.deploy-lock/owner'), 'owner\n');
    await writeFile(join(root, '.deploy-lock/created'), '1\n');
    await writeFile(join(root, '.deploy-lock/switch-intent'), '');
    await writeFile(join(root, '.deploy-lock/previous'), '');
    await writeFile(join(outside, 'retained'), 'outside\n');
    await symlink(outside, join(root, 'releases', failed));
    await symlink(`releases/${failed}`, join(root, 'current'));
    const result = spawnSync('sh', [resolve('shell/restore-release.sh'), root, 'pod', 'connections-dev', 'owner', failed, '1'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Failed release path must not be a symlink/);
    assert.equal(await readlink(join(root, 'current')), `releases/${failed}`);
    assert.equal(await readFile(join(outside, 'retained'), 'utf8'), 'outside\n');
});

test('secret scan reports filenames without exposing matching content', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'tool-service-secret-scan-'));
    const secret = `AKIA${'A'.repeat(16)}`;
    await writeFile(join(consumer, 'credentials.txt'), `prefix ${secret} suffix\n`);
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    const result = spawnSync('sh', [resolve('shell/secret-scan.sh')], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /credentials\.txt/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(secret));
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /prefix|suffix/);
});

test('read-only file hardening preserves executable service files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tool-service-read-only-'));
    const executable = join(directory, 'service-entry');
    await writeFile(executable, '#!/bin/sh\nprintf running\n', { mode: 0o755 });
    assert.equal(spawnSync('chmod', ['a-w', executable]).status, 0);
    assert.equal(execFileSync(executable, { encoding: 'utf8' }), 'running');
});

test('read-only integrity permits pnpm symlinks but still finds writable release content', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tool-service-read-only-symlink-'));
    const target = join(directory, 'target');
    const link = join(directory, 'dependency');
    await writeFile(target, 'content\n', { mode: 0o444 });
    await symlink('target', link);
    const writableContent = async (paths: string[]) => (await Promise.all(paths.map(async path => {
        const stat = await lstat(path);
        return !stat.isSymbolicLink() && (stat.mode & 0o222) !== 0;
    }))).some(Boolean);
    assert.equal(await writableContent([target, link]), false);
    const writable = join(directory, 'writable');
    await writeFile(writable, 'content\n', { mode: 0o644 });
    assert.equal(await writableContent([target, link, writable]), true);
});

test('release symlinks must resolve inside the immutable release', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tool-service-confined-symlink-'));
    const outside = await mkdtemp(join(tmpdir(), 'tool-service-outside-symlink-'));
    await mkdir(join(directory, 'node_modules'));
    await writeFile(join(directory, 'target'), 'content\n');
    await writeFile(join(outside, 'target'), 'content\n');
    const internal = join(directory, 'node_modules/internal');
    const external = join(directory, 'node_modules/external');
    const dangling = join(directory, 'node_modules/dangling');
    await symlink('../target', internal);
    await symlink(join(outside, 'target'), external);
    await symlink('../missing', dangling);
    const deploy = await readFile('shell/deploy.sh', 'utf8');
    const block = deploy.match(/    canonical_release=\$\(cd "\$checked_release"[\s\S]*?    ' sh "\$canonical_release" \{\} \+ \|\| return 1/)?.[0];
    assert.ok(block);
    const check = join(directory, 'check-links.sh');
    await writeFile(check, `#!/bin/sh\ncheck_links() {\n    checked_release=$1\n${block}\n}\ncheck_links "$1"\n`, { mode: 0o755 });
    await unlink(external);
    await unlink(dangling);
    assert.equal(spawnSync('sh', [check, directory]).status, 0);
    await symlink(join(outside, 'target'), external);
    assert.notEqual(spawnSync('sh', [check, directory]).status, 0);
    await unlink(external);
    await symlink('../missing', dangling);
    assert.notEqual(spawnSync('sh', [check, directory]).status, 0);
});

test('deploymentBlockedReason stops the deployment shell before network access', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'tool-service-blocked-deploy-'));
    const bin = join(consumer, 'bin');
    const network = join(consumer, 'network-used');
    await mkdir(bin);
    await mkdir(join(consumer, 'environments'));
    await writeFile(join(consumer, 'environments/dev.json'), JSON.stringify({
        environment: 'dev',
        serviceId: 'connections',
        erikApiUrl: 'https://api-dev.helloerik.ai',
        serviceOrigin: 'https://connections-dev.helloerik.ai',
        targetIdentifier: 'connections-dev',
        podName: 'pod-connections-dev-node',
        deployHost: 'deploy@CHANGE_ME',
        remoteRoot: '/var/lib/pods/connections-dev/src',
        requiredSettings: ['HOST', 'ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET'],
        expectedManifestRevision: 3,
        deploymentBlockedReason: 'Provision the isolated target first',
    }));
    await writeFile(join(bin, 'ssh'), '#!/bin/sh\ntouch "$NETWORK"\nexit 99\n', { mode: 0o755 });
    await writeFile(join(bin, 'scp'), '#!/bin/sh\ntouch "$NETWORK"\nexit 99\n', { mode: 0o755 });
    await writeFile(join(consumer, '.gitignore'), 'bin/\nnetwork-used\n');
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: consumer });
    execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: consumer });
    execFileSync('git', ['checkout', '-qb', 'task/test'], { cwd: consumer });
    execFileSync('git', ['add', 'environments/dev.json', '.gitignore'], { cwd: consumer });
    execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: consumer });
    const result = spawnSync('sh', [resolve('shell/deploy.sh'), 'environments/dev.json'], {
        cwd: consumer,
        encoding: 'utf8',
        env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            NETWORK: network,
            TOOL_SERVICE_DEPLOYMENT_CLI: resolve('dist/src/cli.js'),
            TOOL_SERVICE_DEPLOYMENT_SHELL: resolve('shell'),
        },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Provision the isolated target first/);
    await assert.rejects(access(network));
});

test('artifact creation is clean-worktree, commit-addressed, and deterministic', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'tool-service-artifact-'));
    await mkdir(join(consumer, 'dist/src'), { recursive: true });
    await mkdir(join(consumer, 'environments'));
    await mkdir(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime'), { recursive: true });
    await writeFile(join(consumer, '.gitignore'), 'dist/\nartifacts/\nnode_modules/\n');
    await writeFile(join(consumer, 'package.json'), '{"name":"fixture","private":true}\n');
    await writeFile(join(consumer, 'pnpm-lock.yaml'), 'lockfileVersion: \'9.0\'\n');
    await writeFile(join(consumer, 'environments/dev.json'), JSON.stringify({
        environment: 'dev',
        serviceId: 'fixture',
        erikApiUrl: 'https://api-dev.helloerik.ai',
        serviceOrigin: 'https://fixture-dev.helloerik.ai',
        targetIdentifier: 'fixture-dev',
        podName: 'pod-fixture-dev-node',
        deployHost: 'deploy@runner.example.net',
        remoteRoot: '/var/lib/pods/fixture-dev/src',
        requiredSettings: ['HOST', 'ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET'],
        expectedManifestRevision: 2,
    }));
    await writeFile(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime/package.json'), JSON.stringify({
        name: '@helloerik-ai/tool-service-runtime', type: 'module', exports: './index.js',
    }));
    await writeFile(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime/index.js'), `
export function parseToolServiceManifest(value) { if (!value.valid) throw new Error('invalid'); return { ...value, service: { id: 'fixture' } }; }
export function toolServiceManifestDigest() { return 'digest'; }
`);
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: consumer });
    execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: consumer });
    execFileSync('git', ['add', '.gitignore', 'package.json', 'pnpm-lock.yaml', 'environments/dev.json'], { cwd: consumer });
    execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: consumer });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: consumer, encoding: 'utf8' }).trim();
    await writeFile(join(consumer, 'dist/build-commit'), `${commit}\n`);
    await writeFile(join(consumer, 'dist/tool-service-manifest.json'), '{"valid":true}');
    await writeFile(join(consumer, 'dist/src/start.js'), 'export {};\n');
    const script = resolve('shell/create-artifact.sh');
    const env = {
        ...process.env,
        TOOL_SERVICE_DEPLOYMENT_CLI: resolve('dist/src/cli.js'),
        TOOL_SERVICE_DEPLOYMENT_SHELL: resolve('shell'),
    };
    const firstPath = spawnSync('sh', [script], { cwd: consumer, encoding: 'utf8', env });
    assert.equal(firstPath.status, 0, firstPath.stderr);
    assert.equal(firstPath.stdout.trim(), `artifacts/tool-service-${commit}.tgz`);
    const archive = join(consumer, firstPath.stdout.trim());
    const first = createHash('sha256').update(await readFile(archive)).digest('hex');
    const secondPath = spawnSync('sh', [script], { cwd: consumer, encoding: 'utf8', env });
    assert.equal(secondPath.status, 0, secondPath.stderr);
    const second = createHash('sha256').update(await readFile(archive)).digest('hex');
    assert.equal(second, first);
    assert.match(await readFile(`${archive}.sha256`, 'utf8'), new RegExp(`^${first}  tool-service-${commit}\\.tgz\\n$`));
    const contents = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    assert.match(contents, /^release-content\.sha256$/m);
    assert.match(contents, /^dist\/deployment-evidence\.json$/m);
});

test('deploy refuses noncanonical, untracked, or symlinked descriptors, invalid branches, and manifest mismatch before network', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'tool-service-deploy-identity-'));
    const bin = join(consumer, 'bin');
    const network = join(consumer, 'network-used');
    await mkdir(join(consumer, 'environments'), { recursive: true });
    await mkdir(join(consumer, 'dist/src'), { recursive: true });
    await mkdir(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime'), { recursive: true });
    await mkdir(bin);
    const descriptor = {
        environment: 'dev', serviceId: 'connections', erikApiUrl: 'https://api-dev.helloerik.ai',
        serviceOrigin: 'https://connections-dev.helloerik.ai', targetIdentifier: 'connections-dev',
        podName: 'pod-connections-dev-node', deployHost: 'deploy@runner.test',
        remoteRoot: '/var/lib/pods/connections-dev/src',
        requiredSettings: ['HOST', 'ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET'],
        expectedManifestRevision: 3,
    };
    await writeFile(join(consumer, 'environments/dev.json'), JSON.stringify(descriptor));
    await writeFile(join(consumer, 'outside.json'), JSON.stringify(descriptor));
    await writeFile(join(consumer, '.gitignore'), 'dist/\nnode_modules/\nbin/\nnetwork-used\n');
    await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, scripts: { verify: 'true' } }));
    await writeFile(join(consumer, 'pnpm-lock.yaml'), 'lockfileVersion: \'9.0\'\n');
    await writeFile(join(bin, 'ssh'), '#!/bin/sh\ntouch "$NETWORK"\nexit 99\n', { mode: 0o755 });
    await writeFile(join(bin, 'scp'), '#!/bin/sh\ntouch "$NETWORK"\nexit 99\n', { mode: 0o755 });
    await writeFile(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime/package.json'), JSON.stringify({
        name: '@helloerik-ai/tool-service-runtime', type: 'module', exports: './index.js',
    }));
    await writeFile(join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime/index.js'), `
export function parseToolServiceManifest(value) { return { ...value, service: { id: 'wrong-service' } }; }
export function toolServiceManifestDigest() { return 'digest'; }
`);
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: consumer });
    execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: consumer });
    execFileSync('git', ['add', '.gitignore', 'package.json', 'pnpm-lock.yaml', 'environments/dev.json', 'outside.json'], { cwd: consumer });
    execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: consumer });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: consumer, encoding: 'utf8' }).trim();
    await writeFile(join(consumer, 'dist/build-commit'), `${commit}\n`);
    await writeFile(join(consumer, 'dist/tool-service-manifest.json'), '{"valid":true}');
    await writeFile(join(consumer, 'dist/src/start.js'), 'export {};\n');
    const deploy = resolve('shell/deploy.sh');
    const env = {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, NETWORK: network,
        TOOL_SERVICE_DEPLOYMENT_CLI: resolve('dist/src/cli.js'), TOOL_SERVICE_DEPLOYMENT_SHELL: resolve('shell'),
    };
    const main = spawnSync('sh', [deploy, 'environments/dev.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(main.stderr, /non-detached task\/\*/);
    execFileSync('git', ['checkout', '-qb', 'task/test'], { cwd: consumer });
    const outside = spawnSync('sh', [deploy, 'outside.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(outside.stderr, /Usage:.*environments\/dev\.json/);
    execFileSync('git', ['checkout', '--detach', '-q'], { cwd: consumer });
    const detached = spawnSync('sh', [deploy, 'environments/dev.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(detached.stderr, /non-detached task\/\*/);
    execFileSync('git', ['switch', '-q', 'task/test'], { cwd: consumer });
    const mismatch = spawnSync('sh', [deploy, 'environments/dev.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(mismatch.stderr, /serviceId does not match the built manifest/);
    execFileSync('git', ['rm', '--cached', '-q', 'environments/dev.json'], { cwd: consumer });
    await writeFile(join(consumer, '.gitignore'), 'dist/\nnode_modules/\nbin/\nnetwork-used\nenvironments/dev.json\n');
    execFileSync('git', ['add', '.gitignore'], { cwd: consumer });
    execFileSync('git', ['commit', '-qm', 'untrack descriptor'], { cwd: consumer });
    const untracked = spawnSync('sh', [deploy, 'environments/dev.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(untracked.stderr, /descriptor must be tracked/);
    await rm(join(consumer, 'environments/dev.json'));
    await symlink('../outside.json', join(consumer, 'environments/dev.json'));
    const symlinked = spawnSync('sh', [deploy, 'environments/dev.json'], { cwd: consumer, encoding: 'utf8', env });
    assert.match(symlinked.stderr, /descriptor must be a regular file/);
    await assert.rejects(access(network));
});
