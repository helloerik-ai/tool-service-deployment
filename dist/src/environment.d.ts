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
export declare function readEnvironment(path: string, deployed?: boolean): Promise<EnvironmentDescriptor>;
