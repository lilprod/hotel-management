import { useQuery } from '@tanstack/react-query';

import type { LoyaltyRules, LoyaltyTransactionType } from '@hm/shared';

import { get, qs } from '../../reservations/api';

/** Loyalty API (`/api/v1/t/loyalty`, L9b): types mirror the server Zod schemas. */

export interface Tier {
  id: string;
  programId: string;
  code: string;
  name: string;
  minPoints: number;
  discountPercent: number;
  perks: string[];
  sort: number;
  vip: boolean;
  accounts: number;
}

export interface Program {
  id: string;
  name: string;
  currency: string;
  pointsPerUnit: number;
  unitAmount: number;
  pointValue: number;
  expiryMonths: number | null;
  rules: LoyaltyRules;
  autoEnroll: boolean;
  isActive: boolean;
  tiers: Tier[];
  updatedAt: string;
}

export interface Account {
  id: string;
  programId: string;
  guestId: string;
  balance: number;
  balanceValue: number;
  lifetimePoints: number;
  qualifyingPoints: number;
  tier: Omit<Tier, 'accounts'> | null;
  nextTier: { id: string; name: string; minPoints: number; missing: number } | null;
  expiringSoon: { points: number; expiresAt: string }[];
  createdAt: string;
}

export interface GuestLoyalty {
  program: {
    id: string;
    name: string;
    currency: string;
    pointValue: number;
    autoEnroll: boolean;
  } | null;
  account: Account | null;
}

export interface LoyaltyTx {
  id: string;
  accountId: string;
  type: LoyaltyTransactionType;
  points: number;
  sourceType: string | null;
  sourceId: string | null;
  expiresAt: string | null;
  lotId: string | null;
  reversalOfId: string | null;
  reversedById: string | null;
  note: string | null;
  createdAt: string;
}

export interface Flow {
  points: number;
  value: number;
  count: number;
}

export interface Report {
  program: { id: string; name: string; currency: string; pointValue: number } | null;
  from: string;
  to: string;
  timezone: string;
  outstanding: { points: number; value: number; accounts: number };
  totals: Record<LoyaltyTransactionType, Flow>;
  redeemedAmount: number;
  series: {
    period: string;
    earned: number;
    redeemed: number;
    expired: number;
    adjusted: number;
    reversed: number;
  }[];
  byTier: { tierId: string | null; name: string | null; accounts: number; points: number }[];
}

export const loyaltyKeys = {
  program: ['loyalty', 'program'] as const,
  guest: (guestId: string) => ['loyalty', 'guest', guestId] as const,
  transactions: (accountId: string) => ['loyalty', 'transactions', accountId] as const,
  report: (from: string, to: string, groupBy: string) =>
    ['loyalty', 'report', from, to, groupBy] as const,
  all: ['loyalty'] as const,
};

export const useProgram = (enabled = true) =>
  useQuery({
    queryKey: loyaltyKeys.program,
    queryFn: () => get<{ program: Program | null }>('/loyalty/program'),
    enabled,
  });

export const useGuestLoyalty = (guestId: string | null, enabled = true) =>
  useQuery({
    queryKey: loyaltyKeys.guest(guestId ?? ''),
    queryFn: () => get<GuestLoyalty>(`/loyalty/guests/${guestId}`),
    enabled: enabled && !!guestId,
  });

export const useTransactions = (accountId: string | null) =>
  useQuery({
    queryKey: loyaltyKeys.transactions(accountId ?? ''),
    queryFn: () =>
      get<{ items: LoyaltyTx[]; nextCursor: string | null }>(
        `/loyalty/accounts/${accountId}/transactions${qs({ limit: 100 })}`,
      ),
    enabled: !!accountId,
  });

export const useReport = (from: string, to: string, groupBy: 'day' | 'month', enabled = true) =>
  useQuery({
    queryKey: loyaltyKeys.report(from, to, groupBy),
    queryFn: () => get<Report>(`/loyalty/report${qs({ from, to, groupBy })}`),
    enabled,
  });
