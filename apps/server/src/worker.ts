import PgBoss from 'pg-boss';
import type pg from 'pg';
import { withTenantTx } from '@aster/db';

export interface OutboxWorkerHandle {
  stop(): Promise<void>;
}

/**
 * Starts the PostgreSQL-backed pg-boss scheduler that relays pending `domain_event` rows.
 */
export async function startOutboxWorker(
  connectionString: string,
  appPool: pg.Pool,
  logger: { info(msg: string, obj?: unknown): void; error(err: unknown, msg?: string): void },
): Promise<OutboxWorkerHandle> {
  const boss = new PgBoss({ connectionString });
  boss.on('error', (err) => logger.error(err, 'pg-boss error'));
  await boss.start();

  await boss.createQueue('relay-domain-events');
  await boss.schedule('relay-domain-events', '*/1 * * * *');

  await boss.work('relay-domain-events', async () => {
    const due = await appPool.query<{
      tenant_id: string;
      id: string;
      event_type: string;
    }>(`SELECT tenant_id, id::text, event_type FROM app.due_domain_events(100)`);

    for (const row of due.rows) {
      await withTenantTx(appPool, { tenantId: row.tenant_id }, async (_tx, client) => {
        await client.query(
          `UPDATE domain_event SET published_at = now() WHERE id = $1 AND published_at IS NULL`,
          [row.id],
        );
      });
    }
    if (due.rows.length > 0) {
      logger.info('Relayed domain events', { count: due.rows.length });
    }
  });

  return {
    async stop() {
      await boss.stop();
    },
  };
}
