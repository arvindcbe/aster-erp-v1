import { ConflictError, ForbiddenError, type TenantContext } from '@aster/core';
import { withTenantTx } from '@aster/db';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyCsrfOrigin(
  req: FastifyRequest,
  allowedOrigin: string,
  deploymentMode: 'onprem' | 'saas',
): void {
  if (!MUTATING_METHODS.has(req.method)) return;
  const origin = req.headers.origin;
  if (!origin) return;

  if (deploymentMode === 'onprem') {
    if (origin !== allowedOrigin) {
      throw new ForbiddenError('CSRF Origin mismatch');
    }
    return;
  }

  const expected = new URL(allowedOrigin);
  const actual = new URL(origin);
  if (
    actual.protocol !== expected.protocol ||
    (actual.hostname !== expected.hostname && !actual.hostname.endsWith(`.${expected.hostname}`))
  ) {
    throw new ForbiddenError('CSRF Origin mismatch');
  }
}

export async function lookupIdempotentResponse(params: {
  appPool: pg.Pool;
  ctx: TenantContext;
  key: string;
  requestHash: Buffer;
}): Promise<{ statusCode: number; body: unknown } | null> {
  return withTenantTx(
    params.appPool,
    { tenantId: params.ctx.tenantId, ...(params.ctx.userId ? { userId: params.ctx.userId } : {}) },
    async (_tx, client) => {
      const existing = await client.query<{
        request_hash: Buffer;
        status_code: number | null;
        response: unknown;
      }>(
        `SELECT request_hash, status_code, response
           FROM request_idempotency
          WHERE tenant_id = $1 AND key = $2`,
        [params.ctx.tenantId, params.key],
      );
      const row = existing.rows[0];
      if (!row) return null;
      if (!row.request_hash.equals(params.requestHash)) {
        throw new ConflictError('Idempotency-Key reused with a different request payload');
      }
      if (row.status_code !== null) {
        return { statusCode: row.status_code, body: row.response };
      }
      throw new ConflictError('Request with this Idempotency-Key is already in progress');
    },
  );
}

export async function storeIdempotentResponse(params: {
  appPool: pg.Pool;
  ctx: TenantContext;
  key: string;
  method: string;
  path: string;
  requestHash: Buffer;
  statusCode: number;
  response: unknown;
}): Promise<void> {
  await withTenantTx(
    params.appPool,
    { tenantId: params.ctx.tenantId, ...(params.ctx.userId ? { userId: params.ctx.userId } : {}) },
    async (_tx, client) => {
      await client.query(
        `INSERT INTO request_idempotency (tenant_id, key, user_id, method, path, request_hash, status_code, response)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (tenant_id, key) DO NOTHING`,
        [
          params.ctx.tenantId,
          params.key,
          params.ctx.userId ?? null,
          params.method,
          params.path,
          params.requestHash,
          params.statusCode,
          JSON.stringify(params.response),
        ],
      );
    },
  );
}
