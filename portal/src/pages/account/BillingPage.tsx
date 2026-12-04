import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { formatMoney, money } from '@hm/shared';

import { meGet, qk, useFeatures } from '../../api/portal';
import type { Invoice, Payment } from '../../api/portal';
import { useApiError } from '../../auth/useApiError';
import { AccountShell, shortDate } from './AccountShell';

interface Loyalty {
  enrolled: boolean;
  balance?: number;
  tier?: { name: string } | null;
  program?: { name?: string } | null;
}

/** Invoices (signed PDF link), payments and, when the plan has it, loyalty points. */
export function BillingPage() {
  const { t, i18n } = useTranslation('account');
  const toMessage = useApiError();
  const features = useFeatures();
  const invoices = useQuery({
    queryKey: qk.invoices,
    queryFn: () => meGet<{ items: Invoice[] }>('/invoices'),
  });
  const payments = useQuery({
    queryKey: qk.payments,
    queryFn: () => meGet<{ items: Payment[] }>('/payments'),
  });
  const loyalty = useQuery({
    queryKey: qk.loyalty,
    queryFn: () => meGet<Loyalty>('/loyalty'),
    enabled: features.loyalty,
    retry: false,
  });
  const pdf = useMutation({
    mutationFn: (id: string) => meGet<{ url: string }>(`/invoices/${id}/pdf`),
    onSuccess: (r) => {
      window.open(r.url, '_blank', 'noopener');
    },
  });

  return (
    <AccountShell title={t('billing.title')}>
      {pdf.error ? (
        <p className="form-error" role="alert">
          {toMessage(pdf.error)}
        </p>
      ) : null}
      <h2 className="section-title">{t('billing.invoices')}</h2>
      {invoices.data && !invoices.data.items.length ? <p>{t('billing.noInvoices')}</p> : null}
      <ul className="cards">
        {invoices.data?.items.map((i) => (
          <li key={i.id} className="card">
            <div>
              <p>
                <strong>{i.number}</strong> · {shortDate(i.issueDate, i18n.language)}
              </p>
              <p>{formatMoney(money(i.total, i.currency))}</p>
            </div>
            <button
              type="button"
              className="button button-ghost"
              onClick={() => pdf.mutate(i.id)}
              aria-label={t('billing.download', { number: i.number })}
            >
              {t('billing.pdf')}
            </button>
          </li>
        ))}
      </ul>

      <h2 className="section-title">{t('billing.payments')}</h2>
      {payments.data && !payments.data.items.length ? <p>{t('billing.noPayments')}</p> : null}
      <ul className="cards">
        {payments.data?.items.map((p) => (
          <li key={p.id} className="card">
            <div>
              <p>
                {formatMoney(money(p.amount, p.currency))} · {p.method}
              </p>
              <p>
                {shortDate(p.at, i18n.language)}
                {p.receiptNumber ? ` · ${p.receiptNumber}` : ''}
                {p.isDeposit ? ` · ${t('billing.deposit')}` : ''}
              </p>
            </div>
          </li>
        ))}
      </ul>

      {features.loyalty ? (
        <>
          <h2 className="section-title">{t('billing.loyalty')}</h2>
          {loyalty.data?.enrolled ? (
            <p>
              {t('billing.points', { count: loyalty.data.balance ?? 0 })}
              {loyalty.data.tier ? ` · ${loyalty.data.tier.name}` : ''}
            </p>
          ) : (
            <p>{t('billing.notEnrolled')}</p>
          )}
        </>
      ) : null}
    </AccountShell>
  );
}
