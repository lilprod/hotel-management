/**
 * Idempotent seeds: platform catalog, Togo parameters and three demo tenants
 * (Hôtel 2 Février — PREMIUM, Jess Hôtel — MEDIUM, Hôtel Collines Vertes à Kpalimé — STANDARD).
 *
 * Run with the admin client (DATABASE_URL_ADMIN):
 *   pnpm --filter @hm/database db:seed
 *
 * Environment:
 *   SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD  platform Super Admin (skipped if missing)
 *   SEED_DEMO_PASSWORD                                owners of the demo tenants (skipped if missing)
 */
import { pathToFileURL } from 'node:url';
import { createAdminClient, type AdminClient } from '../src/index.js';
import { seedDemoJess } from './demo-jess.js';
import { seedDemoCrm } from './demo-crm.js';
import { seedDemoLoyalty } from './demo-loyalty.js';
import { seedDemoStock } from './demo-stock.js';
import { seedDemoSpa } from './demo-spa.js';
import { seedDemoHr } from './demo-hr.js';
import { seedDemoToday } from './demo-today.js';
import { seedDemoAnalytics } from './demo-analytics.js';
import { seedDemoMessaging } from './demo-messaging.js';
import { seedDemoAccounting } from './demo-accounting.js';
import { seedDemoImports } from './demo-imports.js';
import { seedDemoContact } from './demo-contact.js';
import { seedDemoPortal } from './demo-portal.js';
import { seedDemoReservations } from './demo-reservations.js';
import { seedDemoKpalime } from './demo-kpalime.js';
import { seedDemoLome } from './demo-lome.js';
import { seedPlatform } from './platform.js';
import { silentLog, type Logger } from './common.js';
import { seedTogo } from './togo.js';

export interface SeedOptions {
  superAdminEmail?: string;
  superAdminPassword?: string;
  demoPassword?: string;
  log?: Logger;
}

export interface SeedSummary {
  platform: Awaited<ReturnType<typeof seedPlatform>>;
  togo: Awaited<ReturnType<typeof seedTogo>>;
  lome: Awaited<ReturnType<typeof seedDemoLome>>;
  kpalime: Awaited<ReturnType<typeof seedDemoKpalime>>;
  jess: Awaited<ReturnType<typeof seedDemoJess>>;
  reservations: Awaited<ReturnType<typeof seedDemoReservations>>;
  crm: Awaited<ReturnType<typeof seedDemoCrm>>;
  loyalty: Awaited<ReturnType<typeof seedDemoLoyalty>>;
  stock: Awaited<ReturnType<typeof seedDemoStock>>;
  spa: Awaited<ReturnType<typeof seedDemoSpa>>;
  hr: Awaited<ReturnType<typeof seedDemoHr>>;
  portal: Awaited<ReturnType<typeof seedDemoPortal>>;
  today: Awaited<ReturnType<typeof seedDemoToday>>;
  analytics: Awaited<ReturnType<typeof seedDemoAnalytics>>;
  messaging: Awaited<ReturnType<typeof seedDemoMessaging>>;
  accounting: Awaited<ReturnType<typeof seedDemoAccounting>>;
  imports: Awaited<ReturnType<typeof seedDemoImports>>;
  contact: Awaited<ReturnType<typeof seedDemoContact>>;
}

export function seedOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): SeedOptions {
  return {
    superAdminEmail: env.SEED_SUPERADMIN_EMAIL,
    superAdminPassword: env.SEED_SUPERADMIN_PASSWORD,
    demoPassword: env.SEED_DEMO_PASSWORD,
  };
}

/** Runs every seed section in order. Safe to call repeatedly. */
export async function runSeeds(
  admin: AdminClient,
  options: SeedOptions = {},
): Promise<SeedSummary> {
  const log = options.log ?? silentLog;
  const platform = await seedPlatform(admin, {
    superAdminEmail: options.superAdminEmail,
    superAdminPassword: options.superAdminPassword,
    log,
  });
  const togo = await seedTogo(admin, log);
  const lome = await seedDemoLome(admin, { demoPassword: options.demoPassword, log });
  const kpalime = await seedDemoKpalime(admin, { demoPassword: options.demoPassword, log });
  const jess = await seedDemoJess(admin, { demoPassword: options.demoPassword, log });
  const reservations = await seedDemoReservations(admin, { log });
  const crm = await seedDemoCrm(admin, { log });
  const loyalty = await seedDemoLoyalty(admin, { log });
  const stock = await seedDemoStock(admin, { log });
  const spa = await seedDemoSpa(admin, { log });
  const hr = await seedDemoHr(admin, { log });
  const portal = await seedDemoPortal(admin, { demoPassword: options.demoPassword, log });
  // Last: "today" data (table/activity bookings, housekeeping, minibar) relative to the seed date.
  const today = await seedDemoToday(admin, { log, demoPassword: options.demoPassword });
  // Rolling history of closed days (night audits, daily stats) up to the day before the business date.
  const analytics = await seedDemoAnalytics(admin, { log });
  // Internal messaging (L10b): conversations of the staff accounts seeded above, bell of the owner.
  const messaging = await seedDemoMessaging(admin, { log });
  // Last: SYSCOHADA chart, a month of finance activity closed and exported (L22a).
  const accounting = await seedDemoAccounting(admin, { log });
  // Import assistant history (L21): one completed and one partially failed guests import.
  const imports = await seedDemoImports(admin, { log });
  // Contact form of the storefront (FIX-9): one NEW and one HANDLED message for Hôtel 2 Février.
  const contact = await seedDemoContact(admin, { log });
  return {
    platform,
    togo,
    lome,
    kpalime,
    jess,
    reservations,
    crm,
    loyalty,
    stock,
    spa,
    hr,
    portal,
    today,
    analytics,
    messaging,
    accounting,
    imports,
    contact,
  };
}

// CLI entry point (pnpm db:seed).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const admin = createAdminClient();
  try {
    await runSeeds(admin, { ...seedOptionsFromEnv(), log: (m) => process.stdout.write(`${m}\n`) });
    process.stdout.write('seeds: done\n');
  } catch (err) {
    process.stderr.write(`seeds failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  } finally {
    await admin.$disconnect();
  }
}
