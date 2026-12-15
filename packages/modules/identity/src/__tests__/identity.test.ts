import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateUuidV7, StepUpRequiredError, TooManyRequestsError, UnauthorizedError } from '@aster/core';
import { runMigrations } from '@aster/db';
import { computeTotpForStep } from '../rules/totp.js';
import { IdentityService, requireStepUp } from '../service.js';

describe('@aster/mod-identity', () => {
  let container: StartedPostgreSqlContainer;
  let authPool: pg.Pool;
  let ownerPool: pg.Pool;
  let service: IdentityService;

  const tenantId = generateUuidV7();
  const masterKeyBase64 = Buffer.alloc(32, 9).toString('base64');

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    const adminUrl = container.getConnectionUri();
    await runMigrations(adminUrl);

    const authUrl = new URL(adminUrl);
    authUrl.username = 'aster_auth';
    authUrl.password = 'aster_auth_dev_change_me';

    ownerPool = new pg.Pool({ connectionString: adminUrl, max: 3 });
    authPool = new pg.Pool({ connectionString: authUrl.toString(), max: 5 });

    await ownerPool.query(
      `INSERT INTO tenant (id, slug, legal_name, deployment_mode)
       VALUES ($1, 'aster-onprem', 'Aster Heat Treat', 'ONPREM')`,
      [tenantId],
    );

    service = new IdentityService(authPool, {
      masterKeyBase64,
      masterKeyId: 'v1',
    });
  });

  afterAll(async () => {
    await authPool?.end();
    await ownerPool?.end();
    await container?.stop();
  });

  it('requires TOTP for OWNER, guards replay, enforces step-up, and locks out after 5 failures', async () => {
    const owner = await service.bootstrapOwner({
      tenantId,
      displayName: 'Arvind Owner',
      email: 'owner@aster.local',
      password: 'CorrectHorseBattery99',
    });

    const loginRes = await service.loginWithPassword({
      identifier: 'owner@aster.local',
      password: 'CorrectHorseBattery99',
    });
    expect(loginRes.status).toBe('MFA_REQUIRED');
    if (loginRes.status !== 'MFA_REQUIRED') throw new Error('expected MFA_REQUIRED');

    const step = BigInt(Math.floor(Date.now() / 30_000));
    const totp = computeTotpForStep(owner.totpSecretBase32, step);

    const authRes = await service.verifyMfaChallenge({
      userId: owner.userId,
      challengeToken: loginRes.challengeToken,
      code: totp,
    });
    expect(authRes.status).toBe('AUTHENTICATED');
    expect(authRes.user.roles).toEqual(['OWNER']);

    const ctx = await service.resolveSession(authRes.sessionToken, 'aster-onprem');
    expect(ctx).not.toBeNull();
    expect(() => requireStepUp(ctx!)).not.toThrow();

    // Expired step-up rejects
    expect(() =>
      requireStepUp({
        ...ctx!,
        strongAuthAt: new Date(Date.now() - 11 * 60_000),
      }),
    ).toThrow(StepUpRequiredError);

    // Replay of same TOTP step fails
    const login2 = await service.loginWithPassword({
      identifier: 'owner@aster.local',
      password: 'CorrectHorseBattery99',
    });
    if (login2.status !== 'MFA_REQUIRED') throw new Error('expected MFA_REQUIRED');
    await expect(
      service.verifyMfaChallenge({
        userId: owner.userId,
        challengeToken: login2.challengeToken,
        code: totp,
      }),
    ).rejects.toThrow(UnauthorizedError);

    // Recovery code works once
    const rec = owner.recoveryCodes[0]!;
    const authViaRecovery = await service.verifyMfaChallenge({
      userId: owner.userId,
      challengeToken: login2.challengeToken,
      code: rec,
    });
    expect(authViaRecovery.status).toBe('AUTHENTICATED');

    // Revoke session
    await service.logout(authRes.sessionId, tenantId, owner.userId);
    expect(await service.resolveSession(authRes.sessionToken)).toBeNull();

    // Lockout after 5 failed password attempts
    for (let i = 0; i < 5; i++) {
      await expect(
        service.loginWithPassword({
          identifier: 'owner@aster.local',
          password: 'WrongPassword1234',
        }),
      ).rejects.toThrow(UnauthorizedError);
    }
    await expect(
      service.loginWithPassword({
        identifier: 'owner@aster.local',
        password: 'CorrectHorseBattery99',
      }),
    ).rejects.toThrow(TooManyRequestsError);
  });
});
