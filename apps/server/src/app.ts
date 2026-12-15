import { existsSync } from 'node:fs';
import path from 'node:path';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import {
  AppError,
  generateUuidV7,
  sha256Buffer,
  type StorageAdapter,
  type TenantContext,
} from '@aster/core';
import type { DbPools } from '@aster/db';
import { FilesService } from '@aster/mod-files/service';
import { registerFilesRoutes } from '@aster/mod-files/routes';
import { IdentityService } from '@aster/mod-identity/service';
import { getSessionCookieName, registerIdentityRoutes } from '@aster/mod-identity/routes';
import { TenancyService } from '@aster/mod-tenancy/service';
import { registerTenancyRoutes } from '@aster/mod-tenancy/routes';
import type { ServerConfig } from './config.js';
import {
  lookupIdempotentResponse,
  storeIdempotentResponse,
  verifyCsrfOrigin,
} from './plugins/security.js';

export interface AppDependencies {
  config: ServerConfig;
  pools: DbPools;
  storage: StorageAdapter;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function extractSubdomainSlug(hostHeader: string | undefined, deploymentMode: 'onprem' | 'saas'): string | undefined {
  if (deploymentMode === 'onprem' || !hostHeader) return undefined;
  const hostname = hostHeader.split(':')[0] ?? '';
  const parts = hostname.split('.');
  return parts.length >= 3 ? parts[0] : undefined;
}

export async function buildServer(deps: AppDependencies): Promise<FastifyInstance> {
  const { config, pools, storage } = deps;
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.cookie', 'req.headers.authorization'],
    },
    genReqId: () => generateUuidV7(),
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'same-origin' },
  });

  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
  });

  await app.register(multipart, {
    limits: {
      fileSize: 15_728_640,
      files: 1,
    },
  });

  const identityService = new IdentityService(pools.authPool, {
    masterKeyBase64: config.ASTER_MASTER_KEY,
    masterKeyId: config.ASTER_MASTER_KEY_ID,
  });

  const tenancyService = new TenancyService(pools.appPool, {
    masterKeyBase64: config.ASTER_MASTER_KEY,
    masterKeyId: config.ASTER_MASTER_KEY_ID,
    ...(config.ASTER_LICENSE_PUBLIC_KEY
      ? { licensePublicKeyBase64: config.ASTER_LICENSE_PUBLIC_KEY }
      : {}),
  });

  const filesService = new FilesService(pools.appPool, storage);
  const cookieName = getSessionCookieName(config.COOKIE_SECURE);

  const resolveContext = async (req: FastifyRequest): Promise<TenantContext | null> => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cookieName];
    if (!token) return null;
    const expectedSlug = extractSubdomainSlug(req.headers.host, config.DEPLOYMENT_MODE);
    const ctx = await identityService.resolveSession(token, expectedSlug);
    if (!ctx) return null;
    ctx.ip = req.ip;
    ctx.requestId = req.id;
    return ctx;
  };

  app.addHook('onRequest', async (req) => {
    verifyCsrfOrigin(req, config.APP_ORIGIN, config.DEPLOYMENT_MODE);
  });

  // Idempotency-Key enforcement for authenticated mutations (when key header is supplied)
  app.addHook('preHandler', async (req, reply) => {
    const idempKey = req.headers['idempotency-key'];
    if (typeof idempKey !== 'string' || !idempKey) return;
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') return;

    const ctx = await resolveContext(req);
    if (!ctx) return;

    const requestHash = sha256Buffer(
      JSON.stringify({ method: req.method, path: req.url, body: req.body ?? null }),
    );
    const cached = await lookupIdempotentResponse({
      appPool: pools.appPool,
      ctx,
      key: idempKey,
      requestHash,
    });

    if (cached) {
      reply.header('X-Idempotent-Replay', 'true');
      reply.code(cached.statusCode).send(cached.body);
      return reply;
    }

    (req as FastifyRequest & { _idempMeta?: { ctx: TenantContext; key: string; hash: Buffer } })._idempMeta =
      { ctx, key: idempKey, hash: requestHash };
  });

  app.addHook('onSend', async (req, reply, payload) => {
    const meta = (
      req as FastifyRequest & { _idempMeta?: { ctx: TenantContext; key: string; hash: Buffer } }
    )._idempMeta;
    if (!meta || reply.statusCode >= 500) return payload;
    let parsed: unknown = null;
    if (typeof payload === 'string') {
      try {
        parsed = JSON.parse(payload);
      } catch {
        parsed = { raw: payload };
      }
    }
    await storeIdempotentResponse({
      appPool: pools.appPool,
      ctx: meta.ctx,
      key: meta.key,
      method: req.method,
      path: req.url,
      requestHash: meta.hash,
      statusCode: reply.statusCode,
      response: parsed,
    });
    return payload;
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request payload',
          details: { issues: err.issues },
        },
      });
    }
    app.log.error(err);
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });

  app.get('/healthz', async () => ({ status: 'ok', mode: config.DEPLOYMENT_MODE }));

  app.get('/readyz', async (_req, reply) => {
    const [dbOk, storageOk] = await Promise.all([
      pools.appPool
        .query('SELECT 1')
        .then(() => true)
        .catch(() => false),
      storage.healthCheck(),
    ]);
    const ready = dbOk && storageOk;
    reply.code(ready ? 200 : 503);
    return { status: ready ? 'ready' : 'degraded', db: dbOk, storage: storageOk };
  });

  await registerIdentityRoutes(app, {
    identityService,
    cookieSecure: config.COOKIE_SECURE,
    resolveContext,
  });
  await registerTenancyRoutes(app, { tenancyService, resolveContext });
  await registerFilesRoutes(app, { filesService, resolveContext });

  if (config.WEB_DIST_DIR && existsSync(config.WEB_DIST_DIR)) {
    const distRoot = path.resolve(config.WEB_DIST_DIR);
    await app.register(fastifyStatic, { root: distRoot });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
