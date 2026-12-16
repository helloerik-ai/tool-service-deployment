import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const verification = resolve('shell/public-verification.sh');
const commit = 'b'.repeat(40);
const digest = 'd'.repeat(43);

async function verify(options: {
    manifest?: string;
    servedManifest?: string;
    servedCommit?: string;
    servedDigest?: string;
    revision?: number;
    expectedRevision?: number;
} = {}): Promise<boolean> {
    const manifest = options.manifest ?? '{"service":{"id":"connections"}}';
    const servedManifest = options.servedManifest ?? manifest;
    const health = JSON.stringify({
        status: 'ready', buildCommit: options.servedCommit ?? commit,
        manifestRevision: options.revision ?? 3, manifestDigest: options.servedDigest ?? digest,
    });
    const bin = await mkdtemp(join(tmpdir(), 'tool-service-curl-'));
    await writeFile(join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *"--connect-timeout 5 --max-time 10"*) ;; *) exit 2;; esac\ncase "$*" in */health) printf '%s' '${health}';; *) printf '%s' '${servedManifest}';; esac\n`);
    await chmod(join(bin, 'curl'), 0o755);
    try {
        execFileSync('sh', ['-c', `. "${verification}"; verify_public https://service.example "${commit}" "${options.expectedRevision ?? 3}" "${digest}" '${manifest}'`], {
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        return true;
    } catch {
        return false;
    }
}

test('requires exact commit, accepted revision and digest, and byte-equal manifest', async () => {
    assert.equal(await verify(), true);
    assert.equal(await verify({ servedCommit: 'c'.repeat(40) }), false);
    assert.equal(await verify({ servedDigest: 'e'.repeat(43) }), false);
    assert.equal(await verify({ revision: 0 }), false);
    assert.equal(await verify({ revision: 4, expectedRevision: 3 }), false);
    assert.equal(await verify({ servedManifest: '{ "service": {"id":"connections"} }' }), false);
});
