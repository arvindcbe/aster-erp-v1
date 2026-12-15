import { constants, createReadStream } from 'node:fs';
import { access, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { generateOpaqueToken, type StorageAdapter, type StoragePutInput } from '@aster/core';

export class LocalFsStorageAdapter implements StorageAdapter {
  readonly backend = 'FS' as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || storageKey.startsWith('/') || storageKey.includes('\\') || storageKey.includes('..')) {
      throw new Error(`Invalid storageKey: "${storageKey}"`);
    }
    const target = path.resolve(this.rootDir, storageKey);
    if (!target.startsWith(this.rootDir + path.sep)) {
      throw new Error(`Path traversal rejected for storageKey: "${storageKey}"`);
    }
    return target;
  }

  async put(input: StoragePutInput): Promise<void> {
    const target = this.resolveSafePath(input.storageKey);
    const dir = path.dirname(target);
    await mkdir(dir, { recursive: true });
    const tmpPath = `${target}.${generateOpaqueToken(6)}.tmp`;
    await writeFile(tmpPath, input.data);
    await rename(tmpPath, target);
  }

  async getStream(storageKey: string): Promise<Readable> {
    const target = this.resolveSafePath(storageKey);
    await access(target, constants.R_OK);
    return createReadStream(target);
  }

  async delete(storageKey: string): Promise<void> {
    const target = this.resolveSafePath(storageKey);
    try {
      await unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await mkdir(this.rootDir, { recursive: true });
      await access(this.rootDir, constants.R_OK | constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}
