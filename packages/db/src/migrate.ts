import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export async function runMigrations(
  connectionString: string,
  migrationsDir?: string,
): Promise<string[]> {
  const dir =
    migrationsDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

  const pool = new pg.Pool({ connectionString, max: 2 });
  const appliedNow: string[] = [];

  try {
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS app`);
      await client.query(`
        CREATE TABLE IF NOT EXISTS app.schema_migrations (
          version text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
      const existing = await client.query<{ version: string }>(
        `SELECT version FROM app.schema_migrations`,
      );
      const alreadyApplied = new Set(existing.rows.map((r) => r.version));

      for (const file of files) {
        if (alreadyApplied.has(file)) continue;
        const sql = await readFile(path.join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(`INSERT INTO app.schema_migrations (version) VALUES ($1)`, [file]);
          await client.query('COMMIT');
          appliedNow.push(file);
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  return appliedNow;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL_OWNER (or DATABASE_URL) is required');
    process.exit(1);
  }
  const applied = await runMigrations(url);
  console.log('Migrations applied:', applied.length ? applied.join(', ') : 'up to date');
}
