import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UnauthorizedError, type TenantContext } from '@aster/core';
import type { IdentityService } from './service.js';

export interface IdentityRouteOptions {
  identityService: IdentityService;
  cookieSecure: boolean;
  resolveContext(req: FastifyRequest): Promise<TenantContext | null>;
}

export function getSessionCookieName(cookieSecure: boolean): string {
  return cookieSecure ? '__Host-aster_sid' : 'aster_sid';
}

function setSessionCookie(
  reply: FastifyReply,
  token: string,
  cookieSecure: boolean,
): void {
  const name = getSessionCookieName(cookieSecure);
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${12 * 3600}`,
  ];
  if (cookieSecure) {
    parts.push('Secure');
  }
  reply.header('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(reply: FastifyReply, cookieSecure: boolean): void {
  const name = getSessionCookieName(cookieSecure);
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (cookieSecure) {
    parts.push('Secure');
  }
  reply.header('Set-Cookie', parts.join('; '));
}

const loginBodySchema = z.object({
  identifier: z.string().min(3).max(200),
  password: z.string().min(1).max(128),
  tenantSlug: z.string().optional(),
});

const mfaVerifySchema = z.object({
  userId: z.string().uuid(),
  challengeToken: z.string().min(10),
  code: z.string().min(6).max(16),
  tenantSlug: z.string().optional(),
});

const totpConfirmSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});

const stepUpSchema = z.object({
  totpCode: z.string().regex(/^\d{6}$/).optional(),
  password: z.string().min(1).max(128).optional(),
});

export async function registerIdentityRoutes(
  app: FastifyInstance,
  opts: IdentityRouteOptions,
): Promise<void> {
  const { identityService, cookieSecure, resolveContext } = opts;

  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = loginBodySchema.parse(req.body);
    const result = await identityService.loginWithPassword({
      identifier: body.identifier,
      password: body.password,
      ...(body.tenantSlug ? { tenantSlug: body.tenantSlug } : {}),
      ip: req.ip,
      ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}),
    });

    if (result.status === 'AUTHENTICATED') {
      setSessionCookie(reply, result.sessionToken, cookieSecure);
      return { status: 'AUTHENTICATED', user: result.user };
    }
    return {
      status: 'MFA_REQUIRED',
      challengeToken: result.challengeToken,
      userId: result.userId,
      totpConfigured: result.totpConfigured,
    };
  });

  app.post('/api/v1/auth/mfa/verify', async (req, reply) => {
    const body = mfaVerifySchema.parse(req.body);
    const result = await identityService.verifyMfaChallenge({
      userId: body.userId,
      challengeToken: body.challengeToken,
      code: body.code,
      ...(body.tenantSlug ? { tenantSlug: body.tenantSlug } : {}),
      ip: req.ip,
      ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}),
    });
    setSessionCookie(reply, result.sessionToken, cookieSecure);
    return { status: 'AUTHENTICATED', user: result.user };
  });

  app.post('/api/v1/auth/mfa/setup', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx?.userId) throw new UnauthorizedError();
    return identityService.setupTotp(ctx.userId);
  });

  app.post('/api/v1/auth/mfa/confirm', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx?.userId) throw new UnauthorizedError();
    const body = totpConfirmSchema.parse(req.body);
    return identityService.confirmTotp(ctx.userId, body.code);
  });

  app.post('/api/v1/auth/step-up', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx?.userId || !ctx.sessionId) throw new UnauthorizedError();
    const body = stepUpSchema.parse(req.body);
    return identityService.stepUp({
      sessionId: ctx.sessionId,
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      ...(body.totpCode ? { totpCode: body.totpCode } : {}),
      ...(body.password ? { password: body.password } : {}),
      ip: req.ip,
    });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const ctx = await resolveContext(req);
    if (ctx?.sessionId) {
      await identityService.logout(ctx.sessionId, ctx.tenantId, ctx.userId);
    }
    clearSessionCookie(reply, cookieSecure);
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req) => {
    const ctx = await resolveContext(req);
    if (!ctx) throw new UnauthorizedError();
    return {
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      actorType: ctx.actorType,
      roles: ctx.roles,
      strongAuthAt: ctx.strongAuthAt ?? null,
    };
  });
}
