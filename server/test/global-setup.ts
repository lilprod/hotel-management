import type { TestProject } from 'vitest/node';
import { startTestPostgres } from '../../database/test/pg.js';
import { startTestRedis } from './helpers/redis-server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    infra: { adminUrl: string; appUrl: string; redisUrl: string };
  }
}

/** One migrated PostgreSQL 16 cluster and one redis-server per `vitest run`. */
export default async function setup(project: TestProject) {
  const [pg, redis] = await Promise.all([
    startTestPostgres({ database: 'hm_server_test' }),
    startTestRedis(),
  ]);
  // Uploaded files are served while their antivirus scan is PENDING (tests run no worker);
  // test/security-files.test.ts switches this platform setting off to exercise the gate.
  await pg.psql(
    `INSERT INTO platform_settings (id, key, value, updated_at) VALUES (gen_random_uuid(), 'files.allow_pending_downloads', 'true', now()) ON CONFLICT (key) DO NOTHING`,
  );
  project.provide('infra', { adminUrl: pg.adminUrl, appUrl: pg.appUrl, redisUrl: redis.url });
  return async () => {
    await Promise.allSettled([pg.stop(), redis.stop()]);
  };
}
