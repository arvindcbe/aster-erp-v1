import pg from 'pg';

export async function seedDefaultTenant(ownerConnectionString: string): Promise<{ tenantId: string; slug: string }> {
  const pool = new pg.Pool({ connectionString: ownerConnectionString, max: 2 });
  try {
    const existing = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM tenant WHERE slug = 'aster-onprem' LIMIT 1`,
    );
    if (existing.rows[0]) {
      return { tenantId: existing.rows[0].id, slug: existing.rows[0].slug };
    }
    const inserted = await pool.query<{ id: string; slug: string }>(
      `INSERT INTO tenant (slug, legal_name, trade_name, deployment_mode, status)
       VALUES ('aster-onprem', 'Aster Heat Treatment Demo', 'Aster Heat Treat', 'ONPREM', 'ACTIVE')
       RETURNING id, slug`,
    );
    return { tenantId: inserted.rows[0]!.id, slug: inserted.rows[0]!.slug };
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL_OWNER (or DATABASE_URL) is required');
    process.exit(1);
  }
  const seeded = await seedDefaultTenant(url);
  console.log('Seeded default tenant:', seeded);
}
