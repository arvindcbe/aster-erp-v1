import { createDbPools } from '@aster/db';
import { LocalFsStorageAdapter } from '@aster/plugin-storage-fs';
import { buildServer } from './app.js';
import { loadServerConfig } from './config.js';
import { startOutboxWorker } from './worker.js';

const config = loadServerConfig();
const pools = createDbPools({
  appUrl: config.DATABASE_URL_APP,
  authUrl: config.DATABASE_URL_AUTH,
  ...(config.DATABASE_URL_OWNER ? { ownerUrl: config.DATABASE_URL_OWNER } : {}),
});

const storage = new LocalFsStorageAdapter(config.STORAGE_FS_ROOT);
const app = await buildServer({ config, pools, storage });
const worker = await startOutboxWorker(config.DATABASE_URL_APP, pools.appPool, app.log);

const shutdown = async () => {
  await worker.stop();
  await app.close();
  await pools.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ host: config.HOST, port: config.PORT });
