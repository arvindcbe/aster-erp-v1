import { z } from 'zod';

const envSchema = z.object({
  DEPLOYMENT_MODE: z.enum(['onprem', 'saas']).default('onprem'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_ORIGIN: z.string().url().default('https://aster.example.in'),
  COOKIE_SECURE: z
    .string()
    .default('true')
    .transform((v) => v !== 'false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL_APP: z.string().min(1),
  DATABASE_URL_AUTH: z.string().min(1),
  DATABASE_URL_OWNER: z.string().optional(),
  ASTER_MASTER_KEY_ID: z.string().default('v1'),
  ASTER_MASTER_KEY: z.string().min(40),
  ASTER_LICENSE_PUBLIC_KEY: z.string().optional(),
  STORAGE_BACKEND: z.enum(['FS', 'S3']).default('FS'),
  STORAGE_FS_ROOT: z.string().default('/var/lib/aster/files'),
  WEB_DIST_DIR: z.string().optional(),
});

export type ServerConfig = z.infer<typeof envSchema>;

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return envSchema.parse(env);
}
