import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';

import { formatMoney, money } from '@hm/shared';

import { mePatch, mePost, meGet, newIdempotencyKey, qk } from '../../api/portal';
import type { DepositMethod, MyReservation } from '../../api/portal';
import { useApiError } from '../../auth/useApiError';
import { DateField } from '../../components/DateField';
import { AccountShell, shortDate } from './AccountShell';

type Scope = 'upcoming' | 'past';

export function ReservationsPage() {
  const { t, i18n } = useTranslation('account');
  const [scope, setScope] = useState<Scope>('upcoming');
  const q = useQuery({
    queryKey: qk.reservations(scope),
    queryFn: () => meGet<{ items: MyReservation[] }>(`/reservations?scope=${scope}`),
  });
  const toMessage = useApiError();
  return (
    <AccountShell title={t('reservations.title')}>
      <div className="tabs" role="group" aria-label={t('reservations.scope')}>
        {(['upcoming', 'past'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`tab ${scope === s ? 'tab-on' : ''}`}
            aria-pressed={scope === s}
            onClick={() => setScope(s)}
          >
            {t(`reservations.${s}`)}
          </button>
        ))}
      </div>
      {q.isLoading ? <p aria-live="polite">{t('loading')}</p> : null}
      {q.error ? (
        <p className="form-error" role="alert">
          {toMessage(q.error)}
        </p>
      ) : null}
      {q.data && !q.data.items.length ? <p>{t('reservations.empty')}</p> : null}
      <ul className="cards">
        {q.data?.items.map((r) => (
          <li key={r.id} className="card">
            <div>
              <h2 className="card-title">
                <Link to={`/account/reservations/${r.id}`}>{r.number}</Link>
              </h2>
              <p>
                {shortDate(r.arrival, i18n.language)} → {shortDate(r.departure, i18n.language)} ·{' '}
                {r.rooms.map((x) => x.roomType).join(', ')}
              </p>
            </div>
            <div className="card-side">
              <span className="badge">{t(`status.${r.status}`)}</span>
              <strong>{formatMoney(money(r.total, r.currency))}</strong>
            </div>
          </li>
        ))}
      </ul>
    </AccountShell>
  );
}

interface Quote {
  arrival: string;
  departure: string;
  currency: string;
  currentTotal: number;
  newTotal: number;
  difference: number;
}
interface Preview {
  penalty: number;
  currency: string;
}

export function ReservationDetailPage() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation('account');
  const toMessage = useApiError();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: qk.reservation(id),
    queryFn: () => meGet<MyReservation>(`/reservations/${id}`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: qk.all });
  const r = q.data;

  return (
    <AccountShell title={r ? r.number : t('reservations.title')}>
      <p>
        <Link className="text-link" to="/account/reservations">
          {t('reservations.back')}
        </Link>
      </p>
      {q.isLoading ? <p aria-live="polite">{t('loading')}</p> : null}
      {q.error ? (
        <p className="form-error" role="alert">
          {toMessage(q.error)}
        </p>
      ) : null}
      {r ? (
        <>
          <dl className="profile-list">
            <div>
              <dt>{t('reservations.status')}</dt>
              <dd>
                <span className="badge">{t(`status.${r.status}`)}</span>
              </dd>
            </div>
            <div>
              <dt>{t('reservations.dates')}</dt>
              <dd>
                {shortDate(r.arrival, i18n.language)} → {shortDate(r.departure, i18n.language)}
              </dd>
            </div>
            <div>
              <dt>{t('reservations.guests')}</dt>
              <dd>{t('reservations.occupancy', { adults: r.adults, children: r.children })}</dd>
            </div>
            <div>
              <dt>{t('reservations.rooms')}</dt>
              <dd>{r.rooms.map((x) => x.roomType).join(', ')}</dd>
            </div>
            <div>
              <dt>{t('reservations.total')}</dt>
              <dd>{formatMoney(money(r.total, r.currency))}</dd>
            </div>
            {r.expiresAt && r.status === 'PENDING' ? (
              <div>
                <dt>{t('reservations.holdUntil')}</dt>
                <dd>{shortDate(r.expiresAt, i18n.language)}</dd>
              </div>
            ) : null}
          </dl>
          {r.deposits.length ? (
            <>
              <h2 className="section-title">{t('reservations.deposits')}</h2>
              <ul className="cards">
                {r.deposits.map((d) => (
                  <li key={d.id} className="card">
                    <div>
                      <p>
                        {formatMoney(money(d.amount, d.currency))} · {t(`methods.${d.method}`)}
                      </p>
                      {d.rejectReason ? <p className="field-error">{d.rejectReason}</p> : null}
                    </div>
                    <span className="badge">{t(`deposit.${d.status}`)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {r.canDeclareDeposit ? <DeclareDeposit reservation={r} onDone={refresh} /> : null}
          {r.canModify ? <Modify reservation={r} onDone={refresh} /> : null}
          {r.canCancel ? <Cancel reservation={r} onDone={refresh} /> : null}
        </>
      ) : null}
    </AccountShell>
  );
}

function DeclareDeposit({
  reservation,
  onDone,
}: {
  reservation: MyReservation;
  onDone: () => void;
}) {
  const { t } = useTranslation('account');
  const toMessage = useApiError();
  // A CONFIRMED stay only takes a complementary deposit (the part still due).
  const complement = reservation.status === 'CONFIRMED';
  const [method, setMethod] = useState<DepositMethod>('MIXX');
  const [reference, setReference] = useState('');
  const key = useRef(newIdempotencyKey());
  const m = useMutation({
    mutationFn: () =>
      mePost(`/reservations/${reservation.id}/deposits`, { method, reference }, key.current),
    onSuccess: () => {
      key.current = newIdempotencyKey();
      setReference('');
      onDone();
    },
  });
  return (
    <form
      className="panel"
      aria-label={t(complement ? 'deposit.complement' : 'deposit.declare')}
      onSubmit={(e) => {
        e.preventDefault();
        if (reference.trim().length >= 3) m.mutate();
      }}
    >
      <h2 className="section-title">{t(complement ? 'deposit.complement' : 'deposit.declare')}</h2>
      {complement ? (
        <p>
          {t('deposit.due', {
            amount: formatMoney(money(reservation.depositDue, reservation.currency)),
          })}
        </p>
      ) : null}
      <div className="field">
        <label htmlFor="dep-method">{t('deposit.method')}</label>
        <select
          id="dep-method"
          value={method}
          onChange={(e) => setMethod(e.target.value as DepositMethod)}
        >
          {(['MIXX', 'MOOV_MONEY', 'BANK_TRANSFER'] as const).map((x) => (
            <option key={x} value={x}>
              {t(`methods.${x}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="dep-ref">{t('deposit.reference')}</label>
        <input id="dep-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
      </div>
      {m.error ? (
        <p className="form-error" role="alert">
          {toMessage(m.error)}
        </p>
      ) : null}
      <button
        type="submit"
        className="button"
        disabled={m.isPending || reference.trim().length < 3}
      >
        {t(complement ? 'deposit.submitComplement' : 'deposit.submit')}
      </button>
    </form>
  );
}

function Modify({ reservation, onDone }: { reservation: MyReservation; onDone: () => void }) {
  const { t } = useTranslation('account');
  const toMessage = useApiError();
  const [arrival, setArrival] = useState(reservation.arrival);
  const [departure, setDeparture] = useState(reservation.departure);
  const [adults, setAdults] = useState(reservation.adults);
  const [quote, setQuote] = useState<Quote | null>(null);
  const body = { arrival, departure, adults };
  const get = useMutation({
    mutationFn: () =>
      meGet<Quote>(
        `/reservations/${reservation.id}/quote?arrival=${arrival}&departure=${departure}&adults=${adults}`,
      ),
    onSuccess: setQuote,
  });
  const apply = useMutation({
    mutationFn: () => mePatch(`/reservations/${reservation.id}`, body),
    onSuccess: () => {
      setQuote(null);
      onDone();
    },
  });
  const err = get.error ?? apply.error;
  return (
    <form
      className="panel"
      aria-label={t('modify.title')}
      onSubmit={(e) => {
        e.preventDefault();
        get.mutate();
      }}
    >
      <h2 className="section-title">{t('modify.title')}</h2>
      <div className="field">
        <label htmlFor="m-arrival">{t('modify.arrival')}</label>
        <DateField
          id="m-arrival"
          value={arrival}
          onChange={(v) => (setQuote(null), setArrival(v))}
        />
      </div>
      <div className="field">
        <label htmlFor="m-departure">{t('modify.departure')}</label>
        <DateField
          id="m-departure"
          value={departure}
          onChange={(v) => (setQuote(null), setDeparture(v))}
        />
      </div>
      <div className="field">
        <label htmlFor="m-adults">{t('modify.adults')}</label>
        <input
          id="m-adults"
          type="number"
          min={1}
          max={10}
          value={adults}
          onChange={(e) => (setQuote(null), setAdults(Number(e.target.value)))}
        />
      </div>
      {err ? (
        <p className="form-error" role="alert">
          {toMessage(err)}
        </p>
      ) : null}
      {quote ? (
        <p className="notice notice-ok">
          {t('modify.quote', {
            current: formatMoney(money(quote.currentTotal, quote.currency)),
            next: formatMoney(money(quote.newTotal, quote.currency)),
          })}
        </p>
      ) : null}
      {quote ? (
        <button
          type="button"
          className="button"
          disabled={apply.isPending}
          onClick={() => apply.mutate()}
        >
          {t('modify.apply')}
        </button>
      ) : (
        <button type="submit" className="button button-ghost" disabled={get.isPending}>
          {t('modify.preview')}
        </button>
      )}
    </form>
  );
}

function Cancel({ reservation, onDone }: { reservation: MyReservation; onDone: () => void }) {
  const { t } = useTranslation('account');
  const toMessage = useApiError();
  const [open, setOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const preview = useQuery({
    queryKey: ['me', 'cancellation', reservation.id],
    queryFn: () => meGet<Preview>(`/reservations/${reservation.id}/cancellation`),
    enabled: open,
  });
  const penalty = preview.data?.penalty ?? 0;
  const cancel = useMutation({
    mutationFn: () => mePost(`/reservations/${reservation.id}/cancel`, { acceptPenalty: penalty }),
    onSuccess: onDone,
  });
  if (!open)
    return (
      <p>
        <button type="button" className="button button-ghost" onClick={() => setOpen(true)}>
          {t('cancel.start')}
        </button>
      </p>
    );
  return (
    <div className="panel" role="group" aria-label={t('cancel.title')}>
      <h2 className="section-title">{t('cancel.title')}</h2>
      {preview.isLoading ? <p aria-live="polite">{t('loading')}</p> : null}
      {preview.data ? (
        penalty > 0 ? (
          <>
            <p className="notice">
              {t('cancel.fee', { fee: formatMoney(money(penalty, preview.data.currency)) })}
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              {t('cancel.accept')}
            </label>
          </>
        ) : (
          <p>{t('cancel.free')}</p>
        )
      ) : null}
      {preview.error || cancel.error ? (
        <p className="form-error" role="alert">
          {toMessage(preview.error ?? cancel.error)}
        </p>
      ) : null}
      <button
        type="button"
        className="button"
        disabled={!preview.data || cancel.isPending || (penalty > 0 && !accepted)}
        onClick={() => cancel.mutate()}
      >
        {t('cancel.confirm')}
      </button>{' '}
      <button type="button" className="button button-ghost" onClick={() => setOpen(false)}>
        {t('cancel.keep')}
      </button>
    </div>
  );
}
