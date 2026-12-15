import type pg from 'pg';

export interface FileObjectRow {
  id: string;
  tenantId: string;
  storageBackend: 'FS' | 'S3';
  storageKey: string;
  contentType: string;
  byteSize: number;
  sha256: Buffer;
  entityType: string;
  entityId: string;
  purpose: string;
  uploadedAt: Date;
}

export async function insertFileObject(
  client: pg.PoolClient,
  input: {
    id: string;
    tenantId: string;
    storageBackend: 'FS' | 'S3';
    storageKey: string;
    contentType: string;
    byteSize: number;
    sha256: Buffer;
    entityType: string;
    entityId: string;
    purpose: string;
    uploadedBy: string | null;
  },
): Promise<FileObjectRow> {
  const res = await client.query<{
    id: string;
    tenant_id: string;
    storage_backend: 'FS' | 'S3';
    storage_key: string;
    content_type: string;
    byte_size: string;
    sha256: Buffer;
    entity_type: string;
    entity_id: string;
    purpose: string;
    uploaded_at: Date;
  }>(
    `INSERT INTO file_object (
       id, tenant_id, storage_backend, storage_key, content_type,
       byte_size, sha256, entity_type, entity_id, purpose, uploaded_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, tenant_id, storage_backend, storage_key, content_type,
               byte_size::text, sha256, entity_type, entity_id, purpose, uploaded_at`,
    [
      input.id,
      input.tenantId,
      input.storageBackend,
      input.storageKey,
      input.contentType,
      input.byteSize,
      input.sha256,
      input.entityType,
      input.entityId,
      input.purpose,
      input.uploadedBy,
    ],
  );
  const r = res.rows[0]!;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    storageBackend: r.storage_backend,
    storageKey: r.storage_key,
    contentType: r.content_type,
    byteSize: Number(r.byte_size),
    sha256: r.sha256,
    entityType: r.entity_type,
    entityId: r.entity_id,
    purpose: r.purpose,
    uploadedAt: r.uploaded_at,
  };
}

export async function findActiveFileById(
  client: pg.PoolClient,
  id: string,
): Promise<FileObjectRow | null> {
  const res = await client.query<{
    id: string;
    tenant_id: string;
    storage_backend: 'FS' | 'S3';
    storage_key: string;
    content_type: string;
    byte_size: string;
    sha256: Buffer;
    entity_type: string;
    entity_id: string;
    purpose: string;
    uploaded_at: Date;
  }>(
    `SELECT id, tenant_id, storage_backend, storage_key, content_type,
            byte_size::text, sha256, entity_type, entity_id, purpose, uploaded_at
       FROM file_object
      WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    storageBackend: r.storage_backend,
    storageKey: r.storage_key,
    contentType: r.content_type,
    byteSize: Number(r.byte_size),
    sha256: r.sha256,
    entityType: r.entity_type,
    entityId: r.entity_id,
    purpose: r.purpose,
    uploadedAt: r.uploaded_at,
  };
}
