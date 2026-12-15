import type { Readable } from 'node:stream';
import type { StorageAdapter, StoragePutInput } from '@aster/core';

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * S3-compatible StorageAdapter reserved for SaaS mode (Phase 3 / SaaS rollout).
 * Keeps the @aster/core StorageAdapter contract wired without bundling S3 SDK until SaaS mode is enabled.
 */
export class S3StorageAdapter implements StorageAdapter {
  readonly backend = 'S3' as const;
  constructor(private readonly _config: S3StorageConfig) {}

  async put(_input: StoragePutInput): Promise<void> {
    throw new Error('S3StorageAdapter is not enabled in on-prem MVP build');
  }

  async getStream(_storageKey: string): Promise<Readable> {
    throw new Error('S3StorageAdapter is not enabled in on-prem MVP build');
  }

  async delete(_storageKey: string): Promise<void> {
    throw new Error('S3StorageAdapter is not enabled in on-prem MVP build');
  }

  async healthCheck(): Promise<boolean> {
    return false;
  }
}
