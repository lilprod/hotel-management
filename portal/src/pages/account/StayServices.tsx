import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { formatMoney, money } from '@hm/shared';

import { meGet, mePost, newIdempotencyKey } from '../../api/portal';
import type {
  ActivitySlot,
  SpaTreatment,
  StayServices as Services,
  TableOutlet,
} from '../../api/portal';
import { useApiError } from '../../auth/useApiError';

const todayIn = (tz: string) => new Date().toLocaleDateString('en-CA', { timeZone: tz });

function timeIn(iso: string, tz: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(
    new Date(iso),
  );
}

function dayIn(iso: string, tz: string, lang: string) {
  return new Intl.DateTimeFormat(lang, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: tz,
  }).format(new Date(iso));
}

interface PickerProps {
  legend: string;
  slots: { value: string; label: ReactNode }[];
  value: string;
  onChange: (v: string) => void;
  empty: string;
  loading: boolean;
}

/** Slots as large radio buttons (one tap on a phone, keyboard and screen reader friendly). */
function SlotPicker({ legend, slots, value, onChange, empty, loading }: PickerProps) {
  const name = useId();
  return (
    <fieldset className="slots">
      <legend>{legend}</legend>
      {!loading && !slots.length ? <p>{empty}</p> : null}
      <div className="slot-grid">
        {slots.map((s) => (
          <label key={s.value} className={`slot ${value === s.value ? 'slot-on' : ''}`}>
            <input
              type="radio"
              name={name}
              value={s.value}
              checked={value === s.value}
              onChange={() => onChange(s.value)}
            />
            <span>{s.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="panel stay-service" aria-labelledby={id}>
      <h2 className="section-title" id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Outcome({ ok, error }: { ok: string | null; error: unknown }) {
  const toMessage = useApiError();
  return (
    <>
      {error ? (
        <p className="form-error" role="alert">
          {toMessage(error)}
        </p>
      ) : null}
      {ok ? (
        <p className="notice notice-ok" role="status">
          {ok}
        </p>
      ) : null}
    </>
  );
}

interface Ctx {
  tz: string;
}

function SpaFlow({ tz }: Ctx) {
  const { t, i18n } = useTranslation('account');
  const qc = useQueryClient();
  const [serviceId, setServiceId] = useState('');
  const [date, setDate] = useState(() => todayIn(tz));
  const [slot, setSlot] = useState('');
  const [ok, setOk] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const services = useQuery({
    queryKey: ['me', 'spa', 'services', i18n.language],
    queryFn: () =>
      meGet<{ items: SpaTreatment[] }>(`/spa/services?locale=${i18n.language.slice(0, 2)}`),
  });
  const service = services.data?.items.find((x) => x.id === serviceId);
  const slots = useQuery({
    queryKey: ['me', 'spa', 'slots', serviceId, date],
    queryFn: () => meGet<{ slots: string[] }>(`/spa/slots?serviceId=${serviceId}&date=${date}`),
    enabled: !!serviceId && !!date,
  });
  const book = useMutation({
    mutationFn: () =>
      mePost<{ startAt: string }>('/spa/appointments', { serviceId, startAt: slot }, key.current),
    onSuccess: (r) => {
      key.current = newIdempotencyKey();
      setOk(
        t('stay.spa.done', {
          day: dayIn(r.startAt, tz, i18n.language),
          time: timeIn(r.startAt, tz, i18n.language),
        }),
      );
      setSlot('');
      void qc.invalidateQueries({ queryKey: ['me', 'spa', 'slots'] });
    },
  });
  return (
    <Section id="stay-spa" title={t('stay.spa.title')}>
      <div className="field">
        <label htmlFor="spa-service">{t('stay.spa.service')}</label>
        <select
          id="spa-service"
          value={serviceId}
          onChange={(e) => {
            setServiceId(e.target.value);
            setSlot('');
            setOk(null);
          }}
        >
          <option value="">{t('stay.choose')}</option>
          {services.data?.items.map((x) => (
            <option key={x.id} value={x.id}>
              {`${x.name} · ${x.durationMin} min · ${formatMoney(money(x.price, x.currency))}`}
            </option>
          ))}
        </select>
      </div>
      {serviceId ? (
        <>
          <div className="field">
            <label htmlFor="spa-date">{t('stay.date')}</label>
            <input
              id="spa-date"
              type="date"
              min={todayIn(tz)}
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setSlot('');
                setOk(null);
              }}
            />
          </div>
          <SlotPicker
            legend={t('stay.slots')}
            slots={(slots.data?.slots ?? []).map((v) => ({
              value: v,
              label: timeIn(v, tz, i18n.language),
            }))}
            value={slot}
            onChange={setSlot}
            empty={t('stay.noSlots')}
            loading={slots.isLoading}
          />
          <p className="hint">
            {t('stay.spa.billing', {
              price: service ? formatMoney(money(service.price, service.currency)) : '',
            })}
          </p>
          <button
            type="button"
            className="button"
            disabled={!slot || book.isPending}
            onClick={() => book.mutate()}
          >
            {t('stay.confirm')}
          </button>
        </>
      ) : null}
      <Outcome ok={ok} error={book.error} />
    </Section>
  );
}

function TableFlow({ tz }: Ctx) {
  const { t, i18n } = useTranslation('account');
  const qc = useQueryClient();
  const [outletId, setOutletId] = useState('');
  const [date, setDate] = useState(() => todayIn(tz));
  const [partyRaw, setPartyRaw] = useState('2');
  const party = Math.min(20, Math.max(1, Math.floor(Number(partyRaw)) || 1));
  const [slot, setSlot] = useState('');
  const [ok, setOk] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const outlets = useQuery({
    queryKey: ['me', 'restaurant', 'outlets', i18n.language],
    queryFn: () =>
      meGet<{ items: TableOutlet[] }>(`/restaurant/outlets?locale=${i18n.language.slice(0, 2)}`),
  });
  const slots = useQuery({
    queryKey: ['me', 'restaurant', 'slots', outletId, date, party],
    queryFn: () =>
      meGet<{ slots: { startAt: string }[] }>(
        `/restaurant/slots?outletId=${outletId}&date=${date}&partySize=${party}`,
      ),
    enabled: !!outletId && !!date,
  });
  const book = useMutation({
    mutationFn: () =>
      mePost<{ startAt: string }>(
        '/restaurant/bookings',
        { outletId, partySize: party, startAt: slot },
        key.current,
      ),
    onSuccess: (r) => {
      key.current = newIdempotencyKey();
      setOk(
        t('stay.table.done', {
          day: dayIn(r.startAt, tz, i18n.language),
          time: timeIn(r.startAt, tz, i18n.language),
          count: party,
        }),
      );
      setSlot('');
      void qc.invalidateQueries({ queryKey: ['me', 'restaurant', 'slots'] });
    },
  });
  const reset = () => {
    setSlot('');
    setOk(null);
  };
  return (
    <Section id="stay-table" title={t('stay.table.title')}>
      <div className="field">
        <label htmlFor="table-outlet">{t('stay.table.outlet')}</label>
        <select
          id="table-outlet"
          value={outletId}
          onChange={(e) => {
            setOutletId(e.target.value);
            reset();
          }}
        >
          <option value="">{t('stay.choose')}</option>
          {outlets.data?.items.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
      {outletId ? (
        <>
          <div className="field">
            <label htmlFor="table-date">{t('stay.date')}</label>
            <input
              id="table-date"
              type="date"
              min={todayIn(tz)}
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                reset();
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="table-party">{t('stay.table.party')}</label>
            <input
              id="table-party"
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              value={partyRaw}
              onChange={(e) => {
                setPartyRaw(e.target.value);
                reset();
              }}
            />
          </div>
          <SlotPicker
            legend={t('stay.slots')}
            slots={(slots.data?.slots ?? []).map((x) => ({
              value: x.startAt,
              label: timeIn(x.startAt, tz, i18n.language),
            }))}
            value={slot}
            onChange={setSlot}
            empty={t('stay.noSlots')}
            loading={slots.isLoading}
          />
          <button
            type="button"
            className="button"
            disabled={!slot || book.isPending}
            onClick={() => book.mutate()}
          >
            {t('stay.confirm')}
          </button>
        </>
      ) : null}
      <Outcome ok={ok} error={book.error} />
    </Section>
  );
}

function ActivityFlow({ tz }: Ctx) {
  const { t, i18n } = useTranslation('account');
  const qc = useQueryClient();
  const [slotId, setSlotId] = useState('');
  const [peopleRaw, setPeopleRaw] = useState('1');
  const [ok, setOk] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const from = todayIn(tz);
  const to = new Date(Date.now() + 14 * 86_400_000).toLocaleDateString('en-CA', { timeZone: tz });
  const slots = useQuery({
    queryKey: ['me', 'activities', 'slots', from],
    queryFn: () => meGet<{ items: ActivitySlot[] }>(`/activities/slots?from=${from}&to=${to}`),
  });
  const chosen = slots.data?.items.find((x) => x.id === slotId);
  const people = Math.min(
    chosen ? Math.min(20, chosen.remaining) : 1,
    Math.max(1, Math.floor(Number(peopleRaw)) || 1),
  );
  const book = useMutation({
    mutationFn: () =>
      mePost<{ chargedToRoom: boolean }>(
        '/activities/bookings',
        { slotId, participants: people },
        key.current,
      ),
    onSuccess: (r) => {
      key.current = newIdempotencyKey();
      setOk(r.chargedToRoom ? t('stay.activity.doneCharged') : t('stay.activity.done'));
      setSlotId('');
      void qc.invalidateQueries({ queryKey: ['me', 'activities', 'slots'] });
    },
  });
  return (
    <Section id="stay-activity" title={t('stay.activity.title')}>
      <SlotPicker
        legend={t('stay.activity.slots')}
        slots={(slots.data?.items ?? []).map((x) => ({
          value: x.id,
          label: (
            <>
              <strong>{x.name}</strong>
              <br />
              {dayIn(x.startAt, tz, i18n.language)} · {timeIn(x.startAt, tz, i18n.language)}
            </>
          ),
        }))}
        value={slotId}
        onChange={(v) => {
          setSlotId(v);
          setOk(null);
          setPeopleRaw('1');
        }}
        empty={t('stay.noSlots')}
        loading={slots.isLoading}
      />
      {chosen ? (
        <>
          <div className="field">
            <label htmlFor="activity-people">{t('stay.activity.people')}</label>
            <input
              id="activity-people"
              type="number"
              inputMode="numeric"
              min={1}
              max={Math.min(20, chosen.remaining)}
              value={peopleRaw}
              onChange={(e) => setPeopleRaw(e.target.value)}
            />
          </div>
          <p className="hint">
            {t('stay.activity.billing', {
              total: formatMoney(money(chosen.pricePerPerson * people, chosen.currency)),
            })}
          </p>
          <button
            type="button"
            className="button"
            disabled={book.isPending}
            onClick={() => book.mutate()}
          >
            {t('stay.confirm')}
          </button>
        </>
      ) : null}
      <Outcome ok={ok} error={book.error} />
    </Section>
  );
}

/** Spa treatment, table and activity booking for an in-house guest (sections follow the plan). */
export function StayServices({
  services,
  tz,
}: {
  services: Partial<Services> | undefined;
  tz: string;
}) {
  const { t } = useTranslation('account');
  if (!services || !(services.spa || services.restaurant || services.activities)) return null;
  return (
    <div className="stay-services">
      <h2 className="section-title">{t('stay.services')}</h2>
      {services.spa ? <SpaFlow tz={tz} /> : null}
      {services.restaurant ? <TableFlow tz={tz} /> : null}
      {services.activities ? <ActivityFlow tz={tz} /> : null}
    </div>
  );
}
