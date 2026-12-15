import type pg from 'pg';
import type { Role } from '@aster/core';

export interface UserWithCredential {
  id: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  status: string;
  preferredLocale: string;
  passwordHash: string;
  failedAttempts: number;
  lockedUntil: Date | null;
}

export interface MembershipRow {
  id: string;
  tenantId: string;
  tenantSlug: string;
  tenantLegalName: string;
  tenantStatus: string;
  roles: Role[];
  status: string;
}

export async function findUserByIdentifier(
  client: pg.PoolClient,
  identifier: string,
): Promise<UserWithCredential | null> {
  const res = await client.query<{
    id: string;
    display_name: string;
    email: string | null;
    phone: string | null;
    status: string;
    preferred_locale: string;
    password_hash: string;
    failed_attempts: number;
    locked_until: Date | null;
  }>(
    `SELECT u.id, u.display_name, u.email::text, u.phone, u.status, u.preferred_locale,
            c.password_hash, c.failed_attempts, c.locked_until
       FROM app_user u
       JOIN user_credential c ON c.user_id = u.id
      WHERE u.email = $1 OR u.phone = $1
      LIMIT 1`,
    [identifier.trim()],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    email: row.email,
    phone: row.phone,
    status: row.status,
    preferredLocale: row.preferred_locale,
    passwordHash: row.password_hash,
    failedAttempts: row.failed_attempts,
    lockedUntil: row.locked_until,
  };
}

export async function recordFailedLoginAttempt(
  client: pg.PoolClient,
  userId: string,
): Promise<{ failedAttempts: number; lockedUntil: Date | null }> {
  const res = await client.query<{ failed_attempts: number; locked_until: Date | null }>(
    `UPDATE user_credential
        SET failed_attempts = failed_attempts + 1,
            locked_until = CASE
              WHEN failed_attempts + 1 >= 5 THEN now() + interval '15 minutes'
              ELSE locked_until
            END
      WHERE user_id = $1
      RETURNING failed_attempts, locked_until`,
    [userId],
  );
  return {
    failedAttempts: res.rows[0]!.failed_attempts,
    lockedUntil: res.rows[0]!.locked_until,
  };
}

export async function resetFailedLoginAttempts(
  client: pg.PoolClient,
  userId: string,
): Promise<void> {
  await client.query(
    `UPDATE user_credential SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1`,
    [userId],
  );
  await client.query(`UPDATE app_user SET last_login_at = now() WHERE id = $1`, [userId]);
}

export async function findActiveMemberships(
  client: pg.PoolClient,
  userId: string,
): Promise<MembershipRow[]> {
  const res = await client.query<{
    id: string;
    tenant_id: string;
    tenant_slug: string;
    tenant_legal_name: string;
    tenant_status: string;
    roles: Role[];
    status: string;
  }>(
    `SELECT m.id, m.tenant_id, t.slug AS tenant_slug, t.legal_name AS tenant_legal_name,
            t.status AS tenant_status, m.roles, m.status
       FROM membership m
       JOIN tenant t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND m.status = 'ACTIVE'`,
    [userId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    tenantSlug: r.tenant_slug,
    tenantLegalName: r.tenant_legal_name,
    tenantStatus: r.tenant_status,
    roles: r.roles,
    status: r.status,
  }));
}

export async function getUserTotp(
  client: pg.PoolClient,
  userId: string,
): Promise<{
  secretEnc: Buffer;
  secretKeyId: string;
  confirmedAt: Date | null;
  lastUsedStep: bigint | null;
} | null> {
  const res = await client.query<{
    secret_enc: Buffer;
    secret_key_id: string;
    confirmed_at: Date | null;
    last_used_step: string | null;
  }>(
    `SELECT secret_enc, secret_key_id, confirmed_at, last_used_step::text
       FROM user_mfa_totp
      WHERE user_id = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    secretEnc: row.secret_enc,
    secretKeyId: row.secret_key_id,
    confirmedAt: row.confirmed_at,
    lastUsedStep: row.last_used_step ? BigInt(row.last_used_step) : null,
  };
}

export async function upsertTotpSecret(
  client: pg.PoolClient,
  userId: string,
  secretEnc: Buffer,
  secretKeyId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO user_mfa_totp (user_id, secret_enc, secret_key_id, confirmed_at, last_used_step)
     VALUES ($1, $2, $3, NULL, NULL)
     ON CONFLICT (user_id) DO UPDATE
       SET secret_enc = EXCLUDED.secret_enc,
           secret_key_id = EXCLUDED.secret_key_id,
           confirmed_at = NULL,
           last_used_step = NULL`,
    [userId, secretEnc, secretKeyId],
  );
}

export async function markTotpConfirmed(
  client: pg.PoolClient,
  userId: string,
  step: bigint,
): Promise<void> {
  await client.query(
    `UPDATE user_mfa_totp
        SET confirmed_at = coalesce(confirmed_at, now()),
            last_used_step = $2
      WHERE user_id = $1`,
    [userId, step.toString()],
  );
}

export async function replaceRecoveryCodes(
  client: pg.PoolClient,
  userId: string,
  codeHashes: string[],
): Promise<void> {
  await client.query(`DELETE FROM user_recovery_code WHERE user_id = $1`, [userId]);
  for (const codeHash of codeHashes) {
    await client.query(
      `INSERT INTO user_recovery_code (user_id, code_hash) VALUES ($1, $2)`,
      [userId, codeHash],
    );
  }
}

export async function consumeRecoveryCode(
  client: pg.PoolClient,
  userId: string,
  codeHash: string,
): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    `UPDATE user_recovery_code
        SET used_at = now()
      WHERE id = (
        SELECT id FROM user_recovery_code
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
         LIMIT 1
      )
      RETURNING id`,
    [userId, codeHash],
  );
  return res.rows.length > 0;
}

export async function createStaffSession(
  client: pg.PoolClient,
  input: {
    tokenHash: Buffer;
    userId: string;
    tenantId: string;
    authMethod: 'PASSWORD' | 'PASSWORD_TOTP';
    strongAuthAt: Date | null;
    ip?: string;
    userAgent?: string;
  },
): Promise<{ id: string; idleExpiresAt: Date; absoluteExpiresAt: Date }> {
  const res = await client.query<{
    id: string;
    idle_expires_at: Date;
    absolute_expires_at: Date;
  }>(
    `INSERT INTO session (
       token_hash, actor_type, user_id, tenant_id, auth_method,
       strong_auth_at, ip, user_agent, idle_expires_at, absolute_expires_at
     ) VALUES (
       $1, 'STAFF', $2, $3, $4,
       $5, $6::inet, $7,
       now() + interval '2 hours',
       now() + interval '12 hours'
     )
     RETURNING id, idle_expires_at, absolute_expires_at`,
    [
      input.tokenHash,
      input.userId,
      input.tenantId,
      input.authMethod,
      input.strongAuthAt,
      input.ip ?? null,
      input.userAgent ?? null,
    ],
  );
  return {
    id: res.rows[0]!.id,
    idleExpiresAt: res.rows[0]!.idle_expires_at,
    absoluteExpiresAt: res.rows[0]!.absolute_expires_at,
  };
}

export interface ResolvedSessionRow {
  sessionId: string;
  actorType: 'STAFF' | 'CUSTOMER';
  userId: string | null;
  customerContactId: string | null;
  tenantId: string;
  tenantSlug: string;
  authMethod: string;
  strongAuthAt: Date | null;
  roles: Role[];
  displayName: string;
  preferredLocale: string;
}

export async function findAndTouchSession(
  client: pg.PoolClient,
  tokenHash: Buffer,
): Promise<ResolvedSessionRow | null> {
  const res = await client.query<{
    session_id: string;
    actor_type: 'STAFF' | 'CUSTOMER';
    user_id: string | null;
    customer_contact_id: string | null;
    tenant_id: string;
    tenant_slug: string;
    auth_method: string;
    strong_auth_at: Date | null;
    roles: Role[];
    display_name: string;
    preferred_locale: string;
  }>(
    `SELECT s.id AS session_id, s.actor_type, s.user_id, s.customer_contact_id,
            s.tenant_id, t.slug AS tenant_slug, s.auth_method, s.strong_auth_at,
            coalesce(m.roles, ARRAY[]::text[]) AS roles,
            coalesce(u.display_name, 'Customer') AS display_name,
            coalesce(u.preferred_locale, 'en-IN') AS preferred_locale
       FROM session s
       JOIN tenant t ON t.id = s.tenant_id
       LEFT JOIN app_user u ON u.id = s.user_id
       LEFT JOIN membership m ON m.user_id = s.user_id AND m.tenant_id = s.tenant_id AND m.status = 'ACTIVE'
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.idle_expires_at > now()
        AND s.absolute_expires_at > now()
        AND (s.actor_type = 'CUSTOMER' OR (u.status = 'ACTIVE' AND m.status = 'ACTIVE'))
      LIMIT 1`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row) return null;

  const idleInterval = row.actor_type === 'STAFF' ? '2 hours' : '30 minutes';
  await client.query(
    `UPDATE session
        SET last_seen_at = now(),
            idle_expires_at = least(absolute_expires_at, now() + $2::interval)
      WHERE id = $1`,
    [row.session_id, idleInterval],
  );

  return {
    sessionId: row.session_id,
    actorType: row.actor_type,
    userId: row.user_id,
    customerContactId: row.customer_contact_id,
    tenantId: row.tenant_id,
    tenantSlug: row.tenant_slug,
    authMethod: row.auth_method,
    strongAuthAt: row.strong_auth_at,
    roles: row.roles,
    displayName: row.display_name,
    preferredLocale: row.preferred_locale,
  };
}

export async function updateSessionStrongAuth(
  client: pg.PoolClient,
  sessionId: string,
): Promise<Date> {
  const res = await client.query<{ strong_auth_at: Date }>(
    `UPDATE session SET strong_auth_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING strong_auth_at`,
    [sessionId],
  );
  return res.rows[0]!.strong_auth_at;
}

export async function revokeSessionById(
  client: pg.PoolClient,
  sessionId: string,
  reason: string,
): Promise<void> {
  await client.query(
    `UPDATE session SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, reason],
  );
}

export async function countRecentVerificationCodes(
  client: pg.PoolClient,
  destination: string,
  purpose: string,
): Promise<{ last15Min: number; last24Hours: number }> {
  const res = await client.query<{ last_15m: string; last_24h: string }>(
    `SELECT
       count(*) FILTER (WHERE created_at > now() - interval '15 minutes')::text AS last_15m,
       count(*) FILTER (WHERE created_at > now() - interval '24 hours')::text AS last_24h
       FROM verification_code
      WHERE destination = $1 AND purpose = $2`,
    [destination, purpose],
  );
  return {
    last15Min: Number(res.rows[0]!.last_15m),
    last24Hours: Number(res.rows[0]!.last_24h),
  };
}

export async function insertVerificationCode(
  client: pg.PoolClient,
  input: {
    tenantId: string | null;
    purpose: 'PORTAL_LOGIN' | 'PHONE_VERIFY' | 'EMAIL_VERIFY' | 'PASSWORD_RESET' | 'PICKUP' | 'STEP_UP';
    destination: string;
    codeHash: string;
    relatedId?: string | null;
    ttlMinutes: number;
    ip?: string;
  },
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO verification_code (
       tenant_id, purpose, destination, code_hash, related_id, expires_at, ip
     ) VALUES ($1, $2, $3, $4, $5, now() + ($6::text || ' minutes')::interval, $7::inet)
     RETURNING id`,
    [
      input.tenantId,
      input.purpose,
      input.destination,
      input.codeHash,
      input.relatedId ?? null,
      input.ttlMinutes,
      input.ip ?? null,
    ],
  );
  return res.rows[0]!.id;
}

export async function verifyAndConsumeCode(
  client: pg.PoolClient,
  input: {
    destination: string;
    purpose: string;
    codeHash: string;
  },
): Promise<{ matched: boolean; relatedId: string | null; tenantId: string | null }> {
  const res = await client.query<{
    id: string;
    code_hash: string;
    attempts: number;
    related_id: string | null;
    tenant_id: string | null;
  }>(
    `SELECT id, code_hash, attempts, related_id, tenant_id
       FROM verification_code
      WHERE destination = $1
        AND purpose = $2
        AND consumed_at IS NULL
        AND expires_at > now()
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE`,
    [input.destination, input.purpose],
  );

  const row = res.rows[0];
  if (!row || row.attempts >= 5) {
    return { matched: false, relatedId: null, tenantId: null };
  }

  if (row.code_hash !== input.codeHash) {
    await client.query(
      `UPDATE verification_code SET attempts = attempts + 1 WHERE id = $1`,
      [row.id],
    );
    return { matched: false, relatedId: null, tenantId: null };
  }

  await client.query(`UPDATE verification_code SET consumed_at = now() WHERE id = $1`, [row.id]);
  return { matched: true, relatedId: row.related_id, tenantId: row.tenant_id };
}
