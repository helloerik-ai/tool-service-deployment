import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { readEnvironment } from '../src/environment.js';

const dev = {
    environment: 'dev',
    serviceId: 'connections',
    erikApiUrl: 'https://api-dev.helloerik.ai',
    serviceOrigin: 'https://connections-dev.helloerik.ai',
    targetIdentifier: 'connections-dev',
    podName: 'pod-connections-dev-node',
    deployHost: 'deploy@runner.example.net',
    remoteRoot: '/var/lib/pods/connections-dev/src',
    requiredSettings: ['HOST', 'ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET'],
    expectedManifestRevision: 3,
};
const local = {
    ...dev,
    environment: 'local',
    erikApiUrl: 'http://127.0.0.1:3001',
    serviceOrigin: 'http://localhost:3002',
    targetIdentifier: 'local',
    podName: 'local',
    deployHost: 'local',
    remoteRoot: 'local',
    requiredSettings: ['ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET'],
    expectedManifestRevision: undefined,
};
const production = {
    ...dev,
    environment: 'production',
    erikApiUrl: 'https://api.helloerik.ai',
    serviceOrigin: 'https://connections.helloerik.ai',
    targetIdentifier: 'connections',
};

async function descriptor(value: unknown): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'tool-service-environment-'));
    const path = join(directory, 'environment.json');
    await writeFile(path, JSON.stringify(value));
    return path;
}

test('accepts exact local, dev, and production service identities', async () => {
    assert.equal((await readEnvironment(await descriptor(local))).environment, 'local');
    assert.equal((await readEnvironment(await descriptor(dev), true)).environment, 'dev');
    assert.equal((await readEnvironment(await descriptor(production))).environment, 'production');
});

test('refuses mismatched API pairing and service topology', async () => {
    await assert.rejects(readEnvironment(await descriptor({ ...dev, erikApiUrl: 'https://api.helloerik.ai' })), /ERIK_API_URL.*exactly match/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, serviceOrigin: 'https://connections.helloerik.ai' })), /-dev\.helloerik\.ai suffix/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, targetIdentifier: 'connections' })), /-dev suffix/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, targetIdentifier: 'other-dev', podName: 'pod-other-dev-node', remoteRoot: '/var/lib/pods/other-dev/src' })), /match serviceId/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, serviceId: 'other' })), /match serviceId/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, podName: 'pod-other-dev-node' })), /Pod name/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, remoteRoot: '/var/lib/pods/other-dev/src' })), /Remote root/);
});

test('refuses malformed descriptors, origins, settings, and production qualifiers', async () => {
    await assert.rejects(readEnvironment(await descriptor([])), /must be an object/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, connectorOrigin: dev.serviceOrigin })), /unknown fields/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, serviceOrigin: `${dev.serviceOrigin}/path` })), /must be an origin/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: ['HOST', 'ERIK_API_URL'] })), /missing core settings/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: [...dev.requiredSettings, 'HOST'] })), /duplicates/);
    await assert.rejects(readEnvironment(await descriptor({ ...production, serviceOrigin: 'https://connections-demo.helloerik.ai' })), /unqualified/);
    await assert.rejects(readEnvironment(await descriptor({ ...production, targetIdentifier: 'connections-dev' })), /unqualified/);
    await assert.rejects(readEnvironment(await descriptor({ ...production, targetIdentifier: 'other' })), /match serviceId/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, expectedManifestRevision: 0 })), /positive integer/);
    await assert.rejects(readEnvironment(await descriptor({ ...production, expectedManifestRevision: undefined })), /positive expectedManifestRevision/);
    await assert.rejects(readEnvironment(await descriptor({ ...local, expectedManifestRevision: 1 })), /must not declare/);
});

test('deployment block refuses with its exact reason before placeholder checks', async () => {
    const reason = 'Provision the isolated tool-service target first';
    const path = await descriptor({ ...dev, deployHost: 'deploy@CHANGE_ME', deploymentBlockedReason: reason });
    assert.equal((await readEnvironment(await descriptor({ ...dev, expectedManifestRevision: undefined, deploymentBlockedReason: reason }))).deploymentBlockedReason, reason);
    const result = spawnSync(process.execPath, [resolve('dist/src/cli.js'), 'validate-environment', path, '--deployed'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(reason));
    assert.doesNotMatch(result.stderr, /placeholder/);
});

test('deployed validation refuses local and unresolved placeholders', async () => {
    await assert.rejects(readEnvironment(await descriptor(local), true), /local descriptor cannot be deployed/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, deployHost: 'deploy@CHANGE_ME' }), true), /placeholder/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: dev.requiredSettings.filter(name => name !== 'HOST') })), /missing core settings: HOST/);
});
