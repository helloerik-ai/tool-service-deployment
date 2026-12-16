import { readFile } from 'node:fs/promises';

export type EnvironmentName = 'local' | 'dev' | 'production';

export interface EnvironmentDescriptor {
    environment: EnvironmentName;
    serviceId: string;
    erikApiUrl: string;
    serviceOrigin: string;
    targetIdentifier: string;
    podName: string;
    deployHost: string;
    remoteRoot: string;
    requiredSettings: string[];
    expectedManifestRevision?: number;
    deploymentBlockedReason?: string;
}

const placeholders = /(?:CHANGE_ME|example\.com|service-name|YOUR_|<[^>]+>)/i;
const apiOrigins: Record<EnvironmentName, string> = {
    local: 'http://127.0.0.1:3001',
    dev: 'https://api-dev.helloerik.ai',
    production: 'https://api.helloerik.ai',
};
const descriptorFields = new Set([
    'environment', 'serviceId', 'erikApiUrl', 'serviceOrigin', 'targetIdentifier', 'podName', 'deployHost', 'remoteRoot',
    'requiredSettings', 'expectedManifestRevision', 'deploymentBlockedReason',
]);
const serviceIdPattern = /^[a-z][a-z0-9-]{1,49}$/;

function checkedOrigin(name: string, raw: unknown, local: boolean, deployed: boolean): URL {
    if (typeof raw !== 'string' || (deployed && placeholders.test(raw))) throw new Error(`${name} contains a placeholder`);
    const url = new URL(raw);
    const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password
        || (url.protocol !== 'https:' && !(local && loopback && url.protocol === 'http:'))) {
        throw new Error(`${name} must be an origin${local ? ' (loopback HTTP is allowed locally)' : ''}`);
    }
    return url;
}

export async function readEnvironment(path: string, deployed = false): Promise<EnvironmentDescriptor> {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Environment descriptor must be an object');
    const unknown = Object.keys(value).filter(name => !descriptorFields.has(name));
    if (unknown.length) throw new Error(`Environment descriptor contains unknown fields: ${unknown.join(', ')}`);
    const descriptor = value as EnvironmentDescriptor;
    if (!['local', 'dev', 'production'].includes(descriptor.environment)) throw new Error('Unknown environment identity');
    if (typeof descriptor.serviceId !== 'string' || !serviceIdPattern.test(descriptor.serviceId)) throw new Error('Invalid service identity');
    if (descriptor.deploymentBlockedReason !== undefined) {
        if (typeof descriptor.deploymentBlockedReason !== 'string' || !descriptor.deploymentBlockedReason
            || descriptor.deploymentBlockedReason.trim() !== descriptor.deploymentBlockedReason) {
            throw new Error('deploymentBlockedReason must be a non-empty trimmed string');
        }
        if (deployed) throw new Error(descriptor.deploymentBlockedReason);
    }
    const local = descriptor.environment === 'local';
    const api = checkedOrigin('erikApiUrl', descriptor.erikApiUrl, local, deployed);
    const service = checkedOrigin('serviceOrigin', descriptor.serviceOrigin, local, deployed);
    for (const [name, field] of Object.entries({
        targetIdentifier: descriptor.targetIdentifier,
        podName: descriptor.podName,
        deployHost: descriptor.deployHost,
        remoteRoot: descriptor.remoteRoot,
    })) {
        if (typeof field !== 'string' || !field || (deployed && placeholders.test(field))) throw new Error(`${name} contains a placeholder`);
    }
    if (api.origin !== apiOrigins[descriptor.environment]) throw new Error(`ERIK_API_URL must exactly match the ${descriptor.environment} environment`);
    if (descriptor.environment === 'dev') {
        const serviceHost = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-dev\.helloerik\.ai$/;
        const target = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-dev$/;
        const serviceLabel = service.hostname.slice(0, -'.helloerik.ai'.length);
        if (service.port || serviceLabel.length > 63 || !serviceHost.test(service.hostname)) throw new Error('Service domain must use the -dev.helloerik.ai suffix');
        if (descriptor.targetIdentifier.length > 63 || !target.test(descriptor.targetIdentifier)) throw new Error('Target identifier must use the -dev suffix');
        if (serviceLabel !== `${descriptor.serviceId}-dev` || descriptor.targetIdentifier !== `${descriptor.serviceId}-dev`) {
            throw new Error('Dev service domain and target identifier must match serviceId');
        }
    }
    if (descriptor.environment === 'production') {
        const serviceHost = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.helloerik\.ai$/;
        const target = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
        const serviceLabel = service.hostname.slice(0, -'.helloerik.ai'.length);
        if (service.port || serviceLabel.length > 63 || !serviceHost.test(service.hostname) || /-(?:dev|demo)$/.test(serviceLabel)) throw new Error('Production service domain must be an unqualified .helloerik.ai name');
        if (descriptor.targetIdentifier.length > 63 || !target.test(descriptor.targetIdentifier) || /-(?:dev|demo)$/.test(descriptor.targetIdentifier)) throw new Error('Production target identifier must be unqualified');
        if (serviceLabel !== descriptor.serviceId || descriptor.targetIdentifier !== descriptor.serviceId) {
            throw new Error('Production service domain and target identifier must match serviceId');
        }
    }
    if (descriptor.environment === 'dev') {
        if (!(!deployed && placeholders.test(descriptor.deployHost)) && !/^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*$/.test(descriptor.deployHost)) throw new Error('Invalid dev deploy host');
        if (descriptor.podName !== `pod-${descriptor.targetIdentifier}-node`) throw new Error('Pod name must match the dev target identifier');
        if (descriptor.remoteRoot !== `/var/lib/pods/${descriptor.targetIdentifier}/src`) throw new Error('Remote root must match the dev target identifier');
    }
    if (!Array.isArray(descriptor.requiredSettings) || descriptor.requiredSettings.length === 0
        || descriptor.requiredSettings.some(name => typeof name !== 'string' || !/^[A-Z][A-Z0-9_]+$/.test(name))) {
        throw new Error('requiredSettings must list environment setting names');
    }
    if (new Set(descriptor.requiredSettings).size !== descriptor.requiredSettings.length) throw new Error('requiredSettings must not contain duplicates');
    const requiredCoreSettings = [
        'ERIK_ENVIRONMENT', 'PUBLIC_URL', 'ERIK_API_URL', 'ERIK_TOOL_SERVICE_REGISTRATION_SECRET',
        ...(!local ? ['HOST'] : []),
    ];
    const missingSettings = requiredCoreSettings.filter(name => !descriptor.requiredSettings.includes(name));
    if (missingSettings.length) throw new Error(`requiredSettings is missing core settings: ${missingSettings.join(', ')}`);
    if (local) {
        if (descriptor.expectedManifestRevision !== undefined) throw new Error('Local environments must not declare expectedManifestRevision');
    } else if (descriptor.expectedManifestRevision === undefined) {
        if (descriptor.deploymentBlockedReason === undefined) throw new Error('Nonlocal environments require a positive expectedManifestRevision');
    } else if (!Number.isInteger(descriptor.expectedManifestRevision) || descriptor.expectedManifestRevision < 1) {
        throw new Error('expectedManifestRevision must be a positive integer');
    }
    if (deployed && local) throw new Error('The local descriptor cannot be deployed');
    return descriptor;
}
