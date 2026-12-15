import type pg from 'pg';
import type { Role } from '@aster/core';

export interface MembershipView {
  id: string;
  userId: string;
  displayName: string;
  roles: Role[];
  employeeCode: string | null;
  status: string;
  version: number;
}

export async function getTenantSummary(client: pg.PoolClient, tenantId: string) {
  const res = await client.query<{
    id: string;
    slug: string;
    legal_name: string;
    trade_name: string | null;
    gstin: string | null;
    state_code: string | null;
    base_currency: string;
    timezone: string;
    locale: string;
    deployment_mode: string;
    status: string;
    version: number;
  }>(
    `SELECT id, slug, legal_name, trade_name, gstin, state_code,
            base_currency, timezone, locale, deployment_mode, status, version
       FROM tenant WHERE id = $1`,
    [tenantId],
  );
  return res.rows[0] ?? null;
}

export async function listMemberships(client: pg.PoolClient): Promise<MembershipView[]> {
  const res = await client.query<{
    id: string;
    user_id: string;
    display_name: string;
    roles: Role[];
    employee_code: string | null;
    status: string;
    version: number;
  }>(
    `SELECT m.id, m.user_id, u.display_name, m.roles, m.employee_code, m.status, m.version
       FROM membership m
       JOIN app_user u ON u.id = m.user_id
      ORDER BY u.display_name ASC`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    displayName: r.display_name,
    roles: r.roles,
    employeeCode: r.employee_code,
    status: r.status,
    version: r.version,
  }));
}

export async function updateMembershipRolesCas(
  client: pg.PoolClient,
  input: {
    membershipId: string;
    roles: Role[];
    status: 'ACTIVE' | 'SUSPENDED';
    expectedVersion: number;
  },
): Promise<{ id: string; version: number; roles: Role[]; status: string } | null> {
  const res = await client.query<{
    id: string;
    version: number;
    roles: Role[];
    status: string;
  }>(
    `UPDATE membership
        SET roles = $2::text[],
            status = $3,
            version = version + 1
      WHERE id = $1 AND version = $4
      RETURNING id, version, roles, status`,
    [input.membershipId, input.roles, input.status, input.expectedVersion],
  );
  return res.rows[0] ?? null;
}

export async function insertInvitation(
  client: pg.PoolClient,
  input: {
    tenantId: string;
    email?: string;
    phone?: string;
    roles: Role[];
    tokenHash: Buffer;
    invitedBy: string;
  },
): Promise<{ id: string; expiresAt: Date }> {
  const res = await client.query<{ id: string; expires_at: Date }>(
    `INSERT INTO invitation (tenant_id, email, phone, roles, token_hash, invited_by, expires_at)
     VALUES ($1, $2, $3, $4::text[], $5, $6, now() + interval '7 days')
     RETURNING id, expires_at`,
    [input.tenantId, input.email ?? null, input.phone ?? null, input.roles, input.tokenHash, input.invitedBy],
  );
  return { id: res.rows[0]!.id, expiresAt: res.rows[0]!.expires_at };
}

export async function listIntegrations(client: pg.PoolClient) {
  const res = await client.query<{
    id: string;
    kind: string;
    provider: string;
    display_name: string;
    config: Record<string, unknown>;
    has_secret: boolean;
    is_default: boolean;
    status: string;
    last_health_at: Date | null;
    last_error: string | null;
    version: number;
  }>(
    `SELECT id, kind, provider, display_name, config,
            (secret_enc IS NOT NULL) AS has_secret,
            is_default, status, last_health_at, last_error, version
       FROM tenant_integration
      ORDER BY kind ASC, display_name ASC`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    provider: r.provider,
    displayName: r.display_name,
    config: r.config,
    hasSecret: r.has_secret,
    isDefault: r.is_default,
    status: r.status,
    lastHealthAt: r.last_health_at,
    lastError: r.last_error,
    version: r.version,
  }));
}

export async function upsertIntegration(
  client: pg.PoolClient,
  input: {
    id?: string;
    tenantId: string;
    kind: 'PAYMENT' | 'MESSAGING' | 'STORAGE' | 'ACCOUNTING';
    provider: string;
    displayName: string;
    config: Record<string, unknown>;
    secretEnc: Buffer | null;
    secretKeyId: string | null;
    isDefault: boolean;
    status: 'ACTIVE' | 'DISABLED';
    actorUserId: string;
    expectedVersion?: number;
  },
): Promise<{ id: string; version: number } | null> {
  if (input.isDefault && input.status === 'ACTIVE') {
    await client.query(
      `UPDATE tenant_integration SET is_default = false
        WHERE tenant_id = $1 AND kind = $2 AND is_default = true`,
      [input.tenantId, input.kind],
    );
  }

  if (input.id) {
    const res = await client.query<{ id: string; version: number }>(
      `UPDATE tenant_integration
          SET display_name = $2,
              config = $3::jsonb,
              secret_enc = coalesce($4, secret_enc),
              secret_key_id = coalesce($5, secret_key_id),
              is_default = $6,
              status = $7,
              version = version + 1
        WHERE id = $1 AND version = $8
        RETURNING id, version`,
      [
        input.id,
        input.displayName,
        JSON.stringify(input.config),
        input.secretEnc,
        input.secretKeyId,
        input.isDefault,
        input.status,
        input.expectedVersion ?? 1,
      ],
    );
    return res.rows[0] ?? null;
  }

  const res = await client.query<{ id: string; version: number }>(
    `INSERT INTO tenant_integration (
       tenant_id, kind, provider, display_name, config,
       secret_enc, secret_key_id, is_default, status, created_by
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
     RETURNING id, version`,
    [
      input.tenantId,
      input.kind,
      input.provider,
      input.displayName,
      JSON.stringify(input.config),
      input.secretEnc,
      input.secretKeyId,
      input.isDefault,
      input.status,
      input.actorUserId,
    ],
  );
  return res.rows[0]!;
}

export async function getLatestLicense(client: pg.PoolClient) {
  const res = await client.query<{
    id: string;
    payload: Record<string, unknown>;
    signature: Buffer;
    valid_from: string;
    valid_to: string;
    installed_at: Date;
  }>(
    `SELECT id, payload, signature, valid_from::text, valid_to::text, installed_at
       FROM license
      ORDER BY valid_to DESC
      LIMIT 1`,
  );
  return res.rows[0] ?? null;
}
