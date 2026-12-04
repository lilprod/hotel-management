import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { z } from 'zod';

import { useSite } from '../api/portal';
import { DateField } from '../components/DateField';
import { Icon } from '../components/Icon';
import { PageHero } from '../components/PageHero';
import { shortDate } from '../lib/dates';
import { BookingFlow } from './booking/BookingFlow';
import './sections.css';

// Messages are i18n keys, translated at render time.
export const searchSchema = z
  .object({
    checkIn: z.string().min(1, 'pages:booking.validation.dateRequired'),
    checkOut: z.string().min(1, 'pages:booking.validation.dateRequired'),
    adults: z
      .number({ error: 'pages:booking.validation.adultsInvalid' })
      .int('pages:booking.validation.adultsInvalid')
      .min(1, 'pages:booking.validation.adultsInvalid')
      .max(10, 'pages:booking.validation.adultsInvalid'),
    children: z
      .number({ error: 'pages:booking.validation.childrenInvalid' })
      .int('pages:booking.validation.childrenInvalid')
      .min(0, 'pages:booking.validation.childrenInvalid')
      .max(10, 'pages:booking.validation.childrenInvalid'),
  })
  .refine((v) => v.checkOut > v.checkIn, {
    path: ['checkOut'],
    message: 'pages:booking.validation.checkoutAfterCheckin',
  });

export type SearchValues = z.infer<typeof searchSchema>;

const DAY_MS = 86_400_000;

/** Number of nights: arrival night included, departure day excluded (ISO dates, UTC math). */
export function countNights(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / DAY_MS);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Reads `?checkIn=&checkOut=&adults=&children=` (set by the home search bar). */
export function searchFromParams(params: URLSearchParams): SearchValues {
  const int = (name: string, fallback: number) => {
    const n = Number(params.get(name));
    return params.has(name) && Number.isInteger(n) ? n : fallback;
  };
  return {
    checkIn: params.get('checkIn') ?? '',
    checkOut: params.get('checkOut') ?? '',
    adults: int('adults', 2),
    children: int('children', 0),
  };
}

export default function BookingSearchPage() {
  const { t, i18n } = useTranslation();
  const { site } = useSite();
  // Plan without online booking (Standard): only a non-binding stay request exists.
  const requestOnly = site?.features.booking === false;
  const [params] = useSearchParams();
  const initial = searchFromParams(params);
  const initialValid = searchSchema.safeParse(initial).success;
  const [result, setResult] = useState<SearchValues | null>(initialValid ? initial : null);
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<SearchValues>({
    resolver: zodResolver(searchSchema),
    defaultValues: initial,
  });

  const field = (name: keyof SearchValues) => ({
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? `${name}-error` : undefined,
  });
  const error = (name: keyof SearchValues) => {
    const message = errors[name]?.message;
    return message ? (
      <p id={`${name}-error`} className="field-error" role="alert">
        {t(message)}
      </p>
    ) : null;
  };

  return (
    <>
      <PageHero
        titleId="booking-title"
        title={t('pages:booking.title')}
        lead={t('pages:booking.lead')}
        photo="pool"
      />
      <section className="section booking">
        <div className="container booking-grid">
          <div>
            <form className="search" noValidate onSubmit={handleSubmit(setResult)}>
              <div className="field">
                <label htmlFor="checkIn">{t('pages:booking.checkIn')}</label>
                <Controller
                  control={control}
                  name="checkIn"
                  render={({ field: f }) => (
                    <DateField
                      id="checkIn"
                      name={f.name}
                      value={f.value}
                      onChange={f.onChange}
                      onBlur={f.onBlur}
                      min={todayIso()}
                      {...field('checkIn')}
                    />
                  )}
                />
                {error('checkIn')}
              </div>
              <div className="field">
                <label htmlFor="checkOut">{t('pages:booking.checkOut')}</label>
                <Controller
                  control={control}
                  name="checkOut"
                  render={({ field: f }) => (
                    <DateField
                      id="checkOut"
                      name={f.name}
                      value={f.value}
                      onChange={f.onChange}
                      onBlur={f.onBlur}
                      min={todayIso()}
                      {...field('checkOut')}
                    />
                  )}
                />
                {error('checkOut')}
              </div>
              <div className="field">
                <label htmlFor="adults">{t('pages:booking.adults')}</label>
                <input
                  id="adults"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={10}
                  {...field('adults')}
                  {...register('adults', { valueAsNumber: true })}
                />
                {error('adults')}
              </div>
              <div className="field">
                <label htmlFor="children">{t('pages:booking.children')}</label>
                <input
                  id="children"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={10}
                  {...field('children')}
                  {...register('children', { valueAsNumber: true })}
                />
                {error('children')}
              </div>
              <button className="button" type="submit">
                {t('pages:booking.submit')}
              </button>
            </form>
            <div role="status" className="result">
              {result
                ? t('pages:booking.summary', {
                    checkIn: shortDate(result.checkIn, i18n.language),
                    checkOut: shortDate(result.checkOut, i18n.language),
                    nights: t('pages:booking.nights', {
                      count: countNights(result.checkIn, result.checkOut),
                    }),
                    adults: result.adults,
                    children: result.children,
                  })
                : null}
            </div>
            {result ? (
              <BookingFlow
                key={`${result.checkIn}|${result.checkOut}|${result.adults}|${result.children}`}
                search={result}
              />
            ) : null}
          </div>
          <aside className="booking-aside">
            <Icon name="calendar" size={28} />
            <h2>{t(requestOnly ? 'pages:booking.requestAsideTitle' : 'pages:booking.asideTitle')}</h2>
            <p>{t(requestOnly ? 'pages:booking.requestAside' : 'pages:booking.aside')}</p>
          </aside>
        </div>
      </section>
    </>
  );
}
