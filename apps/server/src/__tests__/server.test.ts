import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateUuidV7 } from '@aster/core';
import { createDbPools, runMigrations, type DbPools } from '@aster/db';
import { IdentityService } from '@aster/mod-identity/service';
import { LocalFsStorageAdapter } from '@aster/plugin-storage-fs';
import { buildServer } from '../app.js';
import { loadServerConfig } from '../config.js';

function computeTotp(secretBase32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secretBase32) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const step = BigInt(Math.floor(Date.now() / 30_000));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return (code % 1_000_000).toString().padStart(6, '0');
}

describe('@aster/server HTTP API & security controls', () => {
  let container: StartedPostgreSqlContainer;
  let pools: DbPools;
  let app: FastifyInstance;
  let tempDir: string;
  let ownerTotpSecret: string;

  const tenantId = generateUuidV7();
  const masterKeyBase64 = Buffer.alloc(32, 5).toString('base64');

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'aster-server-test-'));
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    const adminUrl = container.getConnectionUri();
    await runMigrations(adminUrl);

    const appUrl = new URL(adminUrl);
    appUrl.username = 'aster_app';
    appUrl.password = 'aster_app_dev_change_me';

    const authUrl = new URL(adminUrl);
    authUrl.username = 'aster_auth';
    authUrl.password = 'aster_auth_dev_change_me';

    pools = createDbPools({
      appUrl: appUrl.toString(),
      authUrl: authUrl.toString(),
      ownerUrl: adminUrl,
    });

    await pools.ownerPool!.query(
      `INSERT INTO tenant (id, slug, legal_name, deployment_mode)
       VALUES ($1, 'aster-onprem', 'Aster Test Heat Treat', 'ONPREM')`,
      [tenantId],
    );

    const identity = new IdentityService(pools.authPool, {
      masterKeyBase64,
      masterKeyId: 'v1',
    });
    const bootstrapped = await identity.bootstrapOwner({
      tenantId,
      displayName: 'Floor Admin',
      email: 'admin@aster.local',
      password: 'ValidOperatorPass123',
    });
    ownerTotpSecret = bootstrapped.totpSecretBase32;

    const config = loadServerConfig({
      DEPLOYMENT_MODE: 'onprem',
      APP_ORIGIN: 'https://aster.local',
      COOKIE_SECURE: 'true',
      DATABASE_URL_APP: appUrl.toString(),
      DATABASE_URL_AUTH: authUrl.toString(),
      ASTER_MASTER_KEY: masterKeyBase64,
      STORAGE_FS_ROOT: tempDir,
    });

    app = await buildServer({
      config,
      pools,
      storage: new LocalFsStorageAdapter(tempDir),
    });
  });

  afterAll(async () => {
    await app?.close();
    await pools?.close();
    await container?.stop();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('serves /healthz, /readyz, enforces CSRF Origin, and requires auth', async () => {
    const hz = await app.inject({ method: 'GET', url: '/healthz' });
    expect(hz.statusCode).toBe(200);

    const rz = await app.inject({ method: 'GET', url: '/readyz' });
    expect(rz.statusCode).toBe(200);
    expect(rz.json().status).toBe('ready');

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(unauth.statusCode).toBe(401);

    const csrfBad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { identifier: 'admin@aster.local', password: 'ValidOperatorPass123' },
    });
    expect(csrfBad.statusCode).toBe(403);
  });

  it('completes login -> MFA -> idempotent integration write -> replay & mismatch 409', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://aster.local' },
      payload: { identifier: 'admin@aster.local', password: 'ValidOperatorPass123' },
    });
    expect(login.statusCode).toBe(200);
    const { userId, challengeToken } = login.json();

    const mfa = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      headers: { origin: 'https://aster.local' },
      payload: { userId, challengeToken, code: computeTotp(ownerTotpSecret) },
    });
    expect(mfa.statusCode).toBe(200);
    const setCookie = mfa.headers['set-cookie'];
    const rawCookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]!;
    expect(rawCookie.startsWith('__Host-aster_sid=')).toBe(true);

    const payload = {
      kind: 'PAYMENT',
      provider: 'UPI_DIRECT',
      displayName: 'Primary VPA',
      config: { vpa: 'aster@sbi' },
      secrets: { note: 'internal' },
      isDefault: true,
      status: 'ACTIVE',
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/tenancy/integrations',
      headers: {
        origin: 'https://aster.local',
        cookie: rawCookie,
        'idempotency-key': 'idem-key-1',
      },
      payload,
    });
    expect(first.statusCode).toBe(200);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/tenancy/integrations',
      headers: {
        origin: 'https://aster.local',
        cookie: rawCookie,
        'idempotency-key': 'idem-key-1',
      },
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first.json());

    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/v1/tenancy/integrations',
      headers: {
        origin: 'https://aster.local',
        cookie: rawCookie,
        'idempotency-key': 'idem-key-1',
      },
      payload: { ...payload, displayName: 'Different Name' },
    });
    expect(mismatch.statusCode).toBe(409);
  });
});
