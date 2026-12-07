import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { closeServices, createServices } from './core/container.js';
import { MODULES } from './modules/index.js';
import { reencryptAll, syncSystemRoles } from './modules/security/index.js';

/**
 * Deployment commands (idempotent): `pnpm --filter @hm/server cli sync-roles` after
 * `prisma migrate deploy`, `pnpm --filter @hm/server cli reencrypt` after a data key rotation.
 */
export async function runCli(argv: string[]): Promise<number> {
  const cmd = argv[0];
  if (cmd !== 'reencrypt' && cmd !== 'sync-roles') {
    console.error('Usage: cli <reencrypt|sync-roles>');
    return 2;
  }
  const services = createServices(loadConfig(), { modules: MODULES });
  try {
    if (cmd === 'reencrypt') {
      const report = await reencryptAll(services);
      console.log(JSON.stringify(report, null, 2));
      return Object.keys(report.failed).length ? 1 : 0;
    }
    console.log(JSON.stringify(await syncSystemRoles(services), null, 2));
    return 0;
  } finally {
    await closeServices(services);
  }
}

const isEntry = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
}
