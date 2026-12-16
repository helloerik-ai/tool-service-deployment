import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('package metadata ships the binary, license, dist, and all shell machinery', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8')) as {
        name: string; private: boolean; engines: { node: string }; packageManager: string;
        bin: Record<string, string>; files: string[];
    };
    assert.equal(pkg.name, '@helloerik-ai/tool-service-deployment');
    assert.equal(pkg.private, true);
    assert.equal(pkg.engines.node, '>=24.15.0');
    assert.equal(pkg.packageManager, 'pnpm@10.17.1');
    assert.equal(pkg.bin['tool-service-deployment'], 'dist/src/cli.js');
    assert.deepEqual(pkg.files, ['dist', 'shell', 'README.md', 'LICENSE']);
    for (const file of ['acquire-lock.sh', 'create-artifact.sh', 'deploy.sh', 'operation.sh', 'post-deploy.sh', 'public-verification.sh', 'release-lock.sh', 'restore-release.sh', 'rollback.sh', 'secret-scan.sh']) {
        assert.match(await readFile(join('shell', file), 'utf8'), /^#!/);
    }
});

test('packed Git-installable package uses only the consumer-installed runtime', async () => {
    const staging = await mkdtemp(join(tmpdir(), 'tool-service-package-'));
    const consumer = join(staging, 'consumer');
    const packs = join(staging, 'packs');
    await mkdir(consumer);
    await mkdir(packs);
    const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', packs], { encoding: 'utf8' })) as Array<{ filename: string }>;
    const archive = join(packs, packed[0]!.filename);
    await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
    execFileSync('npm', ['install', '--ignore-scripts', '--no-package-lock', archive], { cwd: consumer, stdio: 'pipe' });
    const runtime = join(consumer, 'node_modules/@helloerik-ai/tool-service-runtime');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'package.json'), JSON.stringify({
        name: '@helloerik-ai/tool-service-runtime', version: '0.1.0', type: 'module', exports: { '.': './index.js' },
    }));
    await writeFile(join(runtime, 'index.js'), `
export function parseToolServiceManifest(value) { if (!value || value.valid !== true) throw new Error('invalid'); return { ...value, service: { id: 'fixture' } }; }
export function toolServiceManifestDigest(value) { parseToolServiceManifest(value); return 'consumer-runtime-digest'; }
`);
    const bin = join(consumer, 'node_modules/.bin/tool-service-deployment');
    await mkdir(join(consumer, 'dist'));
    await writeFile(join(consumer, 'dist/tool-service-manifest.json'), JSON.stringify({ valid: true }));
    assert.match(execFileSync(bin, ['validate-manifest'], { cwd: consumer, encoding: 'utf8' }), /Manifest is valid/);
    assert.equal(execFileSync(bin, ['manifest-digest'], { cwd: consumer, encoding: 'utf8' }), 'consumer-runtime-digest');
    assert.equal(execFileSync(bin, ['manifest-service-id'], { cwd: consumer, encoding: 'utf8' }), 'fixture');
    const sentinel = 'MANIFEST_SECRET_MUST_NOT_APPEAR';
    await writeFile(join(consumer, 'dist/tool-service-manifest.json'), JSON.stringify({ valid: false, secret: sentinel }));
    const rejected = spawnSync(bin, ['validate-manifest'], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.doesNotMatch(`${rejected.stdout}${rejected.stderr}`, new RegExp(sentinel));
});
