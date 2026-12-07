import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { z } from 'zod';

import { formatMoney, money } from '@hm/shared';
import { ApiError, useSessionStore } from '@hm/ui/core';

import {
  getBookingQuote,
  createBooking,
  createRequest,
  currentLang,
  getAvailability,
  newIdempotencyKey,
  uploadReceipt,
  useSite,
} from '../../api/portal';
import type {
  Availability,
  AvailabilityItem,
  BookingBody,
  BookingResult,
  DepositMethod,
  TaxLine,
} from '../../api/portal';
import { useMeStore } from '../../auth/session';
import { useApiError } from '../../auth/useApiError';
import { shortDate } from '../../lib/dates';
import './booking.css';
import { CaptchaWidget } from '../../components/CaptchaWidget';

export interface Search {
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
}

const email = z.string().trim().email('booking:validation.email');
const required = z.string().trim().min(1, 'booking:validation.required').max(80);
const phone = z
  .string()
  .trim()
  .regex(/^(\+?[0-9][0-9 ()-]{5,19})?$/, 'booking:validation.phone');

const contactSchema = z
  .object({
    firstName: required,
    lastName: required,
    email,
    phone,
    notes: z.string().trim().max(1000).optional(),
    paymentMode: z.enum(['AT_HOTEL', 'DEPOSIT']),
    method: z.enum(['MIXX', 'MOOV_MONEY', 'BANK_TRANSFER']).optional(),
    reference: z.string().trim().max(100).optional(),
    website: z.string().max(200).optional(),
  })
  .superRefine((v, c) => {
    if (v.paymentMode !== 'DEPOSIT') return;
    if (!v.method)
      c.addIssue({ code: 'custom', path: ['method'], message: 'booking:validation.required' });
    if (!v.reference || v.reference.length < 3)
      c.addIssue({ code: 'custom', path: ['reference'], message: 'booking:validation.reference' });
  });
type ContactValues = z.infer<typeof contactSchema>;

const requestSchema = z.object({
  firstName: required,
  lastName: required,
  email,
  phone,
  message: z.string().trim().max(1500).optional(),
  website: z.string().max(200).optional(),
});
type RequestValues = z.infer<typeof requestSchema>;

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  const { t } = useTranslation();
  return message ? (
    <p id={`${id}-error`} className="field-error" role="alert">
      {t(message)}
    </p>
  ) : null;
}

/** HT, every tax, TTC: the figures the server computed (same as the stored reservation). */
function PriceSummary({
  subtotal,
  taxes,
  extras,
  total,
  currency,
}: {
  subtotal: number;
  taxes: TaxLine[];
  extras: { code: string; label: string; qty: number; amount: number }[];
  total: number;
  currency: string;
}) {
  const { t } = useTranslation();
  return (
    <dl className="price-summary" aria-label={t('booking:price.summary')}>
      <div>
        <dt>{t('booking:price.net')}</dt>
        <dd>{formatMoney(money(subtotal, currency))}</dd>
      </div>
      {taxes
        .filter((x) => x.amount !== 0)
        .map((x) => (
          <div key={x.code}>
            <dt>{x.name}</dt>
            <dd>{formatMoney(money(x.amount, currency))}</dd>
          </div>
        ))}
      {extras.map((x) => (
        <div key={x.code}>
          <dt>
            {x.label}
            {x.qty > 1 ? ` × ${x.qty}` : ''}
          </dt>
          <dd>{formatMoney(money(x.amount, currency))}</dd>
        </div>
      ))}
      <div className="price-total">
        <dt>{t('booking:price.total')}</dt>
        <dd>{formatMoney(money(total, currency))}</dd>
      </div>
    </dl>
  );
}

const aria = (id: string, message: string | undefined) => ({
  id,
  'aria-invalid': message ? (true as const) : undefined,
  'aria-describedby': message ? `${id}-error` : undefined,
});

/** The search result: choose a unit, then who you are and how you pay, then the confirmation. */
export function BookingFlow({ search }: { search: Search }) {
  const { t } = useTranslation();
  const { site, status } = useSite();
  // Wait for the plan before asking for availability (the request form never needs it).
  if (status === 'pending')
    return (
      <p className="flow-note" aria-live="polite">
        {t('booking:loading')}
      </p>
    );
  if (site && !site.features.booking) return <RequestForm search={search} />;
  return <OnlineBooking search={search} />;
}

function OnlineBooking({ search }: { search: Search }) {
  const { t } = useTranslation();
  const toMessage = useApiError();
  const avail = useQuery({
    queryKey: ['availability', search],
    queryFn: () =>
      getAvailability({
        arrival: search.checkIn,
        departure: search.checkOut,
        adults: search.adults,
        children: search.children,
      }),
    retry: false,
  });
  const [chosen, setChosen] = useState<{ item: AvailabilityItem; ratePlanId: string } | null>(null);
  const [done, setDone] = useState<BookingResult | null>(null);

  if (avail.isLoading)
    return (
      <p className="flow-note" aria-live="polite">
        {t('booking:loading')}
      </p>
    );
  // The plan has no online booking (402): fall back to a non-binding request.
  if (avail.error instanceof ApiError && avail.error.status === 402)
    return <RequestForm search={search} />;
  if (avail.error)
    return (
      <p className="form-error" role="alert">
        {toMessage(avail.error)}
      </p>
    );
  const data = avail.data as Availability;
  if (done) return <Confirmation result={done} availability={data} />;
  if (chosen)
    return (
      <ContactStep
        search={search}
        availability={data}
        chosen={chosen}
        onBack={() => setChosen(null)}
        onDone={setDone}
      />
    );
  return (
    <Results availability={data} onChoose={(item, ratePlanId) => setChosen({ item, ratePlanId })} />
  );
}

function Results({
  availability,
  onChoose,
}: {
  availability: Availability;
  onChoose: (item: AvailabilityItem, ratePlanId: string) => void;
}) {
  const { t } = useTranslation();
  if (!availability.items.length)
    return (
      <p className="flow-note" aria-live="polite">
        {t('booking:none')}
      </p>
    );
  return (
    <section aria-labelledby="results-title" className="flow">
      <h2 id="results-title" className="section-title">
        {t('booking:results.title')}
      </h2>
      <ul className="flow-list">
        {availability.items.map((item) => {
          const plan = item.ratePlans[0]!;
          const perNight = Math.round(plan.total / Math.max(1, availability.nights));
          return (
            <li key={item.roomTypeId} className="flow-card">
              <div>
                <h3>{item.name}</h3>
                {item.description ? <p>{item.description}</p> : null}
                <p className="unit-meta">
                  {t('home:accommodations.sleeps', { count: item.maxAdults })}
                  {item.sizeM2 ? ` · ${t('home:accommodations.surface', { n: item.sizeM2 })}` : ''}
                </p>
              </div>
              <div className="flow-side">
                <p className="flow-price">
                  <strong>{formatMoney(money(plan.total, plan.currency))}</strong>
                  <span>
                    {t('booking:results.total', { nights: availability.nights })} ·{' '}
                    {formatMoney(money(perNight, plan.currency))}{' '}
                    {t('home:accommodations.perNight')}
                  </span>
                </p>
                <button
                  type="button"
                  className="button"
                  onClick={() => onChoose(item, plan.ratePlanId)}
                  aria-label={t('booking:results.choose', { name: item.name })}
                >
                  {t('booking:results.chooseShort')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ContactStep({
  search,
  availability,
  chosen,
  onBack,
  onDone,
}: {
  search: Search;
  availability: Availability;
  chosen: { item: AvailabilityItem; ratePlanId: string };
  onBack: () => void;
  onDone: (r: BookingResult) => void;
}) {
  const { t, i18n } = useTranslation();
  const toMessage = useApiError();
  const me = useMeStore((s) => s.me);
  const signedIn = useSessionStore((s) => s.status === 'authenticated') && !!me;
  const { options } = availability;
  const plan = chosen.item.ratePlans.find((p) => p.ratePlanId === chosen.ratePlanId)!;
  const depositOnly = options.deposit.required;
  const canDeposit = options.deposit.methods.length > 0;
  const form = useForm<ContactValues>({
    resolver: zodResolver(contactSchema),
    defaultValues: {
      firstName: me?.guest.firstName ?? '',
      lastName: me?.guest.lastName ?? '',
      email: me?.account.email ?? '',
      phone: me?.guest.phone ?? '',
      notes: '',
      paymentMode: depositOnly && canDeposit ? 'DEPOSIT' : 'AT_HOTEL',
      method: options.deposit.methods[0],
      reference: '',
      website: '',
    },
  });
  const errors = form.formState.errors;
  const mode = form.watch('paymentMode');
  const method = form.watch('method') as DepositMethod | undefined;
  const [extras, setExtras] = useState<string[]>([]);
  const [receipt, setReceipt] = useState<{ id: string; name: string } | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | undefined>(undefined);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  // Total and deposit priced by the server with the chosen services (the amounts it will record).
  const quote = useQuery({
    queryKey: ['booking-quote', availability.propertyId, search, chosen.item.roomTypeId, chosen.ratePlanId, extras],
    queryFn: () =>
      getBookingQuote({
        propertyId: availability.propertyId,
        arrival: search.checkIn,
        departure: search.checkOut,
        adults: search.adults,
        children: search.children,
        roomTypeId: chosen.item.roomTypeId,
        ratePlanId: chosen.ratePlanId,
        extras,
      }),
    enabled: options.extras.length > 0,
    placeholderData: (prev) => prev,
  });
  const q = quote.data && quote.data.extras.length === extras.length ? quote.data : null;
  const depositAmount = q?.depositAmount ?? plan.depositAmount;
  const grandTotal = q?.total ?? plan.total;

  const upload = useMutation({
    mutationFn: (file: File) => uploadReceipt(file),
    onSuccess: (r, file) => {
      setReceipt({ id: r.fileId, name: file.name });
      setReceiptError(null);
    },
    onError: (e) => setReceiptError(toMessage(e)),
  });

  const submit = useMutation({
    mutationFn: (body: BookingBody) => {
      // Same payload => same key (a retry never books twice); a changed payload gets a new key.
      const serialized = JSON.stringify(body);
      if (attempt.current?.body !== serialized)
        attempt.current = { body: serialized, key: newIdempotencyKey() };
      return createBooking(body, attempt.current.key);
    },
    onSuccess: onDone,
  });

  const onSubmit = form.handleSubmit((v) => {
    const body: BookingBody = {
      propertyId: availability.propertyId,
      arrival: search.checkIn,
      departure: search.checkOut,
      rooms: [
        {
          roomTypeId: chosen.item.roomTypeId,
          ratePlanId: chosen.ratePlanId,
          adults: search.adults,
          children: search.children,
        },
      ],
      ...(signedIn
        ? {}
        : {
            guest: {
              firstName: v.firstName,
              lastName: v.lastName,
              email: v.email,
              ...(v.phone ? { phone: v.phone } : {}),
            },
          }),
      extras,
      ...(v.notes ? { notes: v.notes } : {}),
      payment:
        v.paymentMode === 'DEPOSIT'
          ? {
              mode: 'DEPOSIT',
              deposit: {
                method: v.method as DepositMethod,
                reference: v.reference ?? '',
                ...(receipt ? { attachmentFileId: receipt.id } : {}),
              },
            }
          : { mode: 'AT_HOTEL' },
      locale: currentLang(),
      ...(v.website ? { website: v.website } : {}),
      ...(captchaToken ? { captchaToken } : {}),
    };
    submit.mutate(body);
  });

  return (
    <section aria-labelledby="contact-title" className="flow">
      <h2 id="contact-title" className="section-title">
        {t('booking:contact.title')}
      </h2>
      <p className="flow-recap">
        {t('booking:contact.recap', {
          name: chosen.item.name,
          checkIn: shortDate(search.checkIn, i18n.language),
          checkOut: shortDate(search.checkOut, i18n.language),
          total: formatMoney(money(plan.total, plan.currency)),
        })}{' '}
        <button type="button" className="text-link" onClick={onBack}>
          {t('booking:contact.change')}
        </button>
      </p>
      <PriceSummary
        subtotal={plan.subtotal}
        taxes={plan.taxes}
        extras={q?.extras ?? []}
        total={grandTotal}
        currency={plan.currency}
      />
      <form
        noValidate
        onSubmit={onSubmit}
        className="flow-form"
        aria-label={t('booking:contact.title')}
      >
        {signedIn ? (
          <p className="notice notice-ok">
            {t('booking:contact.signedIn', { name: me?.guest.firstName ?? '' })}
          </p>
        ) : (
          <fieldset>
            <legend>{t('booking:contact.you')}</legend>
            <p className="flow-hint">
              {t('booking:contact.haveAccount')}{' '}
              <Link className="text-link" to="/account/login" state={{ from: '/booking' }}>
                {t('booking:contact.signIn')}
              </Link>
            </p>
            <div className="field">
              <label htmlFor="b-first">{t('auth:fields.firstName')}</label>
              <input
                autoComplete="given-name"
                {...aria('b-first', errors.firstName?.message)}
                {...form.register('firstName')}
              />
              <FieldError id="b-first" message={errors.firstName?.message} />
            </div>
            <div className="field">
              <label htmlFor="b-last">{t('auth:fields.lastName')}</label>
              <input
                autoComplete="family-name"
                {...aria('b-last', errors.lastName?.message)}
                {...form.register('lastName')}
              />
              <FieldError id="b-last" message={errors.lastName?.message} />
            </div>
            <div className="field">
              <label htmlFor="b-email">{t('auth:fields.email')}</label>
              <input
                type="email"
                autoComplete="email"
                {...aria('b-email', errors.email?.message)}
                {...form.register('email')}
              />
              <FieldError id="b-email" message={errors.email?.message} />
            </div>
            <div className="field">
              <label htmlFor="b-phone">{t('auth:fields.phone')}</label>
              <input
                type="tel"
                autoComplete="tel"
                inputMode="tel"
                {...aria('b-phone', errors.phone?.message)}
                {...form.register('phone')}
              />
              <FieldError id="b-phone" message={errors.phone?.message} />
            </div>
          </fieldset>
        )}

        {options.extras.length ? (
          <fieldset>
            <legend>{t('booking:contact.extras')}</legend>
            {options.extras.map((x) => (
              <label key={x.code} className="check">
                <input
                  type="checkbox"
                  checked={extras.includes(x.code)}
                  onChange={(e) =>
                    setExtras((cur) =>
                      e.target.checked ? [...cur, x.code] : cur.filter((c) => c !== x.code),
                    )
                  }
                />
                {x.label}{' '}
                <span className="flow-hint">
                  {formatMoney(money(x.unitPrice, plan.currency))} · {t(`booking:units.${x.unit}`)}
                </span>
              </label>
            ))}
            <p className="flow-hint">{t('booking:contact.extrasHint')}</p>
          </fieldset>
        ) : null}

        <div className="field">
          <label htmlFor="b-notes">{t('booking:contact.notes')}</label>
          <textarea id="b-notes" rows={3} maxLength={1000} {...form.register('notes')} />
        </div>

        <fieldset>
          <legend>{t('booking:payment.title')}</legend>
          {!depositOnly ? (
            <label className="check">
              <input type="radio" value="AT_HOTEL" {...form.register('paymentMode')} />
              {t('booking:payment.atHotel')}
            </label>
          ) : null}
          {canDeposit ? (
            <label className="check">
              <input type="radio" value="DEPOSIT" {...form.register('paymentMode')} />
              {t('booking:payment.deposit', {
                percent: options.deposit.percent,
                amount: formatMoney(money(depositAmount, plan.currency)),
              })}
            </label>
          ) : null}
          {mode === 'DEPOSIT' ? (
            <div className="deposit-box">
              <div className="field">
                <label htmlFor="b-method">{t('booking:payment.method')}</label>
                <select id="b-method" {...form.register('method')}>
                  {options.deposit.methods.map((m) => (
                    <option key={m} value={m}>
                      {t(`booking:methods.${m}`)}
                    </option>
                  ))}
                </select>
              </div>
              {method && options.deposit.instructions[method] ? (
                <p className="flow-hint">{options.deposit.instructions[method]}</p>
              ) : null}
              <div className="field">
                <label htmlFor="b-ref">{t('booking:payment.reference')}</label>
                <input
                  {...aria('b-ref', errors.reference?.message)}
                  {...form.register('reference')}
                />
                <FieldError id="b-ref" message={errors.reference?.message} />
              </div>
              <div className="field">
                <label htmlFor="b-file">{t('booking:payment.receipt')}</label>
                <input
                  id="b-file"
                  type="file"
                  accept="image/jpeg,image/png,application/pdf"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) upload.mutate(f);
                  }}
                />
                {receipt ? (
                  <p className="flow-hint">
                    {t('booking:payment.attached', { name: receipt.name })}
                  </p>
                ) : null}
                {receiptError ? (
                  <p className="field-error" role="alert">
                    {receiptError}
                  </p>
                ) : null}
              </div>
              <p className="flow-hint">
                {t('booking:payment.declareHint', { hours: options.holdHours })}
              </p>
            </div>
          ) : (
            <p className="flow-hint">
              {t('booking:payment.holdHint', { hours: options.holdHours })}
            </p>
          )}
        </fieldset>

        {/* Honeypot: invisible to people and assistive technology, bots fill it. */}
        <div className="hp" aria-hidden="true">
          <label htmlFor="b-site">Website</label>
          <input id="b-site" tabIndex={-1} autoComplete="off" {...form.register('website')} />
        </div>
        <CaptchaWidget onToken={setCaptchaToken} />

        {submit.error ? (
          <p className="form-error" role="alert">
            {toMessage(submit.error)}
          </p>
        ) : null}
        <button type="submit" className="button" disabled={submit.isPending}>
          {t('booking:contact.submit')}
        </button>
      </form>
    </section>
  );
}

function Confirmation({
  result,
  availability,
}: {
  result: BookingResult;
  availability: Availability;
}) {
  const { t, i18n } = useTranslation();
  const r = result.reservation;
  const until = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(new Date(r.expiresAt));
  return (
    <section aria-labelledby="done-title" className="flow flow-done">
      <h2 id="done-title" className="section-title" tabIndex={-1} ref={(n) => n?.focus()}>
        {t('booking:done.title')}
      </h2>
      <p>
        {t('booking:done.number')} <strong>{r.number}</strong>
      </p>
      <p>
        {t('booking:done.stay', {
          checkIn: shortDate(r.arrival, i18n.language),
          checkOut: shortDate(r.departure, i18n.language),
        })}{' '}
        · <strong>{formatMoney(money(r.total, r.currency))}</strong>
      </p>
      <PriceSummary
        subtotal={r.subtotal}
        taxes={r.taxes}
        extras={r.extras ?? []}
        total={r.total}
        currency={r.currency}
      />
      <p className="notice notice-ok">
        {result.deposit
          ? t('booking:done.depositDeclared', {
              amount: formatMoney(money(result.deposit.amount, r.currency)),
            })
          : t('booking:done.atHotel')}{' '}
        {t('booking:done.hold', { until, hours: availability.options.holdHours })}
      </p>
      <p>{t('booking:done.email')}</p>
      <p className="auth-actions">
        <Link className="button" to="/account/reservations">
          {t('booking:done.follow')}
        </Link>
      </p>
    </section>
  );
}

/** Standard plan: a non-binding request, no unit, no price, no payment. */
export function RequestForm({ search }: { search: Search }) {
  const { t } = useTranslation();
  const toMessage = useApiError();
  const me = useMeStore((s) => s.me);
  const key = useRef(newIdempotencyKey());
  const [sent, setSent] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | undefined>(undefined);
  const form = useForm<RequestValues>({
    resolver: zodResolver(requestSchema),
    defaultValues: {
      firstName: me?.guest.firstName ?? '',
      lastName: me?.guest.lastName ?? '',
      email: me?.account.email ?? '',
      phone: me?.guest.phone ?? '',
      message: '',
      website: '',
    },
  });
  const errors = form.formState.errors;
  const send = useMutation({
    mutationFn: (v: RequestValues) =>
      createRequest(
        {
          arrival: search.checkIn,
          departure: search.checkOut,
          adults: search.adults,
          children: search.children,
          firstName: v.firstName,
          lastName: v.lastName,
          email: v.email,
          ...(v.phone ? { phone: v.phone } : {}),
          ...(v.message ? { message: v.message } : {}),
          ...(v.website ? { website: v.website } : {}),
          ...(captchaToken ? { captchaToken } : {}),
          locale: currentLang(),
        },
        key.current,
      ),
    onSuccess: () => setSent(true),
  });
  if (sent)
    return (
      <section className="flow flow-done" aria-labelledby="req-done">
        <h2 id="req-done" className="section-title" tabIndex={-1} ref={(n) => n?.focus()}>
          {t('booking:request.doneTitle')}
        </h2>
        <p className="notice notice-ok">{t('booking:request.done')}</p>
      </section>
    );
  return (
    <section className="flow" aria-labelledby="req-title">
      <h2 id="req-title" className="section-title">
        {t('booking:request.title')}
      </h2>
      <p className="flow-hint">{t('booking:request.lead')}</p>
      <form
        noValidate
        className="flow-form"
        aria-label={t('booking:request.title')}
        onSubmit={form.handleSubmit((v) => send.mutate(v))}
      >
        <div className="field">
          <label htmlFor="r-first">{t('auth:fields.firstName')}</label>
          <input
            autoComplete="given-name"
            {...aria('r-first', errors.firstName?.message)}
            {...form.register('firstName')}
          />
          <FieldError id="r-first" message={errors.firstName?.message} />
        </div>
        <div className="field">
          <label htmlFor="r-last">{t('auth:fields.lastName')}</label>
          <input
            autoComplete="family-name"
            {...aria('r-last', errors.lastName?.message)}
            {...form.register('lastName')}
          />
          <FieldError id="r-last" message={errors.lastName?.message} />
        </div>
        <div className="field">
          <label htmlFor="r-email">{t('auth:fields.email')}</label>
          <input
            type="email"
            autoComplete="email"
            {...aria('r-email', errors.email?.message)}
            {...form.register('email')}
          />
          <FieldError id="r-email" message={errors.email?.message} />
        </div>
        <div className="field">
          <label htmlFor="r-phone">{t('auth:fields.phone')}</label>
          <input
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            {...aria('r-phone', errors.phone?.message)}
            {...form.register('phone')}
          />
          <FieldError id="r-phone" message={errors.phone?.message} />
        </div>
        <div className="field">
          <label htmlFor="r-msg">{t('booking:request.message')}</label>
          <textarea id="r-msg" rows={4} maxLength={1500} {...form.register('message')} />
        </div>
        <div className="hp" aria-hidden="true">
          <label htmlFor="r-site">Website</label>
          <input id="r-site" tabIndex={-1} autoComplete="off" {...form.register('website')} />
        </div>
        <CaptchaWidget onToken={setCaptchaToken} />
        {send.error ? (
          <p className="form-error" role="alert">
            {toMessage(send.error)}
          </p>
        ) : null}
        <button type="submit" className="button" disabled={send.isPending}>
          {t('booking:request.submit')}
        </button>
      </form>
    </section>
  );
}
