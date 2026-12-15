import type pg from 'pg';
import {
  ConflictError,
  encryptSecret,
  generateOpaqueToken,
  NotFoundError,
  sha256Buffer,
  verifyEd25519Signature,
  type Role,
  type TenantContext,
} from '@aster/core';
import { enqueueDomainEvent, recordAudit, withTenantTx } from '@aster/db';
import { requirePermission, requireStepUp } from '@aster/mod-identity/service';
import * as repo from './repo/tenancy.repo.js';

export interface TenancyConfig {
  masterKeyBase64: string;
  masterKeyId: string;
  licensePublicKeyBase64?: string;
}

export class TenancyService {
  constructor(
    private readonly appPool: pg.Pool,
    private readonly config: TenancyConfig,
  ) {}

  async getWorkspace(ctx: TenantContext) {
    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => {
        const tenant = await repo.getTenantSummary(client, ctx.tenantId);
        if (!tenant) throw new NotFoundError('Tenant not found');
        return tenant;
      },
    );
  }

  async listStaff(ctx: TenantContext) {
    requirePermission(ctx, 'tenant.users.manage');
    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => repo.listMemberships(client),
    );
  }

  async inviteStaff(
    ctx: TenantContext,
    input: { email?: string; phone?: string; roles: Role[] },
  ): Promise<{ id: string; inviteToken: string; expiresAt: Date }> {
    requirePermission(ctx, 'tenant.users.manage');
    requireStepUp(ctx);
    const inviteToken = generateOpaqueToken(24);
    const tokenHash = sha256Buffer(inviteToken);

    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => {
        const inv = await repo.insertInvitation(client, {
          tenantId: ctx.tenantId,
          ...(input.email ? { email: input.email } : {}),
          ...(input.phone ? { phone: input.phone } : {}),
          roles: input.roles,
          tokenHash,
          invitedBy: ctx.userId!,
        });

        await recordAudit(client, {
          tenantId: ctx.tenantId,
          actorType: ctx.actorType,
          actorUserId: ctx.userId ?? null,
          sessionId: ctx.sessionId ?? null,
          action: 'STAFF_INVITED',
          entityType: 'invitation',
          entityId: inv.id,
          afterData: { roles: input.roles, email: input.email ?? null, phone: input.phone ?? null },
          ip: ctx.ip ?? null,
          requestId: ctx.requestId,
        });

        await enqueueDomainEvent(client, {
          tenantId: ctx.tenantId,
          aggregateType: 'invitation',
          aggregateId: inv.id,
          eventType: 'tenancy.staff_invited',
          payload: { invitationId: inv.id, roles: input.roles },
        });

        return { id: inv.id, inviteToken, expiresAt: inv.expiresAt };
      },
    );
  }

  async updateStaffMembership(
    ctx: TenantContext,
    input: {
      membershipId: string;
      roles: Role[];
      status: 'ACTIVE' | 'SUSPENDED';
      expectedVersion: number;
    },
  ) {
    requirePermission(ctx, 'tenant.users.manage');
    requireStepUp(ctx);

    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => {
        const updated = await repo.updateMembershipRolesCas(client, input);
        if (!updated) {
          throw new ConflictError('Membership version conflict; reload and retry');
        }

        await recordAudit(client, {
          tenantId: ctx.tenantId,
          actorType: ctx.actorType,
          actorUserId: ctx.userId ?? null,
          sessionId: ctx.sessionId ?? null,
          action: 'MEMBERSHIP_UPDATED',
          entityType: 'membership',
          entityId: updated.id,
          afterData: { roles: updated.roles, status: updated.status, version: updated.version },
          ip: ctx.ip ?? null,
          requestId: ctx.requestId,
        });

        await enqueueDomainEvent(client, {
          tenantId: ctx.tenantId,
          aggregateType: 'membership',
          aggregateId: updated.id,
          eventType: 'tenancy.membership_updated',
          payload: { membershipId: updated.id, roles: updated.roles },
        });

        return updated;
      },
    );
  }

  async listIntegrations(ctx: TenantContext) {
    requirePermission(ctx, 'tenant.integrations.manage');
    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => repo.listIntegrations(client),
    );
  }

  async saveIntegration(
    ctx: TenantContext,
    input: {
      id?: string;
      kind: 'PAYMENT' | 'MESSAGING' | 'STORAGE' | 'ACCOUNTING';
      provider: string;
      displayName: string;
      config: Record<string, unknown>;
      secrets?: Record<string, string>;
      isDefault: boolean;
      status: 'ACTIVE' | 'DISABLED';
      expectedVersion?: number;
    },
  ) {
    requirePermission(ctx, 'tenant.integrations.manage');
    requireStepUp(ctx);

    const encrypted = input.secrets
      ? encryptSecret(
          JSON.stringify(input.secrets),
          this.config.masterKeyBase64,
          this.config.masterKeyId,
        )
      : null;

    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => {
        const saved = await repo.upsertIntegration(client, {
          ...(input.id ? { id: input.id } : {}),
          tenantId: ctx.tenantId,
          kind: input.kind,
          provider: input.provider,
          displayName: input.displayName,
          config: input.config,
          secretEnc: encrypted ? encrypted.secretEnc : null,
          secretKeyId: encrypted ? encrypted.secretKeyId : null,
          isDefault: input.isDefault,
          status: input.status,
          actorUserId: ctx.userId!,
          ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        });
        if (!saved) {
          throw new ConflictError('Integration version conflict; reload and retry');
        }

        await recordAudit(client, {
          tenantId: ctx.tenantId,
          actorType: ctx.actorType,
          actorUserId: ctx.userId ?? null,
          sessionId: ctx.sessionId ?? null,
          action: input.id ? 'INTEGRATION_UPDATED' : 'INTEGRATION_CREATED',
          entityType: 'tenant_integration',
          entityId: saved.id,
          afterData: {
            kind: input.kind,
            provider: input.provider,
            displayName: input.displayName,
            hasSecret: Boolean(encrypted),
            version: saved.version,
          },
          ip: ctx.ip ?? null,
          requestId: ctx.requestId,
        });

        await enqueueDomainEvent(client, {
          tenantId: ctx.tenantId,
          aggregateType: 'tenant_integration',
          aggregateId: saved.id,
          eventType: 'tenancy.integration_saved',
          payload: { integrationId: saved.id, kind: input.kind, provider: input.provider },
        });

        return saved;
      },
    );
  }

  async getLicenseStatus(ctx: TenantContext) {
    return withTenantTx(
      this.appPool,
      { tenantId: ctx.tenantId, ...(ctx.userId ? { userId: ctx.userId } : {}) },
      async (_tx, client) => {
        const lic = await repo.getLatestLicense(client);
        if (!lic) {
          return { installed: false, valid: true, readOnly: false, validTo: null };
        }
        const today = new Date().toISOString().slice(0, 10);
        const withinDates = today >= lic.valid_from && today <= lic.valid_to;
        const sigValid = this.config.licensePublicKeyBase64
          ? verifyEd25519Signature(
              Buffer.from(JSON.stringify(lic.payload), 'utf8'),
              lic.signature,
              this.config.licensePublicKeyBase64,
            )
          : true;

        return {
          installed: true,
          valid: withinDates && sigValid,
          readOnly: !withinDates || !sigValid,
          validFrom: lic.valid_from,
          validTo: lic.valid_to,
          payload: lic.payload,
        };
      },
    );
  }
}
