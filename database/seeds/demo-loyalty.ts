/**
 * Demo loyalty data (L9b): for every demo tenant whose plan includes the `loyalty` feature
 * (MEDIUM and PREMIUM; not STANDARD), one active program (1 point per 1 000 XOF, 1 point = 10 XOF,
 * points valid 12 months, spa ×2), three tiers (Silver, Gold, Platinum — Platinum is VIP) and four
 * members with a consistent history (earnings, a redemption, an expiry, an adjustment).
 *
 * Idempotent: deterministic ids, upserts, and `skipDuplicates` for the immutable ledger. The
 * cached balances / lifetime points / tiers are the sums of the seeded ledger lines.
 */
import { DEFAULT_LOYALTY_RULES } from '@hm/shared';
import type { AdminClient } from '../src/index.js';
import { SEED_REFERENCE_DATE, seedId, silentLog, type Logger } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

const guestId = (slug: string, n: number) => seedId(`guest:${slug}:${n}`);
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(SEED_REFERENCE_DATE.getTime() - n * DAY);
const plusMonths = (d: Date, m: number) => {
  const x = new Date(d.getTime());
  x.setUTCMonth(x.getUTCMonth() + m);
  return x;
};

const TIERS = [
  {
    code: 'SILVER',
    name: 'Silver',
    minPoints: 100,
    discountPercent: '5.00',
    perks: ['Départ tardif à 13 h'],
    sort: 0,
    vip: false,
  },
  {
    code: 'GOLD',
    name: 'Gold',
    minPoints: 500,
    discountPercent: '10.00',
    perks: ['Surclassement selon disponibilité', 'Départ tardif à 14 h'],
    sort: 1,
    vip: false,
  },
  {
    code: 'PLATINUM',
    name: 'Platinum',
    minPoints: 2_000,
    discountPercent: '15.00',
    perks: ['Petit-déjeuner offert', 'Surclassement garanti', 'Accueil VIP'],
    sort: 2,
    vip: true,
  },
] as const;

type Kind = 'EARN' | 'REDEEM' | 'EXPIRE' | 'ADJUST';
interface Line {
  key: string;
  type: Kind;
  points: number;
  days: number;
  /** EXPIRE: key of the expired lot. */
  lot?: string;
  note: string;
}
interface Member {
  n: number;
  tier: (typeof TIERS)[number]['code'] | null;
  lines: Line[];
}

/**
 * Members (guest 2 is the VIP of the CRM seed: Platinum is the VIP tier; guest 10 is blacklisted
 * and never a member). Tiers follow the default policy: points earned over 12 rolling months.
 */
const MEMBERS: Member[] = [
  {
    n: 1,
    tier: 'GOLD',
    lines: [
      { key: 'e1', type: 'EARN', points: 320, days: 250, note: 'Séjour (démo)' },
      { key: 'e2', type: 'EARN', points: 410, days: 80, note: 'Séjour et spa (démo)' },
      { key: 'r1', type: 'REDEEM', points: -200, days: 70, note: 'Paiement par points (démo)' },
    ],
  },
  {
    n: 2,
    tier: 'PLATINUM',
    lines: [
      { key: 'e1', type: 'EARN', points: 1_450, days: 200, note: 'Séjour long (démo)' },
      { key: 'e2', type: 'EARN', points: 680, days: 40, note: 'Séjour et restaurant (démo)' },
      {
        key: 'a1',
        type: 'ADJUST',
        points: 100,
        days: 39,
        note: 'Geste commercial : anniversaire (démo)',
      },
    ],
  },
  {
    n: 3,
    tier: 'SILVER',
    lines: [{ key: 'e1', type: 'EARN', points: 150, days: 30, note: 'Séjour (démo)' }],
  },
  {
    n: 4,
    tier: null,
    lines: [
      { key: 'e1', type: 'EARN', points: 80, days: 420, note: 'Séjour (démo)' },
      {
        key: 'x1',
        type: 'EXPIRE',
        points: -80,
        days: 54,
        lot: 'e1',
        note: 'Expiration des points (démo)',
      },
      { key: 'e2', type: 'EARN', points: 60, days: 20, note: 'Séjour (démo)' },
    ],
  },
];

async function hasLoyalty(admin: AdminClient, tenantId: string): Promise<boolean> {
  const sub = await admin.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { plan: { select: { planFeatures: { select: { featureKey: true } } } } },
  });
  return !!sub?.plan.planFeatures.some((f) => f.featureKey === 'loyalty');
}

async function seedLoyaltyTenant(admin: AdminClient, slug: string, log: Logger) {
  const tenantId = seedId(`tenant:${slug}`);
  if (!(await hasLoyalty(admin, tenantId))) {
    log(`loyalty: ${slug} skipped (plan without loyalty)`);
    return { slug, members: 0 };
  }
  const programId = seedId(`loyalty-program:${slug}`);
  const program = {
    name: 'Club Fidélité',
    currency: 'XOF',
    pointsPerUnit: 1,
    unitAmount: 1_000n,
    pointValue: 10n,
    expiryMonths: 12,
    rules: DEFAULT_LOYALTY_RULES,
    autoEnroll: true,
    isActive: true,
  };
  await admin.loyaltyProgram.upsert({
    where: { id: programId },
    create: { id: programId, tenantId, ...program },
    update: program,
  });
  const tierIds = new Map<string, string>();
  for (const t of TIERS) {
    const id = seedId(`loyalty-tier:${slug}:${t.code}`);
    tierIds.set(t.code, id);
    const data = { ...t, perks: [...t.perks] };
    await admin.loyaltyTier.upsert({
      where: { id },
      create: { id, tenantId, programId, ...data },
      update: data,
    });
  }
  for (const m of MEMBERS) {
    const accountId = seedId(`loyalty-account:${slug}:${m.n}`);
    const balance = m.lines.reduce((s, l) => s + l.points, 0);
    const lifetime = m.lines.filter((l) => l.type === 'EARN').reduce((s, l) => s + l.points, 0);
    const account = {
      balance,
      lifetimePoints: lifetime,
      tierId: m.tier ? tierIds.get(m.tier)! : null,
    };
    await admin.loyaltyAccount.upsert({
      where: { id: accountId },
      create: { id: accountId, tenantId, programId, guestId: guestId(slug, m.n), ...account },
      update: account,
    });
    const txId = (key: string) => seedId(`loyalty-tx:${slug}:${m.n}:${key}`);
    // One line at a time, in order: the link guard checks lots against existing lines.
    for (const l of m.lines) {
      const createdAt = daysAgo(l.days);
      await admin.loyaltyTransaction.createMany({
        data: [
          {
            id: txId(l.key),
            tenantId,
            accountId,
            type: l.type,
            points: l.points,
            sourceType: l.type === 'ADJUST' ? 'manual' : l.type === 'EXPIRE' ? 'expiry' : 'demo',
            expiresAt:
              l.type === 'EARN' || (l.type === 'ADJUST' && l.points > 0)
                ? plusMonths(createdAt, 12)
                : null,
            lotId: l.lot ? txId(l.lot) : null,
            note: l.note,
            createdAt,
          },
        ],
        skipDuplicates: true,
      });
    }
  }
  log(`loyalty: ${slug} program, ${TIERS.length} tiers, ${MEMBERS.length} members`);
  return { slug, members: MEMBERS.length };
}

export async function seedDemoLoyalty(admin: AdminClient, options: { log?: Logger } = {}) {
  const log = options.log ?? silentLog;
  const out = [];
  for (const slug of [LOME_SLUG, KPALIME_SLUG, JESS_SLUG])
    out.push(await seedLoyaltyTenant(admin, slug, log));
  return out;
}
