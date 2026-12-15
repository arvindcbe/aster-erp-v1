import type { Readable } from 'node:stream';
import type pg from 'pg';
import {
  generateOpaqueToken,
  generateUuidV7,
  NotFoundError,
  sha256Buffer,
  ValidationError,
  type StorageAdapter,
  type TenantContext,
} from '@aster/core';
import { enqueueDomainEvent, withTenantTx } from '@aster/db';
import { requirePermission } from '@aster/mod-identity/service';
import * as repo from './repo/files.repo.js';
import {
  detectAllowedMimeType,
  MAX_FILE_BYTES,
  stripImageMetadata,
  type AllowedMimeType,
} from './rules/sniff.js';

const EXTENSION_MAP: Record<AllowedMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

export class FilesService {
  constructor(
    private readonly appPool: pg.Pool,
    private readonly storage: StorageAdapter,
  ) {}

  async uploadFile(
    ctx: TenantContext,
    input: {
      entityType:
        | 'PRE_INWARD'
        | 'INWARD'
        | 'JOB'
        | 'BATCH'
        | 'INSPECTION'
        | 'DISPATCH'
        | 'INVOICE'
        | 'CERTIFICATE'
        | 'PAYMENT';
      entityId: string;
      purpose:
        | 'PHOTO'
        | 'DC_SCAN'
        | 'DOCUMENT_PDF'
        | 'LABEL_PDF'
        | 'PAYMENT_PROOF'
        | 'CUSTOMER_ACK'
        | 'OTHER';
      rawBytes: Buffer;
    },
  ) {
    requirePermission(ctx, 'files.upload');
    if (input.rawBytes.length === 0 || input.rawBytes.length > MAX_FILE_BYTES) {
      throw new ValidationError(`File size must be between 1 byte and ${MAX_FILE_BYTES} bytes`);
    }

    const contentType = detectAllowedMimeType(input.rawBytes);
    const cleanedBytes = stripImageMetadata(input.rawBytes, contentType);
    const sha256 = sha256Buffer(cleanedBytes);
    const fileId = generateUuidV7();
    const ext = EXTENSION_MAP[contentType];
    const storageKey = `${ctx.tenantId}/${input.entityType.toLowerCase()}/${generateOpaqueToken(18)}.${ext}`;

    await this.storage.put({
      storageKey,
      contentType,
      data: cleanedBytes,
    });

    try {
      return await withTenantTx(
        this.appPool,
        { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
        async (_tx, client) => {
          const row = await repo.insertFileObject(client, {
            id: fileId,
            tenantId: ctx.tenantId,
            storageBackend: this.storage.backend,
            storageKey,
            contentType,
            byteSize: cleanedBytes.length,
            sha256,
            entityType: input.entityType,
            entityId: input.entityId,
            purpose: input.purpose,
            uploadedBy: ctx.userId ?? null,
          });

          await enqueueDomainEvent(client, {
            tenantId: ctx.tenantId,
            aggregateType: 'file_object',
            aggregateId: row.id,
            eventType: 'files.uploaded',
            payload: {
              fileId: row.id,
              entityType: row.entityType,
              entityId: row.entityId,
            },
          });

          return row;
        },
      );
    } catch (err) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw err;
    }
  }

  async getFileForDownload(
    ctx: TenantContext,
    fileId: string,
  ): Promise<{ meta: repo.FileObjectRow; stream: Readable }> {
    requirePermission(ctx, 'files.read');

    const meta = await withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => repo.findActiveFileById(client, fileId),
    );
    if (!meta) {
      throw new NotFoundError('File not found');
    }
    const stream = await this.storage.getStream(meta.storageKey);
    return { meta, stream };
  }
}
