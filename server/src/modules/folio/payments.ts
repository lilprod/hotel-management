import type { FolioPaymentMethod } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { assertPeriodOpen } from '../accounting/lock.js';
import { renderPdf } from '../notifications/jobs.js';
import { notificationDeps } from '../notifications/deps.js';
import { conflict, formatDay, invalid, must, num, parseDay } from '../property/common.js';
import { isUniqueViolation } from '../availability/inventory.js';
import { formatSequence, nextSequence, sequenceScope } from '../sequences/service.js';
import { TX_OPTS } from '../reservations/service.js';
import { openSessionOf } from '../cashier/service.js';
import { rateFor } from '../cashier/exchange-rates.js';
import { FOLIO_EVENTS, publishFinance, publishFolioChanged } from './events.js';
import { customerParty, defaultCustomer, sellerParty } from './parties.js';
import {
  assertOpen,
  DEPT,
  folioSums,
  lineInclude,
  loadProperty,
  lockFolio,
  refreshBalance,
  SRC,
  toPayment,
  type Db,
  type FolioRow,
  type Tx,
} from './repository.js';
import {
  companyAccountWhere,
  ensureCompanyFolio,
  getFolio,
  linksOf,
  loadFolio,
  writeReversal,
  type FCtx,
} from './service.js';
import { folioSettings } from './settings.js';
import { convertMinor, TaxMathError } from './tax-math.js';
import { reverseAllocations } from './ledger.js';
import {
  planRedemption,
  reverseRedemption,
  writeRedemption,
  type RedemptionPlan,
} from '../loyalty/index.js';

export interface PaymentInput {
  method: FolioPaymentMethod;
  /** Amount applied to the folio, in the folio currency. */
  amount?: number | undefined;
  tenderedCurrency?: string | undefined;
  tenderedAmount?: number | undefined;
  reference?: string | undefined;
  isDeposit?: boolean | undefined;
  /** CITY_LEDGER: company account the balance is transferred to. */
  companyId?: string | undefined;
  /** LOYALTY_POINTS: points used (amount = points × point value). */
  points?: number | undefined;
  /** LOYALTY_POINTS: member whose points pay (default: the folio's guest). */
  guestId?: string | undefined;
}

const setting = <T>(ctx: FCtx, def: { key: string; default: T }, propertyId: string) =>
  ctx.services.settings.get(def as never, { tenantId: ctx.tenantId, propertyId }) as Promise<T>;

const notInPlan = (feature: string) =>
  new AppError('FEATURE_NOT_IN_PLAN', undefined, {
    detail: `Feature ${feature} is not included in your subscription`,
    meta: { feature },
  });

export const changeReason = (paymentId: string) => `Rendu de monnaie — paiement ${paymentId}`;

function checkReference(
  patterns: Record<string, string>,
  method: FolioPaymentMethod,
  reference: string,
) {
  const re = patterns[method];
  if (re && !new RegExp(re).test(reference))
    throw invalid('reference', `Invalid ${method} reference format`, 'REFERENCE_FORMAT');
}

/**
 * A live (method, reference) pair is unique by the partial index
 * `folio_payments_method_reference_active_key`; its violation becomes a 409 naming the payment.
 */
async function duplicateReference(
  ctx: FCtx,
  err: unknown,
  method: FolioPaymentMethod,
  reference: string | null,
) {
  if (!reference || !isUniqueViolation(err)) return err;
  const dup = await ctx.db.folioPayment.findFirst({
    where: { method, reference, status: { not: 'REVERSED' }, amount: { gt: 0n } },
    select: { id: true },
  });
  if (!dup) return err;
  return conflict(`Reference ${reference} is already used by another ${method} payment`, {
    reason: 'DUPLICATE_REFERENCE',
    paymentId: dup.id,
  });
}

/** Gap-free receipt number of a payment (per property and business year), in its transaction. */
export async function nextReceiptNumber(
  ctx: FCtx,
  tx: Tx,
  propertyId: string,
  businessDate: string,
) {
  const year = Number(businessDate.slice(0, 4));
  const seq = await nextSequence(tx, sequenceScope(ctx.tenantId, propertyId), 'receipt', { year });
  return formatSequence('REC-{YYYY}-{seq:6}', seq, year);
}

/** Columns every new folio payment carries: business day and receipt number. */
async function paymentStamp(ctx: FCtx, tx: Tx, propertyId: string) {
  const prop = await loadProperty(tx, propertyId);
  // L22a: no payment dated in a closed accounting month.
  await assertPeriodOpen(tx, propertyId, prop.businessDate);
  return {
    businessDate: parseDay(prop.businessDate),
    receiptNumber: await nextReceiptNumber(ctx, tx, propertyId, prop.businessDate),
  };
}

/** Is a folio pre-arrival (reservation folio without stay)? Its payments are deposits. */
const isReservationFolio = (f: FolioRow) => f.kind === 'STAY' && !f.stayId;

async function companyBalance(tx: Tx, companyId: string) {
  const accounts = await tx.folio.findMany({
    where: companyAccountWhere(companyId),
    select: { id: true },
  });
  let total = 0n;
  for (const a of accounts) total += (await folioSums(tx, a.id)).balance;
  return total;
}

/** Guest payment on a folio (OP-91, EX-21). Idempotency is handled by the route. */
export async function recordPayment(ctx: FCtx, folioId: string, input: PaymentInput) {
  const f0 = await loadFolio(ctx, folioId);
  const ent = (k: string) => ctx.services.entitlements.has(ctx.tenantId, k);
  if (input.method === 'LOYALTY_POINTS') {
    if (!(await ent('loyalty'))) throw notInPlan('loyalty');
    if (input.tenderedAmount !== undefined)
      throw invalid('tenderedAmount', 'A loyalty points payment has no tender');
    if (input.points === undefined && input.amount === undefined)
      throw invalid('points', 'points or amount is required');
  } else if (input.points !== undefined || input.guestId !== undefined) {
    throw invalid('points', 'points and guestId apply to LOYALTY_POINTS payments only');
  }
  if (input.method === 'CITY_LEDGER') {
    if (!(await ent('city_ledger'))) throw notInPlan('city_ledger');
    if (!input.companyId) throw invalid('companyId', 'companyId is required for CITY_LEDGER');
    if (input.tenderedAmount !== undefined)
      throw invalid('tenderedAmount', 'A city-ledger transfer has no tender');
  }
  const reference = input.reference?.trim() || null;
  // Settings are read before the transaction (they use their own connection).
  const [patterns, maxAge, rounding] = await Promise.all([
    setting(ctx, folioSettings.referencePatterns, f0.propertyId),
    setting(ctx, folioSettings.fxMaxRateAgeDays, f0.propertyId),
    setting(ctx, folioSettings.fxRounding, f0.propertyId),
  ]);
  if (reference) checkReference(patterns, input.method, reference);
  const out = await ctx.db
    .$transaction(async (tx) => {
      const folio = await lockFolio(tx, f0.id);
      assertOpen(folio);
      const prop = await loadProperty(tx, folio.propertyId);
      const session = await openSessionOf(tx, ctx.userId, folio.propertyId);
      if (input.method === 'CASH' && !session)
        throw new AppError('PRECONDITION_FAILED', undefined, {
          detail: 'Open a cash session before taking cash',
          meta: { reason: 'NO_OPEN_CASH_SESSION' },
        });
      const { balance } = await folioSums(tx, folio.id);
      let applied: bigint;
      let redemption: RedemptionPlan | null = null;
      let tender: { currency: string; amount: bigint; rate: string; converted: bigint } | null =
        null;
      if (input.tenderedAmount !== undefined) {
        const currency = input.tenderedCurrency ?? folio.currency;
        const rate =
          currency === folio.currency
            ? '1'
            : await rateFor(tx, currency, folio.currency, prop.businessDate, maxAge);
        let converted: bigint;
        try {
          converted = convertMinor(
            BigInt(input.tenderedAmount),
            rate,
            currency,
            folio.currency,
            rounding,
          );
        } catch (e) {
          if (e instanceof TaxMathError) throw invalid('tenderedAmount', e.message);
          throw e;
        }
        applied =
          input.amount !== undefined
            ? BigInt(input.amount)
            : balance > 0n && converted > balance
              ? balance
              : converted;
        if (converted < applied)
          throw invalid(
            'tenderedAmount',
            `The tender (${converted} ${folio.currency}) is below the amount`,
            'TENDER_TOO_LOW',
          );
        tender = { currency, amount: BigInt(input.tenderedAmount), rate, converted };
      } else if (input.method === 'LOYALTY_POINTS') {
        // Points × point value; the member's account is locked after the folio (lock order).
        const links = await linksOf(tx, folio);
        const guestId =
          input.guestId ??
          ((c) => (c.type === 'guest' ? c.id : null))(await defaultCustomer(tx, folio, links));
        redemption = await planRedemption(ctx, tx, {
          guestId,
          points: input.points,
          amount: input.amount !== undefined ? BigInt(input.amount) : undefined,
          currency: folio.currency,
          due: balance,
        });
        applied = redemption.amount;
      } else if (input.amount !== undefined) {
        applied = BigInt(input.amount);
      } else if (input.method === 'CITY_LEDGER') {
        applied = balance;
      } else {
        throw invalid('amount', 'amount or tenderedAmount is required');
      }
      if (applied <= 0n) throw invalid('amount', 'Nothing to pay', 'NOTHING_TO_PAY');
      const change = tender ? tender.converted - applied : 0n;
      if (change > 0n && input.method !== 'CASH')
        throw invalid('tenderedAmount', 'Change can only be given on a cash payment', 'NO_CHANGE');

      let company: Awaited<ReturnType<typeof ensureCompanyFolio>> | null = null;
      if (input.method === 'CITY_LEDGER') {
        if (folio.kind === 'COMPANY')
          throw invalid('method', 'A company account cannot be transferred to the city ledger');
        if (applied > balance)
          throw invalid('amount', 'A city-ledger transfer cannot exceed the balance', 'TOO_LARGE');
        const c = must(
          await tx.company.findFirst({ where: { id: input.companyId!, deletedAt: null } }),
          'Company',
        );
        if (c.creditLimit !== null) {
          const current = await companyBalance(tx, c.id);
          if (current + applied > c.creditLimit)
            throw conflict('The company credit limit would be exceeded', {
              reason: 'CREDIT_LIMIT_EXCEEDED',
              creditLimit: num(c.creditLimit),
              balance: num(current),
            });
        }
        company = await ensureCompanyFolio(ctx, tx, c.id, folio.propertyId);
      }

      const p = await tx.folioPayment.create({
        data: {
          tenantId: ctx.tenantId,
          propertyId: folio.propertyId,
          folioId: folio.id,
          cashSessionId: session?.id ?? null,
          currency: folio.currency,
          amount: applied,
          method: input.method,
          reference,
          ...(await paymentStamp(ctx, tx, folio.propertyId)),
          isDeposit: input.isDeposit ?? isReservationFolio(folio),
          tenderedCurrency: tender?.currency ?? null,
          tenderedAmount: tender?.amount ?? null,
          rate: tender?.rate ?? null,
          createdBy: ctx.actorId,
        },
      });
      if (redemption) await writeRedemption(ctx, tx, redemption, p.id, folio.id);
      if (change > 0n)
        await tx.cashMovement.create({
          data: {
            tenantId: ctx.tenantId,
            cashSessionId: session!.id,
            type: 'OUT',
            currency: folio.currency,
            amount: change,
            reason: changeReason(p.id),
            createdBy: ctx.actorId,
          },
        });
      if (company) {
        const account = await lockFolio(tx, company.id);
        assertOpen(account);
        await tx.folioLine.create({
          data: {
            tenantId: ctx.tenantId,
            propertyId: account.propertyId,
            folioId: account.id,
            businessDate: new Date(`${prop.businessDate}T00:00:00.000Z`),
            type: 'ADJUSTMENT',
            departmentCode: DEPT.cityLedger,
            label: `Transfert du folio ${folio.number}`,
            qty: '1',
            currency: account.currency,
            unitAmount: applied,
            amount: applied,
            sourceType: SRC.transfer,
            sourceId: p.id,
            createdBy: ctx.actorId,
          },
        });
        await refreshBalance(tx, account.id);
        await publishFolioChanged(tx, account, 'city_ledger_transfer_in', {
          sourceFolioId: folio.id,
        });
      }
      await refreshBalance(tx, folio.id);
      await publishFolioChanged(tx, folio, 'payment_recorded', { paymentId: p.id });
      await publishFinance(tx, FOLIO_EVENTS.paymentRecorded, {
        propertyId: folio.propertyId,
        folioId: folio.id,
        paymentId: p.id,
        method: p.method,
        amount: num(p.amount),
      });
      await ctx.audit({
        action: 'folio.payment.record',
        entity: 'folio_payment',
        entityId: p.id,
        after: { ...toPayment(p), change: num(change), companyFolioId: company?.id ?? null },
      });
      return {
        p,
        change,
        converted: tender?.converted ?? applied,
        companyFolioId: company?.id ?? null,
      };
    }, TX_OPTS)
    .catch(async (err: unknown) => {
      throw await duplicateReference(ctx, err, input.method, reference);
    });
  return {
    payment: toPayment(out.p),
    convertedAmount: num(out.converted),
    change: num(out.change),
    changeCurrency: f0.currency,
    companyFolioId: out.companyFolioId,
    folio: await getFolio(ctx, f0.id),
  };
}

/** Refund of a credit balance (overpayment, credit note): a negative payment. */
export async function recordRefund(
  ctx: FCtx,
  folioId: string,
  input: {
    method: FolioPaymentMethod;
    amount: number;
    reference?: string | undefined;
    reason: string;
  },
) {
  if (input.method === 'CITY_LEDGER' || input.method === 'LOYALTY_POINTS')
    throw invalid('method', 'Refunds are paid in cash, card, transfer or mobile money');
  const f0 = await loadFolio(ctx, folioId);
  const p = await ctx.db.$transaction(async (tx) => {
    const folio = await lockFolio(tx, f0.id);
    const session = await openSessionOf(tx, ctx.userId, folio.propertyId);
    if (input.method === 'CASH' && !session)
      throw new AppError('PRECONDITION_FAILED', undefined, {
        detail: 'Open a cash session before paying out cash',
        meta: { reason: 'NO_OPEN_CASH_SESSION' },
      });
    const { balance } = await folioSums(tx, folio.id);
    if (BigInt(input.amount) > -balance)
      throw invalid('amount', `The refund exceeds the credit balance (${-balance})`, 'TOO_LARGE');
    const row = await tx.folioPayment.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: folio.propertyId,
        folioId: folio.id,
        cashSessionId: session?.id ?? null,
        currency: folio.currency,
        amount: -BigInt(input.amount),
        method: input.method,
        reference: input.reference?.trim() || null,
        ...(await paymentStamp(ctx, tx, folio.propertyId)),
        createdBy: ctx.actorId,
      },
    });
    await refreshBalance(tx, folio.id);
    await publishFolioChanged(tx, folio, 'refund_recorded', { paymentId: row.id });
    await ctx.audit({
      action: 'folio.payment.refund',
      entity: 'folio_payment',
      entityId: row.id,
      after: { ...toPayment(row), reason: input.reason },
    });
    return row;
  }, TX_OPTS);
  return { payment: toPayment(p), folio: await getFolio(ctx, f0.id) };
}

/** Payment reversal (folio.reverse, reason): a counter-payment, the original is never deleted. */
export async function reversePayment(
  ctx: FCtx,
  folioId: string,
  paymentId: string,
  reason: string,
) {
  const f0 = await loadFolio(ctx, folioId);
  const rev = await ctx.db.$transaction(async (tx) => {
    const folio = await lockFolio(tx, f0.id);
    assertOpen(folio);
    const p = await tx.folioPayment.findFirst({
      where: { id: paymentId, folioId: folio.id },
      include: { reversalOf: { select: { id: true } } },
    });
    if (!p) throw new AppError('NOT_FOUND', undefined, { detail: 'Payment not found' });
    if (p.reversalOf) throw conflict('A reversal cannot be reversed', { reason: 'IS_REVERSAL' });
    if (p.reversedById || p.status === 'REVERSED')
      throw conflict('The payment is already reversed', { reason: 'ALREADY_REVERSED' });
    if (p.status !== 'CONFIRMED') throw conflict('Only a confirmed payment can be reversed');
    const session = await openSessionOf(tx, ctx.userId, folio.propertyId);
    if (p.method === 'CASH' && !session)
      throw new AppError('PRECONDITION_FAILED', undefined, {
        detail: 'Open a cash session before reversing a cash payment',
        meta: { reason: 'NO_OPEN_CASH_SESSION' },
      });
    const r = await tx.folioPayment.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: folio.propertyId,
        folioId: folio.id,
        cashSessionId: session?.id ?? null,
        currency: p.currency,
        amount: -p.amount,
        method: p.method,
        ...(await paymentStamp(ctx, tx, folio.propertyId)),
        isDeposit: p.isDeposit,
        tenderedCurrency: p.tenderedCurrency,
        tenderedAmount: p.tenderedAmount === null ? null : -p.tenderedAmount,
        rate: p.rate,
        createdBy: ctx.actorId,
      },
    });
    await tx.folioPayment.update({
      where: { id: p.id },
      data: {
        status: 'REVERSED',
        reversedById: r.id,
        reversedAt: new Date(),
        reversalReason: reason,
      },
    });
    // A company settlement allocated to city-ledger invoices gives the allocations back.
    if (folio.kind === 'COMPANY') await reverseAllocations(ctx, tx, p.id);
    // Change given on the original cash payment comes back into the drawer.
    const change = await tx.cashMovement.findFirst({
      where: { reason: changeReason(p.id), type: 'OUT' },
    });
    if (change && session)
      await tx.cashMovement.create({
        data: {
          tenantId: ctx.tenantId,
          cashSessionId: session.id,
          type: 'IN',
          currency: change.currency,
          amount: change.amount,
          reason: `Annulation du rendu — paiement ${p.id}`,
          createdBy: ctx.actorId,
        },
      });
    // Points payment: the points come back to the member (REVERSAL of the REDEEM).
    if (p.method === 'LOYALTY_POINTS') await reverseRedemption(ctx, tx, p.id, r.id, reason);
    if (p.method === 'CITY_LEDGER') {
      const line = await tx.folioLine.findFirst({
        where: {
          sourceType: SRC.transfer,
          sourceId: p.id,
          reversalOfId: null,
          reversal: { is: null },
        },
        include: lineInclude,
      });
      if (line) {
        const account = await lockFolio(tx, line.folioId);
        const prop = await loadProperty(tx, account.propertyId);
        await writeReversal(
          ctx,
          tx,
          account,
          [line],
          `Annulation (${reason}) : `,
          prop.businessDate,
          reason,
        );
        await refreshBalance(tx, account.id);
        await publishFolioChanged(tx, account, 'city_ledger_transfer_reversed', {
          paymentId: p.id,
        });
      }
    }
    await refreshBalance(tx, folio.id);
    await publishFolioChanged(tx, folio, 'payment_reversed', { paymentId: p.id });
    await ctx.audit({
      action: 'folio.payment.reverse',
      entity: 'folio_payment',
      entityId: p.id,
      before: toPayment(p),
      after: { reversalId: r.id, reason },
    });
    return r;
  }, TX_OPTS);
  return { reversal: toPayment(rev), folio: await getFolio(ctx, f0.id) };
}

/** Receipt PDF of a payment: 80 mm ticket or A4 receipt, via renderPdf (stored as a file). */
export async function renderReceipt(
  ctx: FCtx,
  folioId: string,
  paymentId: string,
  format: 'ticket' | 'a4',
) {
  const folio = await loadFolio(ctx, folioId);
  const p = must(
    await ctx.db.folioPayment.findFirst({ where: { id: paymentId, folioId: folio.id } }),
    'Payment',
  );
  const db = ctx.db as unknown as Db & Parameters<typeof defaultCustomer>[0];
  const fdto = await getFolio(ctx, folio.id);
  const customer = await defaultCustomer(db, folio, fdto);
  const seller = await sellerParty(ctx.services, db, ctx.tenantId, folio.propertyId);
  const number = p.receiptNumber;
  // Method code: the document template translates it in the document language.
  const method: string = p.method;
  const issuedAt = formatDay(p.paidAt);
  const money = { amount: num(p.amount), currency: p.currency };
  const out =
    format === 'ticket'
      ? await renderPdf(ctx.services, {
          type: 'ticket',
          data: {
            number,
            issuedAt,
            seller,
            lines: [
              {
                description: `Paiement folio ${folio.number}${p.reference ? ` (${p.reference})` : ''}`,
                quantity: 1,
                total: money,
              },
            ],
            total: money,
            paymentMethod: method,
          },
          fileName: `${number}-ticket.pdf`,
          ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
        })
      : await renderPdf(ctx.services, {
          type: 'receipt',
          data: {
            number,
            issuedAt,
            seller,
            payer: customerParty(customer).name,
            amount: money,
            method,
            ...(p.reference ? { reference: p.reference } : {}),
          },
          fileName: `${number}.pdf`,
          ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
        });
  const url = await notificationDeps(ctx.services).storage.signedUrl(out.key);
  await ctx.audit({
    action: 'folio.receipt.render',
    entity: 'folio_payment',
    entityId: p.id,
    after: { number, format, fileId: out.fileId },
  });
  return { number, format, fileId: out.fileId, url };
}
