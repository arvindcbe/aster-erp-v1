import { generateKeyPairSync, sign } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictError, generateUuidV7, StepUpRequiredError, type TenantContext } from '@aster/core';
import { runMigrations } from '@aster/db';
import { TenancyService } from '../service.js';

describe('@aster/mod-tenancy', () => {
  let container: StartedPostgreSqlContainer;
  let appPool: pg.Pool;
  let ownerPool: pg.Pool;
  let service: TenancyService;

  const tenantId = generateUuidV7();
  const userId = generateUuidV7();
  const masterKeyBase64 = Buffer.alloc(32, 3).toString('base64');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const licensePublicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

  const ctx: TenantContext = {
    tenantId,
    userId,
    sessionId: generateUuidV7(),
    actorType: 'STAFF',
    roles: ['OWNER'],
    strongAuthAt: new Date(),
    requestId: 'req-tenancy-1',
  };

  beforeAll(async () => {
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
       VALUES ($1, 'aster-onprem', 'Aster Heat Treat', 'ONPREM')`,
      [tenantId],
    );
    await ownerPool.query(
      `INSERT INTO app_user (id, display_name, email)
       VALUES ($1, 'Owner', 'tenancy@aster.local')`,
      [userId],
    );
    await ownerPool.query(
      `INSERT INTO membership (tenant_id, user_id, roles)
       VALUES ($1, $2, ARRAY['OWNER'])`,
      [tenantId, userId],
    );

    service = new TenancyService(appPool, {
      masterKeyBase64,
      masterKeyId: 'v1',
      licensePublicKeyBase64,
    });
  });

  afterAll(async () => {
    await appPool?.end();
    await ownerPool?.end();
    await container?.stop();
  });

  it('enforces step-up auth, CAS 409 on membership update, and masks integration secrets', async () => {
    await expect(
      service.inviteStaff({ ...ctx, strongAuthAt: null }, { email: 'new@aster.local', roles: ['OPERATOR'] }),
    ).rejects.toThrow(StepUpRequiredError);

    const staff = await service.listStaff(ctx);
    expect(staff).toHaveLength(1);
    const first = staff[0]!;

    const updated = await service.updateStaffMembership(ctx, {
      membershipId: first.id,
      roles: ['OWNER', 'SUPERVISOR'],
      status: 'ACTIVE',
      expectedVersion: first.version,
    });
    expect(updated.version).toBe(2);

    // Stale version fails with 409 Conflict
    await expect(
      service.updateStaffMembership(ctx, {
        membershipId: first.id,
        roles: ['OWNER'],
        status: 'ACTIVE',
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ConflictError);

    await service.saveIntegration(ctx, {
      kind: 'PAYMENT',
      provider: 'UPI_DIRECT',
      displayName: 'Counter VPA',
      config: { vpa: 'aster@icici', merchantName: 'Aster Heat Treat' },
      secrets: { bankWebhookKey: 'secret-value-123' },
      isDefault: true,
      status: 'ACTIVE',
    });

    const integrations = await service.listIntegrations(ctx);
    expect(integrations).toHaveLength(1);
    expect(integrations[0]!.hasSecret).toBe(true);
    expect(JSON.stringify(integrations[0])).not.toContain('secret-value-123');
  });

  it('verifies Ed25519 on-prem license signature and dates', async () => {
    const payload = { tenantSlug: 'aster-onprem', modules: ['mvp'] };
    const sig = sign(null, Buffer.from(JSON.stringify(payload), 'utf8'), privateKey);
    await ownerPool.query(
      `INSERT INTO license (tenant_id, payload, signature, valid_from, valid_to)
       VALUES ($1, $2::jsonb, $3, current_date - 1, current_date + 30)`,
      [tenantId, JSON.stringify(payload), sig],
    );

    const status = await service.getLicenseStatus(ctx);
    expect(status.installed).toBe(true);
    expect(status.valid).toBe(true);
    expect(status.readOnly).toBe(false);
  });
});
