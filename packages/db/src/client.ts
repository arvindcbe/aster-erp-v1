import { ConflictError } from '@aster/core';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/platform.js';

export type AsterDb = NodePgDatabase<typeof schema>;

export interface DbPools {
  appPool: pg.Pool;
  authPool: pg.Pool;
  ownerPool?: pg.Pool;
  close(): Promise<void>;
}

export function createDbPools(config: {
  appUrl: string;
  authUrl: string;
  ownerUrl?: string;
}): DbPools {
  const appPool = new pg.Pool({ connectionString: config.appUrl, max: 20 });
  const authPool = new pg.Pool({ connectionString: config.authUrl, max: 10 });
  const ownerPool = config.ownerUrl
    ? new pg.Pool({ connectionString: config.ownerUrl, max: 5 })
    : undefined;

  return {
    appPool,
    authPool,
    ...(ownerPool ? { ownerPool } : {}),
    async close() {
      await Promise.all([
        appPool.end(),
        authPool.end(),
        ...(ownerPool ? [ownerPool.end()] : []),
      ]);
    },
  };
}

export interface TenantSessionVars {
  tenantId: string;
  userId?: string;
}

/**
 * Executes work inside a transaction with transaction-local PostgreSQL RLS context.
 * Uses `set_config(..., ..., true)` so pooling never leaks tenant state across requests.
 */
export async function withTenantTx<T>(
  appPool: pg.Pool,
  vars: TenantSessionVars,
  fn: (tx: AsterDb, client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`,
      [vars.tenantId, vars.userId ?? ''],
    );
    const tx = drizzle(client, { schema });
    const result = await fn(tx, client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes an identity transaction using the dedicated `aster_auth` role.
 */
export async function withAuthTx<T>(
  authPool: pg.Pool,
  fn: (tx: AsterDb, client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await authPool.connect();
  try {
    await client.query('BEGIN');
    const tx = drizzle(client, { schema });
    const result = await fn(tx, client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export function assertVersionUpdated(
  rows: ReadonlyArray<{ version?: number }>,
  aggregateName: string,
  latest?: Record<string, unknown>,
): void {
  if (rows.length === 0) {
    throw new ConflictError(`${aggregateName} was modified concurrently`, latest);
  }
}
