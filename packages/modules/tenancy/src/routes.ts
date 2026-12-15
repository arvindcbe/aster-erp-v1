import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { e164PhoneSchema, roleSchema, UnauthorizedError, type TenantContext } from '@aster/core';
import type { TenancyService } from './service.js';

export interface TenancyRouteOptions {
  tenancyService: TenancyService;
  resolveContext(req: FastifyRequest): Promise<TenantContext | null>;
}

const inviteSchema = z
  .object({
    email: z.string().email().optional(),
    phone: e164PhoneSchema.optional(),
    roles: z.array(roleSchema).min(1),
  })
  .refine((v) => Boolean(v.email || v.phone), 'Either email or phone is required');

const updateMembershipSchema = z.object({
  roles: z.array(roleSchema).min(1),
  status: z.enum(['ACTIVE', 'SUSPENDED']),
  version: z.number().int().positive(),
});

const integrationSchema = z.object({
  id: z.string().uuid().optional(),
  kind: z.enum(['PAYMENT', 'MESSAGING', 'STORAGE', 'ACCOUNTING']),
  provider: z.string().min(2).max(50),
  displayName: z.string().min(2).max(80),
  config: z.record(z.unknown()).default({}),
  secrets: z.record(z.string()).optional(),
  isDefault: z.boolean().default(false),
  status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE'),
  version: z.number().int().positive().optional(),
});

export async function registerTenancyRoutes(
  app: FastifyInstance,
  opts: TenancyRouteOptions,
): Promise<void> {
  const { tenancyService, resolveContext } = opts;

  app.get('/api/v1/tenancy/workspace', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    return tenancyService.getWorkspace(ctx);
  });

  app.get('/api/v1/tenancy/license', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    return tenancyService.getLicenseStatus(ctx);
  });

  app.get('/api/v1/tenancy/staff', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    return tenancyService.listStaff(ctx);
  });

  app.post('/api/v1/tenancy/invitations', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    const body = inviteSchema.parse(req.body);
    return tenancyService.inviteStaff(ctx, {
      ...(body.email ? { email: body.email } : {}),
      ...(body.phone ? { phone: body.phone } : {}),
      roles: body.roles,
    });
  });

  app.patch('/api/v1/tenancy/memberships/:id', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = updateMembershipSchema.parse(req.body);
    return tenancyService.updateStaffMembership(ctx, {
      membershipId: params.id,
      roles: body.roles,
      status: body.status,
      expectedVersion: body.version,
    });
  });

  app.get('/api/v1/tenancy/integrations', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    return tenancyService.listIntegrations(ctx);
  });

  app.post('/api/v1/tenancy/integrations', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    const body = integrationSchema.parse(req.body);
    return tenancyService.saveIntegration(ctx, {
      ...(body.id ? { id: body.id } : {}),
      kind: body.kind,
      provider: body.provider,
      displayName: body.displayName,
      config: body.config,
      ...(body.secrets ? { secrets: body.secrets } : {}),
      isDefault: body.isDefault,
      status: body.status,
      ...(body.version !== undefined ? { expectedVersion: body.version } : {}),
    });
  });
}
