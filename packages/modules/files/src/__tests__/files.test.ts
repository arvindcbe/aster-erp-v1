import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateUuidV7, NotFoundError, ValidationError, type TenantContext } from '@aster/core';
import { runMigrations } from '@aster/db';
import { LocalFsStorageAdapter } from '@aster/plugin-storage-fs';
import { FilesService } from '../service.js';

describe('@aster/mod-files & EXIF stripping', () => {
  let container: StartedPostgreSqlContainer;
  let appPool: pg.Pool;
  let ownerPool: pg.Pool;
  let tempDir: string;
  let service: FilesService;

  const tenantA = generateUuidV7();
  const tenantB = generateUuidV7();
  const userA = generateUuidV7();
  const userB = generateUuidV7();

  const ctxA: TenantContext = {
    tenantId: tenantA,
    userId: userA,
    actorType: 'STAFF',
    roles: ['OWNER'],
    requestId: 'req-1',
  };

  const ctxB: TenantContext = {
    tenantId: tenantB,
    userId: userB,
    actorType: 'STAFF',
    roles: ['OWNER'],
    requestId: 'req-2',
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'aster-files-test-'));
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    const adminUrl = container.getConnectionUri();
    await runMigrations(adminUrl);

    const appUrl = new URL(adminUrl);
    appUrl.username = 'aster_app';
    appUrl.password = 'aster_app_dev_change_me';

    ownerPool = new pg.Pool({ connectionString: adminUrl, max: 3 });
    appPool = new pg.Pool({ connectionString: appUrl.toString(), max: 5 });

    await ownerPool.query(
      `INSERT INTO tenant (id, slug, legal_name, deployment_mode)
       VALUES ($1, 't-a', 'Tenant A', 'ONPREM'),
              ($2, 't-b', 'Tenant B', 'ONPREM')`,
      [tenantA, tenantB],
    );
    await ownerPool.query(
      `INSERT INTO app_user (id, display_name, email)
       VALUES ($1, 'A', 'fa@example.com'),
              ($2, 'B', 'fb@example.com')`,
      [userA, userB],
    );

    service = new FilesService(appPool, new LocalFsStorageAdapter(tempDir));
  });

  afterAll(async () => {
    await appPool?.end();
    await ownerPool?.end();
    await container?.stop();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('strips APP1 EXIF/GPS segment from JPEG and isolates files across tenants', async () => {
    const exifPayload = Buffer.from('Exif\0\0GPS_LAT_12_9716', 'ascii');
    const app1Header = Buffer.alloc(4);
    app1Header[0] = 0xff;
    app1Header[1] = 0xe1;
    app1Header.writeUInt16BE(2 + exifPayload.length, 2);

    const fakeJpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]), // SOI
      app1Header,
      exifPayload,
      Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), // SOS
      Buffer.from([0xff, 0xd9]), // EOI
    ]);

    const uploaded = await service.uploadFile(ctxA, {
      entityType: 'JOB',
      entityId: generateUuidV7(),
      purpose: 'PHOTO',
      rawBytes: fakeJpeg,
    });

    expect(uploaded.contentType).toBe('image/jpeg');
    expect(uploaded.byteSize).toBeLessThan(fakeJpeg.length);

    const { stream } = await service.getFileForDownload(ctxA, uploaded.id);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    const stored = Buffer.concat(chunks);
    expect(stored.toString('ascii')).not.toContain('GPS_LAT');

    await expect(service.getFileForDownload(ctxB, uploaded.id)).rejects.toThrow(NotFoundError);
  });

  it('rejects unsupported executable or text payloads', async () => {
    await expect(
      service.uploadFile(ctxA, {
        entityType: 'JOB',
        entityId: generateUuidV7(),
        purpose: 'PHOTO',
        rawBytes: Buffer.from('#!/bin/sh\necho malicious payload', 'utf8'),
      }),
    ).rejects.toThrow(ValidationError);
  });
});
