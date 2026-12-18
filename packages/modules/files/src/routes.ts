import '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UnauthorizedError, ValidationError, type TenantContext } from '@aster/core';
import type { FilesService } from './service.js';

export interface FilesRouteOptions {
  filesService: FilesService;
  resolveContext(req: FastifyRequest): Promise<TenantContext | null>;
}

const uploadQuerySchema = z.object({
  entityType: z.enum([
    'PRE_INWARD',
    'INWARD',
    'JOB',
    'BATCH',
    'INSPECTION',
    'DISPATCH',
    'INVOICE',
    'CERTIFICATE',
    'PAYMENT',
  ]),
  entityId: z.string().uuid(),
  purpose: z
    .enum([
      'PHOTO',
      'DC_SCAN',
      'DOCUMENT_PDF',
      'LABEL_PDF',
      'PAYMENT_PROOF',
      'CUSTOMER_ACK',
      'OTHER',
    ])
    .default('PHOTO'),
});

export async function registerFilesRoutes(
  app: FastifyInstance,
  opts: FilesRouteOptions,
): Promise<void> {
  const { filesService, resolveContext } = opts;

  app.post('/api/v1/files', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();

    const query = uploadQuerySchema.parse(req.query);
    const part = await req.file();
    if (!part) {
      throw new ValidationError('Multipart file field is required');
    }
    const rawBytes = await part.toBuffer();
    return filesService.uploadFile(ctx, {
      entityType: query.entityType,
      entityId: query.entityId,
      purpose: query.purpose,
      rawBytes,
    });
  });

  app.get('/api/v1/files/:id', async (req, reply) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const { meta, stream } = await filesService.getFileForDownload(ctx, params.id);
    reply.header('Content-Type', meta.contentType);
    reply.header('Content-Length', meta.byteSize);
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(stream);
  });
}
