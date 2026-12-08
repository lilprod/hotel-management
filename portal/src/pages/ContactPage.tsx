import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { ApiError } from '@hm/ui/core';

import { currentLang, newIdempotencyKey, sendContactMessage } from '../api/portal';
import { useMeStore } from '../auth/session';
import { useTenantBranding } from '../branding';
import { CaptchaWidget } from '../components/CaptchaWidget';
import { Icon } from '../components/Icon';
import { PageHero } from '../components/PageHero';
import { useContact } from '../lib/useContact';
import './sections.css';
import './contact.css';

export const MESSAGE_MAX = 2000;

const required = (max: number) =>
  z.string().trim().min(1, 'contact:validation.required').max(max, 'contact:validation.tooLong');

const schema = z.object({
  name: required(120),
  email: z.string().trim().min(1, 'contact:validation.required').email('contact:validation.email'),
  phone: z
    .string()
    .trim()
    .regex(/^(\+?[0-9][0-9 ()-]{5,19})?$/, 'contact:validation.phone'),
  subject: required(150),
  message: required(MESSAGE_MAX),
  website: z.string().max(200).optional(),
});
type Values = z.infer<typeof schema>;

const aria = (id: string, message: string | undefined, hint?: string) => ({
  id,
  'aria-invalid': message ? (true as const) : undefined,
  'aria-describedby':
    [message ? `${id}-error` : null, hint ?? null].filter(Boolean).join(' ') || undefined,
});

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  const { t } = useTranslation();
  return message ? (
    <p id={`${id}-error`} className="field-error">
      {t(message)}
    </p>
  ) : null;
}

/** 422 CAPTCHA_FAILED and 429 get their own message; everything else a generic one. */
function useSendError() {
  const { t } = useTranslation();
  return (err: unknown) => {
    if (err instanceof ApiError) {
      if (err.status === 429) return t('contact:errors.rateLimited');
      if (err.errors.some((e) => e.code === 'CAPTCHA_FAILED')) return t('contact:errors.captcha');
    }
    return t('contact:errors.generic');
  };
}

/** The form: name, e-mail, optional phone, subject, message, hidden honeypot and captcha. */
export function ContactForm() {
  const { t } = useTranslation();
  const me = useMeStore((s) => s.me);
  const branding = useTenantBranding();
  const errorText = useSendError();
  const key = useRef(newIdempotencyKey());
  const [captchaToken, setCaptchaToken] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState<Values | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: me ? `${me.guest.firstName} ${me.guest.lastName}`.trim() : '',
      email: me?.account.email ?? '',
      phone: me?.guest.phone ?? '',
      subject: '',
      message: '',
      website: '',
    },
  });
  const errors = form.formState.errors;
  const length = form.watch('message')?.length ?? 0;
  const send = useMutation({
    mutationFn: (v: Values) =>
      sendContactMessage(
        {
          name: v.name,
          email: v.email,
          ...(v.phone ? { phone: v.phone } : {}),
          subject: v.subject,
          message: v.message,
          locale: currentLang(),
          ...(v.website ? { website: v.website } : {}),
          ...(captchaToken ? { captchaToken } : {}),
        },
        key.current,
      ),
    onSuccess: (_r, v) => setSent(v),
    // A refused attempt is a new intent: the next submit must not replay the refusal.
    onError: () => {
      key.current = newIdempotencyKey();
    },
  });

  if (sent)
    return (
      <div className="contact-done" role="status">
        <Icon name="mail" size={28} />
        <h2 className="contact-form-title" tabIndex={-1} ref={(n) => n?.focus()}>
          {t('contact:done.title')}
        </h2>
        <p>
          {t('contact:done.body', { name: sent.name, hotel: branding.name, subject: sent.subject })}
        </p>
        <p>{t('contact:done.email', { email: sent.email })}</p>
        <p>
          <button
            type="button"
            className="button"
            onClick={() => {
              key.current = newIdempotencyKey();
              form.reset({ ...form.getValues(), subject: '', message: '', website: '' });
              send.reset();
              setSent(null);
            }}
          >
            {t('contact:done.again')}
          </button>
        </p>
      </div>
    );

  return (
    <form
      noValidate
      className="contact-form"
      aria-labelledby="contact-form-title"
      onSubmit={form.handleSubmit((v) => send.mutate(v))}
    >
      <div className="contact-form-head">
        <h2 id="contact-form-title" className="contact-form-title">
          {t('contact:formTitle')}
        </h2>
        <p className="contact-form-lead">{t('contact:formLead')}</p>
      </div>
      <div className="field">
        <label htmlFor="c-name">{t('contact:fields.name')}</label>
        <input
          autoComplete="name"
          required
          {...aria('c-name', errors.name?.message)}
          {...form.register('name')}
        />
        <FieldError id="c-name" message={errors.name?.message} />
      </div>
      <div className="field">
        <label htmlFor="c-email">{t('contact:fields.email')}</label>
        <input
          type="email"
          autoComplete="email"
          required
          {...aria('c-email', errors.email?.message)}
          {...form.register('email')}
        />
        <FieldError id="c-email" message={errors.email?.message} />
      </div>
      <div className="field">
        <label htmlFor="c-phone">{t('contact:fields.phone')}</label>
        <input
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          {...aria('c-phone', errors.phone?.message)}
          {...form.register('phone')}
        />
        <FieldError id="c-phone" message={errors.phone?.message} />
      </div>
      <div className="field">
        <label htmlFor="c-subject">{t('contact:fields.subject')}</label>
        <input
          maxLength={150}
          required
          {...aria('c-subject', errors.subject?.message)}
          {...form.register('subject')}
        />
        <FieldError id="c-subject" message={errors.subject?.message} />
      </div>
      <div className="field field-wide">
        <label htmlFor="c-message">{t('contact:fields.message')}</label>
        <textarea
          rows={6}
          maxLength={MESSAGE_MAX}
          required
          {...aria('c-message', errors.message?.message, 'c-message-hint')}
          {...form.register('message')}
        />
        <p id="c-message-hint" className="field-hint" aria-live="polite">
          {t('contact:fields.messageHint', { count: MESSAGE_MAX - length })}
        </p>
        <FieldError id="c-message" message={errors.message?.message} />
      </div>
      <div className="hp" aria-hidden="true">
        <label htmlFor="c-site">Website</label>
        <input id="c-site" tabIndex={-1} autoComplete="off" {...form.register('website')} />
      </div>
      <div className="field-wide">
        <CaptchaWidget onToken={setCaptchaToken} />
      </div>
      {send.error ? (
        <p className="form-error field-wide" role="alert">
          {errorText(send.error)}
        </p>
      ) : null}
      <div className="field-wide">
        <button
          type="submit"
          className="button"
          disabled={send.isPending}
          aria-busy={send.isPending}
        >
          {send.isPending ? t('contact:sending') : t('contact:submit')}
        </button>
      </div>
    </form>
  );
}

/** `/contact`: the hotel's own contact details and the public contact form (FIX-9). */
export default function ContactPage() {
  const { t } = useTranslation();
  const contact = useContact();
  return (
    <>
      <PageHero
        titleId="contact-page-title"
        title={t('contact:title')}
        lead={t('contact:lead')}
        photo="lobby"
      />
      <section className="section contact-page">
        <div className="container contact-page-grid">
          <ContactForm />
          <aside className="booking-aside contact-aside" aria-labelledby="contact-aside-title">
            <h2 id="contact-aside-title">{t('contact:aside.title')}</h2>
            <ul className="contact-aside-list">
              {contact.address ? (
                <li>
                  <Icon name="pin" size={20} />
                  <span>{contact.address}</span>
                </li>
              ) : null}
              {contact.phone ? (
                <li>
                  <Icon name="phone" size={20} />
                  <a href={`tel:${contact.phone.replace(/\s+/g, '')}`}>{contact.phone}</a>
                </li>
              ) : null}
              {contact.email ? (
                <li>
                  <Icon name="mail" size={20} />
                  <a href={`mailto:${contact.email}`}>{contact.email}</a>
                </li>
              ) : null}
            </ul>
            <p>{t('contact:aside.urgent')}</p>
          </aside>
        </div>
      </section>
    </>
  );
}
