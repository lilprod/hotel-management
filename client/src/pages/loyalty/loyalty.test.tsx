import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App as AntApp } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_LOYALTY_RULES } from '@hm/shared';
import { HmThemeProvider } from '@hm/ui';

import i18n from '../../i18n';
import en from '../../i18n/locales/en/loyalty.json';
import fr from '../../i18n/locales/fr/loyalty.json';
import { json, signIn, signOut, stubApi } from '../../test-utils';
import type { Folio } from '../billing/api';
import { PaymentForm } from '../billing/PaymentForm';
import type { GuestLoyalty, Program, Report } from './api';
import { LoyaltyReportPage } from './LoyaltyReportPage';
import type { toPayload } from './LoyaltySettings';
import { LoyaltySettings } from './LoyaltySettings';
import { LoyaltyTab } from './LoyaltyTab';

function setup(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <AntApp>
          <MemoryRouter>{ui}</MemoryRouter>
        </AntApp>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

const TIER = {
  id: 't2',
  programId: 'lp1',
  code: 'GOLD',
  name: 'Gold',
  minPoints: 500,
  discountPercent: 10,
  perks: ['Surclassement selon disponibilité'],
  sort: 1,
  vip: true,
};
const PROGRAM: Program = {
  id: 'lp1',
  name: 'Club Fidélité',
  currency: 'XOF',
  pointsPerUnit: 1,
  unitAmount: 1000,
  pointValue: 10,
  expiryMonths: 12,
  rules: DEFAULT_LOYALTY_RULES,
  autoEnroll: true,
  isActive: true,
  tiers: [
    { ...TIER, id: 't1', code: 'SILVER', name: 'Silver', minPoints: 100, vip: false, accounts: 3 },
    { ...TIER, accounts: 1 },
  ],
  updatedAt: '2026-11-01T00:00:00Z',
};
const MEMBER: GuestLoyalty = {
  program: { id: 'lp1', name: 'Club Fidélité', currency: 'XOF', pointValue: 10, autoEnroll: true },
  account: {
    id: 'a1',
    programId: 'lp1',
    guestId: 'g1',
    balance: 730,
    balanceValue: 7300,
    lifetimePoints: 930,
    qualifyingPoints: 930,
    tier: TIER,
    nextTier: { id: 't3', name: 'Platinum', minPoints: 2000, missing: 1070 },
    expiringSoon: [{ points: 320, expiresAt: '2027-03-05T00:00:00Z' }],
    createdAt: '2026-01-01T00:00:00Z',
  },
};
const TXS = {
  items: [
    {
      id: 'x2',
      accountId: 'a1',
      type: 'REDEEM',
      points: -200,
      sourceType: 'folio_payment',
      sourceId: 'p1',
      expiresAt: null,
      lotId: null,
      reversalOfId: null,
      reversedById: null,
      note: 'Paiement par points',
      createdAt: '2026-09-01T10:00:00Z',
    },
    {
      id: 'x1',
      accountId: 'a1',
      type: 'EARN',
      points: 930,
      sourceType: 'invoice',
      sourceId: 'i1',
      expiresAt: '2027-03-05T00:00:00Z',
      lotId: null,
      reversalOfId: null,
      reversedById: null,
      note: 'Facture FA-2026-000001',
      createdAt: '2026-03-05T10:00:00Z',
    },
  ],
  nextCursor: null,
};

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn();
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('translations', () => {
  it('has the same keys in French and English', () => {
    const keys = (o: object, p = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'object' && v ? keys(v as object, `${p}${k}.`) : [`${p}${k}`],
      );
    expect(keys(en).sort()).toEqual(keys(fr).sort());
  });
});

describe('guest file: loyalty tab', () => {
  it('shows balance and value, tier with VIP and perks, next tier, expiries and history', async () => {
    stubApi({
      'GET /loyalty/guests/g1': () => json(200, MEMBER),
      'GET /loyalty/accounts/a1/transactions': () => json(200, TXS),
    });
    setup(<LoyaltyTab guestId="g1" locked={false} />);
    expect(await screen.findByTestId('tier')).toHaveTextContent('Gold');
    expect(screen.getByText('730')).toBeInTheDocument();
    expect(screen.getByText(/7.300/)).toBeInTheDocument();
    expect(screen.getByText('VIP')).toBeInTheDocument();
    expect(screen.getByText('Surclassement selon disponibilité')).toBeInTheDocument();
    expect(screen.getByText('Encore 1070 points pour atteindre Platinum')).toBeInTheDocument();
    expect(screen.getByText(/320 points expirent le/)).toBeInTheDocument();
    expect(await screen.findByText('Facture FA-2026-000001')).toBeInTheDocument();
    expect(screen.getByText('-200')).toBeInTheDocument();
    expect(screen.getByText('+930')).toBeInTheDocument();
    // A points payment is reversed from the folio, not from the ledger: one reverse button.
    expect(screen.getAllByRole('button', { name: 'Contre-passer' })).toHaveLength(1);
  });

  it('adjusts with signed points and a mandatory reason', async () => {
    const calls = stubApi({
      'GET /loyalty/guests/g1': () => json(200, MEMBER),
      'GET /loyalty/accounts/a1/transactions': () => json(200, TXS),
      'POST /loyalty/accounts/a1/adjustments': () =>
        json(201, { transaction: TXS.items[0], account: MEMBER.account }),
    });
    setup(<LoyaltyTab guestId="g1" locked={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ajuster' }));
    const ok = await screen.findByRole('button', { name: "Enregistrer l'ajustement" });
    await user.type(screen.getByLabelText('Points (négatif pour retirer)'), '-50');
    expect(ok).toBeDisabled();
    await user.type(screen.getByLabelText('Motif'), 'Réclamation client');
    await waitFor(() => expect(ok).toBeEnabled());
    await user.click(ok);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        points: -50,
        reason: 'Réclamation client',
      }),
    );
  });

  it('hides adjustments without loyalty.adjust', async () => {
    signIn({ permissions: ['loyalty.read', 'guests.read'] });
    stubApi({
      'GET /loyalty/guests/g1': () => json(200, MEMBER),
      'GET /loyalty/accounts/a1/transactions': () => json(200, TXS),
    });
    setup(<LoyaltyTab guestId="g1" locked={false} />);
    expect(await screen.findByTestId('tier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajuster' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Contre-passer' })).not.toBeInTheDocument();
  });

  it('offers the enrolment of a non-member, and explains when there is no program', async () => {
    const calls = stubApi({
      'GET /loyalty/guests/g1': () => json(200, { ...MEMBER, account: null }),
      'POST /loyalty/guests/g1/enroll': () => json(200, MEMBER),
    });
    setup(<LoyaltyTab guestId="g1" locked={false} />);
    expect(await screen.findByText("Ce client n'est pas membre du programme")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /Inscrire au programme/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));

    vi.unstubAllGlobals();
    stubApi({ 'GET /loyalty/guests/g2': () => json(200, { program: null, account: null }) });
    setup(<LoyaltyTab guestId="g2" locked={false} />);
    expect(await screen.findByText('Aucun programme de fidélité actif')).toBeInTheDocument();
  });

  it('shows an error with a retry button', async () => {
    stubApi({
      'GET /loyalty/guests/g1': () =>
        json(500, { title: 'boom', code: 'INTERNAL_ERROR', status: 500 }),
    });
    setup(<LoyaltyTab guestId="g1" locked={false} />);
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('settings: loyalty program', () => {
  it('shows the program, its rules and tiers, and saves the validated payload', async () => {
    const calls = stubApi({
      'GET /loyalty/program': () => json(200, { program: PROGRAM }),
      'PUT /loyalty/program': () => json(200, { program: PROGRAM }),
    });
    setup(<LoyaltySettings />);
    expect(await screen.findByDisplayValue('Club Fidélité')).toBeInTheDocument();
    expect(screen.getByTestId('summary').textContent).toMatch(/1 point\(s\) par tranche de 1.000/);
    expect(screen.getByText('Silver')).toBeInTheDocument();
    expect(screen.getByText('GOLD')).toBeInTheDocument();
    expect(screen.getByDisplayValue('SPA')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeDefined());
    const body = calls.find((c) => c.method === 'PUT')!.body as ReturnType<typeof toPayload>;
    expect(body).toMatchObject({
      pointsPerUnit: 1,
      unitAmount: 1000,
      pointValue: 10,
      expiryMonths: 12,
    });
    expect(body.rules).toEqual(DEFAULT_LOYALTY_RULES);
  });

  it('is read-only without loyalty.manage', async () => {
    signIn({ permissions: ['loyalty.read'] });
    stubApi({ 'GET /loyalty/program': () => json(200, { program: PROGRAM }) });
    setup(<LoyaltySettings />);
    expect(await screen.findByDisplayValue('Club Fidélité')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ajouter un palier/ })).not.toBeInTheDocument();
  });
});

describe('report', () => {
  it('shows the points in circulation and the liability in XOF', async () => {
    const zero = { points: 0, value: 0, count: 0 };
    const report: Report = {
      program: { id: 'lp1', name: 'Club Fidélité', currency: 'XOF', pointValue: 10 },
      from: '2026-01-01',
      to: '2026-11-29',
      timezone: 'Africa/Lome',
      outstanding: { points: 4210, value: 42100, accounts: 4 },
      totals: {
        EARN: { points: 3150, value: 31500, count: 6 },
        REDEEM: { points: -200, value: -2000, count: 1 },
        EXPIRE: zero,
        ADJUST: zero,
        REVERSAL: zero,
      },
      redeemedAmount: 2000,
      series: [
        { period: '2026-03', earned: 320, redeemed: 0, expired: 0, adjusted: 0, reversed: 0 },
      ],
      byTier: [{ tierId: 't2', name: 'Gold', accounts: 1, points: 530 }],
    };
    stubApi({ 'GET /loyalty/report': () => json(200, report) });
    setup(<LoyaltyReportPage />);
    expect((await screen.findByTestId('liability')).textContent).toMatch(/42.100/);
    expect(screen.getByText(/^4.?210$/)).toBeInTheDocument();
    expect(screen.getByText('2026-03')).toBeInTheDocument();
  });
});

describe('payment with points', () => {
  const folio = {
    id: 'f1',
    propertyId: 'p1',
    number: 'F-1',
    status: 'OPEN',
    currency: 'XOF',
    balance: 35400,
    payments: [],
    lines: [],
  } as unknown as Folio;

  it('sends the points (never an amount) and explains an insufficient balance', async () => {
    const calls = stubApi({
      'GET /exchange-rates': () => json(200, { items: [] }),
      'GET /loyalty/program': () => json(200, { program: PROGRAM }),
      'POST /folios/f1/payments': () =>
        json(409, {
          title: 'Conflict',
          status: 409,
          code: 'CONFLICT',
          meta: { reason: 'INSUFFICIENT_POINTS' },
        }),
    });
    setup(<PaymentForm folio={folio} onPaid={() => undefined} />);
    const user = userEvent.setup();
    await user.click(screen.getByText('Points fidélité'));
    await user.type(await screen.findByLabelText('Points à utiliser'), '200');
    expect(await screen.findByText(/Soit 2.000/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Référence (facultatif)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Encaisser' }));
    expect(await screen.findByText('Solde de points insuffisant')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      method: 'LOYALTY_POINTS',
      points: 200,
    });
  });

  it('hides the points method when the plan has no loyalty', async () => {
    signIn({ features: ['billing.core'] });
    stubApi({ 'GET /exchange-rates': () => json(200, { items: [] }) });
    setup(<PaymentForm folio={folio} onPaid={() => undefined} />);
    expect(screen.queryByText('Points fidélité')).not.toBeInTheDocument();
  });
});
