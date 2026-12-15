import type pg from 'pg';

export interface OutboxEventInput {
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export async function enqueueDomainEvent(
  client: pg.PoolClient,
  event: OutboxEventInput,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO domain_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id::text AS id`,
    [
      event.tenantId,
      event.aggregateType,
      event.aggregateId,
      event.eventType,
      JSON.stringify(event.payload),
    ],
  );
  return res.rows[0]!.id;
}
