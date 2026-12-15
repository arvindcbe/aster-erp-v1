import { createDbPools, runMigrations, seedDefaultTenant } from '@aster/db';
import { IdentityService } from '@aster/mod-identity/service';

const [, , command, ...args] = process.argv;

function getArg(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const ownerUrl = process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL;
  const authUrl = process.env.DATABASE_URL_AUTH ?? ownerUrl;
  const appUrl = process.env.DATABASE_URL_APP ?? ownerUrl;

  switch (command) {
    case 'migrate': {
      if (!ownerUrl) throw new Error('DATABASE_URL_OWNER is required');
      const applied = await runMigrations(ownerUrl);
      console.log('Migrations applied:', applied.length ? applied.join(', ') : 'up to date');
      break;
    }
    case 'seed': {
      if (!ownerUrl) throw new Error('DATABASE_URL_OWNER is required');
      const res = await seedDefaultTenant(ownerUrl);
      console.log('Seeded tenant:', res);
      break;
    }
    case 'bootstrap-owner': {
      if (!ownerUrl || !authUrl || !appUrl) {
        throw new Error('DATABASE_URL_OWNER, DATABASE_URL_AUTH, DATABASE_URL_APP are required');
      }
      const email = getArg('--email') ?? 'owner@aster.local';
      const password = getArg('--password');
      const displayName = getArg('--name') ?? 'Factory Owner';
      if (!password) throw new Error('--password is required');

      const { tenantId } = await seedDefaultTenant(ownerUrl);
      const pools = createDbPools({ appUrl, authUrl, ownerUrl });
      try {
        const identity = new IdentityService(pools.authPool, {
          masterKeyBase64: process.env.ASTER_MASTER_KEY ?? Buffer.alloc(32, 1).toString('base64'),
          masterKeyId: process.env.ASTER_MASTER_KEY_ID ?? 'v1',
        });
        const owner = await identity.bootstrapOwner({
          tenantId,
          displayName,
          email,
          password,
        });
        console.log('Owner bootstrapped:', {
          userId: owner.userId,
          totpSecretBase32: owner.totpSecretBase32,
          recoveryCodes: owner.recoveryCodes,
        });
      } finally {
        await pools.close();
      }
      break;
    }
    default: {
      console.log('Usage: aster-ctl <migrate|seed|bootstrap-owner --email ... --password ...>');
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
