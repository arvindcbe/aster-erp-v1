import { createHash } from 'node:crypto';
import type { ActorType } from '@aster/core';
import type pg from 'pg';

export interface AuditEntry {
  tenantId: string | null;
  actorType: ActorType;
  actorUserId?: string | null;
  sessionId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  ip?: string | null;
  requestId?: string | null;
}

/**
 * Inserts an audit_log row inside the caller's transaction.
 * The PostgreSQL BEFORE INSERT trigger `app.audit_chain()` computes `prev_hash` and `row_hash`.
 */
export async function recordAudit(client: pg.PoolClient, entry: AuditEntry): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       tenant_id, actor_type, actor_user_id, session_id,
       action, entity_type, entity_id, before_data, after_data, ip, request_id, row_hash
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::inet, $11, $12)`,
    [
      entry.tenantId,
      entry.actorType,
      entry.actorUserId ?? null,
      entry.sessionId ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.beforeData ? JSON.stringify(entry.beforeData) : null,
      entry.afterData ? JSON.stringify(entry.afterData) : null,
      entry.ip ?? null,
      entry.requestId ?? null,
      Buffer.alloc(0), // replaced by app.audit_chain() BEFORE INSERT trigger
    ],
  );
}

export interface AuditChainVerification {
  valid: boolean;
  checkedRows: number;
  brokenAtId?: string;
}

/**
 * Verifies the per-tenant SHA-256 hash chain using PostgreSQL's canonical formatting.
 */
export async function verifyAuditChain(
  client: pg.PoolClient,
  tenantId: string | null,
): Promise<AuditChainVerification> {
  const res = await client.query<{
    id: string;
    prev_hash: Buffer | null;
    row_hash: Buffer;
    expected_input: string;
  }>(
    `SELECT id::text,
            prev_hash,
            row_hash,
            concat_ws('|',
              tenant_id,
              to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
              actor_type,
              actor_user_id,
              action,
              entity_type,
              entity_id,
              before_data::text,
              after_data::text
            ) AS expected_input
       FROM audit_log
      WHERE tenant_id IS NOT DISTINCT FROM $1
      ORDER BY id ASC`,
    [tenantId],
  );

  let expectedPrev: Buffer | null = null;
  for (const row of res.rows) {
    if (expectedPrev === null && row.prev_hash !== null) {
      return { valid: false, checkedRows: res.rows.length, brokenAtId: row.id };
    }
    if (expectedPrev !== null && (!row.prev_hash || !row.prev_hash.equals(expectedPrev))) {
      return { valid: false, checkedRows: res.rows.length, brokenAtId: row.id };
    }
    const hash = createHash('sha256');
    hash.update(expectedPrev ?? Buffer.alloc(0));
    hash.update(Buffer.from(row.expected_input, 'utf8'));
    const computed: Buffer = hash.digest();
    if (!computed.equals(row.row_hash)) {
      return { valid: false, checkedRows: res.rows.length, brokenAtId: row.id };
    }
    expectedPrev = row.row_hash;
  }

  return { valid: true, checkedRows: res.rows.length };
}
