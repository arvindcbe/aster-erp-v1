import { randomInt } from 'node:crypto';
import type pg from 'pg';
import {
  decryptSecret,
  encryptSecret,
  ForbiddenError,
  generateOpaqueToken,
  hasPermission,
  requiresMfa,
  sha256Buffer,
  sha256Hex,
  StepUpRequiredError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
  type Permission,
  type Role,
  type TenantContext,
} from '@aster/core';
import { recordAudit, withAuthTx } from '@aster/db';
import * as repo from './repo/identity.repo.js';
import { hashPassword, verifyPassword } from './rules/password.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from './rules/totp.js';

export interface IdentityConfig {
  masterKeyBase64: string;
  masterKeyId: string;
  issuerName?: string;
}

export type LoginResult =
  | {
      status: 'AUTHENTICATED';
      sessionToken: string;
      sessionId: string;
      user: { id: string; displayName: string; roles: Role[]; tenantId: string; tenantSlug: string };
    }
  | {
      status: 'MFA_REQUIRED';
      challengeToken: string;
      userId: string;
      totpConfigured: boolean;
    };

const STEP_UP_WINDOW_MS = 10 * 60_000;

export function requirePermission(ctx: TenantContext, permission: Permission): void {
  if (!hasPermission(ctx.roles, permission)) {
    throw new ForbiddenError(`Missing required permission: ${permission}`);
  }
}

export function requireStepUp(ctx: TenantContext): void {
  if (!ctx.strongAuthAt) {
    throw new StepUpRequiredError();
  }
  const ageMs = Date.now() - ctx.strongAuthAt.getTime();
  if (ageMs > STEP_UP_WINDOW_MS) {
    throw new StepUpRequiredError('Step-up authentication expired; please verify MFA again');
  }
}

export class IdentityService {
  private readonly issuer: string;

  constructor(
    private readonly authPool: pg.Pool,
    private readonly config: IdentityConfig,
  ) {
    this.issuer = config.issuerName ?? 'Aster ERP';
  }

  async loginWithPassword(input: {
    identifier: string;
    password: string;
    tenantSlug?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<LoginResult> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const user = await repo.findUserByIdentifier(client, input.identifier);
      if (!user || user.status !== 'ACTIVE') {
        throw new UnauthorizedError('Invalid credentials');
      }
      if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
        throw new TooManyRequestsError('Account temporarily locked due to failed login attempts');
      }

      const valid = await verifyPassword(user.passwordHash, input.password);
      if (!valid) {
        const lock = await repo.recordFailedLoginAttempt(client, user.id);
        if (lock.lockedUntil) {
          await recordAudit(client, {
            tenantId: null,
            actorType: 'STAFF',
            actorUserId: user.id,
            action: 'USER_LOCKED_OUT',
            entityType: 'app_user',
            entityId: user.id,
            ip: input.ip ?? null,
          });
        }
        throw new UnauthorizedError('Invalid credentials');
      }

      await repo.resetFailedLoginAttempts(client, user.id);

      const memberships = await repo.findActiveMemberships(client, user.id);
      const selected = input.tenantSlug
        ? memberships.find((m) => m.tenantSlug === input.tenantSlug)
        : memberships[0];

      if (!selected || selected.tenantStatus === 'SUSPENDED' || selected.tenantStatus === 'CLOSED') {
        throw new ForbiddenError('No active membership for this workspace');
      }

      const totp = await repo.getUserTotp(client, user.id);
      const needsMfa = requiresMfa(selected.roles) || Boolean(totp?.confirmedAt);

      if (needsMfa) {
        const challengeToken = generateOpaqueToken(24);
        await repo.insertVerificationCode(client, {
          tenantId: selected.tenantId,
          purpose: 'STEP_UP',
          destination: `mfa:${user.id}`,
          codeHash: sha256Hex(challengeToken),
          relatedId: user.id,
          ttlMinutes: 5,
          ...(input.ip ? { ip: input.ip } : {}),
        });
        return {
          status: 'MFA_REQUIRED',
          challengeToken,
          userId: user.id,
          totpConfigured: Boolean(totp?.confirmedAt),
        };
      }

      const sessionToken = generateOpaqueToken(32);
      const session = await repo.createStaffSession(client, {
        tokenHash: sha256Buffer(sessionToken),
        userId: user.id,
        tenantId: selected.tenantId,
        authMethod: 'PASSWORD',
        strongAuthAt: null,
        ...(input.ip ? { ip: input.ip } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
      });

      await recordAudit(client, {
        tenantId: selected.tenantId,
        actorType: 'STAFF',
        actorUserId: user.id,
        sessionId: session.id,
        action: 'USER_LOGIN',
        entityType: 'session',
        entityId: session.id,
        ip: input.ip ?? null,
      });

      return {
        status: 'AUTHENTICATED',
        sessionToken,
        sessionId: session.id,
        user: {
          id: user.id,
          displayName: user.displayName,
          roles: selected.roles,
          tenantId: selected.tenantId,
          tenantSlug: selected.tenantSlug,
        },
      };
    });
  }

  async verifyMfaChallenge(input: {
    userId: string;
    challengeToken: string;
    code: string;
    tenantSlug?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<Extract<LoginResult, { status: 'AUTHENTICATED' }>> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const challenge = await repo.verifyAndConsumeCode(client, {
        destination: `mfa:${input.userId}`,
        purpose: 'STEP_UP',
        codeHash: sha256Hex(input.challengeToken),
      });
      if (!challenge.matched || challenge.relatedId !== input.userId) {
        throw new UnauthorizedError('Invalid or expired MFA challenge');
      }

      const totp = await repo.getUserTotp(client, input.userId);
      if (!totp || !totp.confirmedAt) {
        throw new ForbiddenError('TOTP MFA must be enrolled before login');
      }

      const secret = decryptSecret(totp.secretEnc, this.config.masterKeyBase64);
      const totpResult = verifyTotpCode(secret, input.code, totp.lastUsedStep);
      if (totpResult.valid && totpResult.matchedStep !== undefined) {
        await repo.markTotpConfirmed(client, input.userId, totpResult.matchedStep);
      } else {
        const usedRecovery = await repo.consumeRecoveryCode(
          client,
          input.userId,
          sha256Hex(input.code.trim().toUpperCase()),
        );
        if (!usedRecovery) {
          throw new UnauthorizedError('Invalid TOTP or recovery code');
        }
      }

      const memberships = await repo.findActiveMemberships(client, input.userId);
      const selected = input.tenantSlug
        ? memberships.find((m) => m.tenantSlug === input.tenantSlug)
        : memberships.find((m) => m.tenantId === challenge.tenantId) ?? memberships[0];
      if (!selected) {
        throw new ForbiddenError('No active tenant membership');
      }

      const userRes = await client.query<{ display_name: string }>(
        `SELECT display_name FROM app_user WHERE id = $1`,
        [input.userId],
      );

      const sessionToken = generateOpaqueToken(32);
      const session = await repo.createStaffSession(client, {
        tokenHash: sha256Buffer(sessionToken),
        userId: input.userId,
        tenantId: selected.tenantId,
        authMethod: 'PASSWORD_TOTP',
        strongAuthAt: new Date(),
        ...(input.ip ? { ip: input.ip } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
      });

      await recordAudit(client, {
        tenantId: selected.tenantId,
        actorType: 'STAFF',
        actorUserId: input.userId,
        sessionId: session.id,
        action: 'USER_LOGIN_MFA',
        entityType: 'session',
        entityId: session.id,
        ip: input.ip ?? null,
      });

      return {
        status: 'AUTHENTICATED',
        sessionToken,
        sessionId: session.id,
        user: {
          id: input.userId,
          displayName: userRes.rows[0]!.display_name,
          roles: selected.roles,
          tenantId: selected.tenantId,
          tenantSlug: selected.tenantSlug,
        },
      };
    });
  }

  async setupTotp(userId: string): Promise<{
    secretBase32: string;
    otpauthUri: string;
  }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const userRes = await client.query<{ email: string | null; phone: string | null }>(
        `SELECT email::text, phone FROM app_user WHERE id = $1`,
        [userId],
      );
      const user = userRes.rows[0];
      if (!user) throw new UnauthorizedError('User not found');

      const secretBase32 = generateTotpSecret();
      const { secretEnc, secretKeyId } = encryptSecret(
        secretBase32,
        this.config.masterKeyBase64,
        this.config.masterKeyId,
      );
      await repo.upsertTotpSecret(client, userId, secretEnc, secretKeyId);

      const accountName = user.email ?? user.phone ?? userId;
      return {
        secretBase32,
        otpauthUri: buildOtpAuthUri({
          issuer: this.issuer,
          accountName,
          secretBase32,
        }),
      };
    });
  }

  async confirmTotp(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const totp = await repo.getUserTotp(client, userId);
      if (!totp) throw new ValidationError('TOTP setup has not been started');

      const secret = decryptSecret(totp.secretEnc, this.config.masterKeyBase64);
      const result = verifyTotpCode(secret, code, totp.lastUsedStep);
      if (!result.valid || result.matchedStep === undefined) {
        throw new ValidationError('Invalid TOTP verification code');
      }

      await repo.markTotpConfirmed(client, userId, result.matchedStep);
      const recoveryCodes = generateRecoveryCodes(8);
      await repo.replaceRecoveryCodes(
        client,
        userId,
        recoveryCodes.map((c) => sha256Hex(c)),
      );

      return { recoveryCodes };
    });
  }

  async stepUp(input: {
    sessionId: string;
    userId: string;
    tenantId: string;
    totpCode?: string;
    password?: string;
    ip?: string;
  }): Promise<{ strongAuthAt: Date }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const totp = await repo.getUserTotp(client, input.userId);
      if (totp?.confirmedAt) {
        if (!input.totpCode) {
          throw new ValidationError('TOTP code is required for step-up authentication');
        }
        const secret = decryptSecret(totp.secretEnc, this.config.masterKeyBase64);
        const res = verifyTotpCode(secret, input.totpCode, totp.lastUsedStep);
        if (!res.valid || res.matchedStep === undefined) {
          throw new UnauthorizedError('Invalid TOTP code');
        }
        await repo.markTotpConfirmed(client, input.userId, res.matchedStep);
      } else {
        if (!input.password) {
          throw new ValidationError('Password is required for step-up authentication');
        }
        const cred = await client.query<{ password_hash: string }>(
          `SELECT password_hash FROM user_credential WHERE user_id = $1`,
          [input.userId],
        );
        const ok = cred.rows[0] ? await verifyPassword(cred.rows[0].password_hash, input.password) : false;
        if (!ok) {
          throw new UnauthorizedError('Invalid password');
        }
      }

      const strongAuthAt = await repo.updateSessionStrongAuth(client, input.sessionId);
      await recordAudit(client, {
        tenantId: input.tenantId,
        actorType: 'STAFF',
        actorUserId: input.userId,
        sessionId: input.sessionId,
        action: 'SESSION_STEP_UP',
        entityType: 'session',
        entityId: input.sessionId,
        ip: input.ip ?? null,
      });
      return { strongAuthAt };
    });
  }

  async resolveSession(rawToken: string, expectedTenantSlug?: string): Promise<TenantContext | null> {
    if (!rawToken) return null;
    return withAuthTx(this.authPool, async (_tx, client) => {
      const row = await repo.findAndTouchSession(client, sha256Buffer(rawToken));
      if (!row) return null;
      if (expectedTenantSlug && row.tenantSlug !== expectedTenantSlug) {
        return null;
      }
      return {
        tenantId: row.tenantId,
        ...(row.userId ? { userId: row.userId } : {}),
        sessionId: row.sessionId,
        actorType: row.actorType,
        roles: row.roles,
        strongAuthAt: row.strongAuthAt,
        requestId: '',
      };
    });
  }

  async logout(sessionId: string, tenantId?: string, userId?: string): Promise<void> {
    await withAuthTx(this.authPool, async (_tx, client) => {
      await repo.revokeSessionById(client, sessionId, 'USER_LOGOUT');
      if (tenantId) {
        await recordAudit(client, {
          tenantId,
          actorType: 'STAFF',
          actorUserId: userId ?? null,
          sessionId,
          action: 'USER_LOGOUT',
          entityType: 'session',
          entityId: sessionId,
        });
      }
    });
  }

  async sendOtp(input: {
    tenantId: string | null;
    purpose: 'PORTAL_LOGIN' | 'PHONE_VERIFY' | 'EMAIL_VERIFY' | 'PASSWORD_RESET' | 'PICKUP' | 'STEP_UP';
    destination: string;
    relatedId?: string;
    ip?: string;
  }): Promise<{ codeForDevOrTestOnly: string; expiresInMinutes: number }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const counts = await repo.countRecentVerificationCodes(
        client,
        input.destination,
        input.purpose,
      );
      if (counts.last15Min >= 3 || counts.last24Hours >= 10) {
        throw new TooManyRequestsError('OTP send limit reached; try again later');
      }
      const otp = randomInt(0, 1_000_000).toString().padStart(6, '0');
      await repo.insertVerificationCode(client, {
        tenantId: input.tenantId,
        purpose: input.purpose,
        destination: input.destination,
        codeHash: sha256Hex(otp),
        ...(input.relatedId ? { relatedId: input.relatedId } : {}),
        ttlMinutes: 5,
        ...(input.ip ? { ip: input.ip } : {}),
      });
      return { codeForDevOrTestOnly: otp, expiresInMinutes: 5 };
    });
  }

  async verifyOtp(input: {
    destination: string;
    purpose: 'PORTAL_LOGIN' | 'PHONE_VERIFY' | 'EMAIL_VERIFY' | 'PASSWORD_RESET' | 'PICKUP' | 'STEP_UP';
    code: string;
  }): Promise<{ matched: boolean; relatedId: string | null; tenantId: string | null }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      return repo.verifyAndConsumeCode(client, {
        destination: input.destination,
        purpose: input.purpose,
        codeHash: sha256Hex(input.code),
      });
    });
  }

  /**
   * Bootstraps an initial OWNER account (used by aster-ctl bootstrap-owner & tests).
   */
  async bootstrapOwner(input: {
    tenantId: string;
    displayName: string;
    email: string;
    phone?: string;
    password: string;
  }): Promise<{ userId: string; totpSecretBase32: string; recoveryCodes: string[] }> {
    return withAuthTx(this.authPool, async (_tx, client) => {
      const pwdHash = await hashPassword(input.password);
      const userRes = await client.query<{ id: string }>(
        `INSERT INTO app_user (display_name, email, phone, email_verified_at)
         VALUES ($1, $2, $3, now())
         RETURNING id`,
        [input.displayName, input.email, input.phone ?? null],
      );
      const userId = userRes.rows[0]!.id;

      await client.query(
        `INSERT INTO user_credential (user_id, password_hash) VALUES ($1, $2)`,
        [userId, pwdHash],
      );
      await client.query(
        `INSERT INTO membership (tenant_id, user_id, roles, status)
         VALUES ($1, $2, ARRAY['OWNER'], 'ACTIVE')`,
        [input.tenantId, userId],
      );

      const totpSecretBase32 = generateTotpSecret();
      const { secretEnc, secretKeyId } = encryptSecret(
        totpSecretBase32,
        this.config.masterKeyBase64,
        this.config.masterKeyId,
      );
      await client.query(
        `INSERT INTO user_mfa_totp (user_id, secret_enc, secret_key_id, confirmed_at)
         VALUES ($1, $2, $3, now())`,
        [userId, secretEnc, secretKeyId],
      );

      const recoveryCodes = generateRecoveryCodes(8);
      await repo.replaceRecoveryCodes(
        client,
        userId,
        recoveryCodes.map((c) => sha256Hex(c)),
      );

      await recordAudit(client, {
        tenantId: input.tenantId,
        actorType: 'SYSTEM',
        actorUserId: userId,
        action: 'OWNER_BOOTSTRAPPED',
        entityType: 'app_user',
        entityId: userId,
        afterData: { email: input.email },
      });

      return { userId, totpSecretBase32, recoveryCodes };
    });
  }
}
