import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateUuidV7 } from '@aster/core';
import { recordAudit, runMigrations, verifyAuditChain, withTenantTx } from '../index.js';

describe('@aster/db PostgreSQL 18 RLS & audit chain', () => {
  let container: StartedPostgreSqlContainer;
  let adminUrl: string;
  let appPool: pg.Pool;
  let ownerPool: pg.Pool;

  const tenantA = generateUuidV7();
  const tenantB = generateUuidV7();
  const userA = generateUuidV7();
  const userB = generateUuidV7();

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminUrl = container.getConnectionUri();
    await runMigrations(adminUrl);

    const parsed = new URL(adminUrl);
    const appUrl = new URL(adminUrl);
    appUrl.username = 'aster_app';
    appUrl.password = 'aster_app_dev_change_me';

    ownerPool = new pg.Pool({ connectionString: parsed.toString(), max: 3 });
    appPool = new pg.Pool({ connectionString: appUrl.toString(), max: 5 });

    await ownerPool.query(
      `INSERT INTO tenant (id, slug, legal_name, deployment_mode)
       VALUES ($1, 'tenant-a', 'Tenant A Heat Treat', 'ONPREM'),
              ($2, 'tenant-b', 'Tenant B Heat Treat', 'ONPREM')`,
      [tenantA, tenantB],
    );
    await ownerPool.query(
      `INSERT INTO app_user (id, display_name, email)
       VALUES ($1, 'User A', 'a@example.com'),
              ($2, 'User B', 'b@example.com')`,
      [userA, userB],
    );
    await ownerPool.query(
      `INSERT INTO membership (tenant_id, user_id, roles)
       VALUES ($1, $3, ARRAY['OWNER']),
              ($2, $4, ARRAY['OWNER'])`,
      [tenantA, tenantB, userA, userB],
    );
  });

  afterAll(async () => {
    await appPool?.end();
    await ownerPool?.end();
    await container?.stop();
  });

  it('returns zero rows when app.tenant_id is unset for aster_app', async () => {
    const res = await appPool.query(`SELECT id FROM membership`);
    expect(res.rows).toHaveLength(0);
  });

  it('isolates tenants via RLS on membership and file_object', async () => {
    const fileId = generateUuidV7();
    await withTenantTx(appPool, { tenantId: tenantA, userId: userA }, async (_tx, client) => {
      await client.query(
        `INSERT INTO file_object (id, tenant_id, storage_backend, storage_key, content_type, byte_size, sha256, entity_type, entity_id, purpose, uploaded_by)
         VALUES ($1, $2, 'FS', 'k/test.webp', 'image/webp', 123, $3, 'JOB', $4, 'PHOTO', $5)`,
        [fileId, tenantA, Buffer.alloc(32, 1), generateUuidV7(), userA],
      );
    });

    const rowsInB = await withTenantTx(appPool, { tenantId: tenantB, userId: userB }, async (_tx, client) => {
      const r = await client.query(`SELECT id FROM file_object WHERE id = $1`, [fileId]);
      return r.rows;
    });
    expect(rowsInB).toHaveLength(0);
  });

  it('blocks aster_app from reading credential or session tables', async () => {
    await expect(appPool.query(`SELECT * FROM user_credential`)).rejects.toThrow();
    await expect(appPool.query(`SELECT * FROM session`)).rejects.toThrow();
  });

  it('maintains an immutable SHA-256 hash chain on audit_log', async () => {
    await withTenantTx(appPool, { tenantId: tenantA, userId: userA }, async (_tx, client) => {
      await recordAudit(client, {
        tenantId: tenantA,
        actorType: 'STAFF',
        actorUserId: userA,
        action: 'TENANT_SETTINGS_UPDATE',
        entityType: 'tenant',
        entityId: tenantA,
        afterData: { locale: 'en-IN' },
      });
      await recordAudit(client, {
        tenantId: tenantA,
        actorType: 'STAFF',
        actorUserId: userA,
        action: 'INTEGRATION_CREATE',
        entityType: 'tenant_integration',
        entityId: generateUuidV7(),
        afterData: { provider: 'UPI_DIRECT' },
      });

      const verification = await verifyAuditChain(client, tenantA);
      expect(verification.valid).toBe(true);
      expect(verification.checkedRows).toBeGreaterThanOrEqual(2);
    });

    await expect(
      withTenantTx(appPool, { tenantId: tenantA, userId: userA }, async (_tx, client) => {
        await client.query(`UPDATE audit_log SET action = 'TAMPERED'`);
      }),
    ).rejects.toThrow();
  });
});
