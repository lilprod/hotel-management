import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUiStore } from '@hm/ui/core';

import i18n from './i18n';
import { SITE, json, renderApp, signIn, signOut, stubApi, type Handler } from './test-utils';

const NO_CAPTCHA: Handler = (c) =>
  c.path === '/site/captcha'
    ? json(200, { provider: 'none', siteKey: null, scriptUrl: null })
    : undefined;
const SITE_OK: Handler = (c) => (c.path === '/site' ? json(200, SITE()) : undefined);

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Nom et prénom *'), 'Yawa Kpodo');
  await user.type(screen.getByLabelText('E-mail *'), 'yawa@example.com');
  await user.type(screen.getByLabelText('Objet *'), 'Séminaire');
  await user.type(screen.getByLabelText('Message *'), 'Avez-vous une salle pour 20 personnes ?');
}

async function runAxe(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

beforeEach(async () => {
  window.localStorage.clear();
  useUiStore.setState({ mode: 'light', language: 'fr' });
  await i18n.changeLanguage('fr');
  signOut();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.head.querySelectorAll('script[src*="turnstile"]').forEach((s) => s.remove());
  delete window.turnstile;
});

describe('contact form (FIX-9)', () => {
  it('validates, sends with an Idempotency-Key and shows the confirmation', async () => {
    const user = userEvent.setup();
    const calls = stubApi([
      SITE_OK,
      NO_CAPTCHA,
      (c) =>
        c.method === 'POST' && c.path === '/contact'
          ? json(201, { id: 'm1', status: 'NEW', createdAt: '2026-12-08T10:00:00Z' })
          : undefined,
    ]);
    renderApp('/contact');
    expect(await screen.findByRole('heading', { name: 'Écrire à l’hôtel' })).toBeInTheDocument();
    // Required fields: nothing is sent while they are empty.
    await user.click(screen.getByRole('button', { name: 'Envoyer le message' }));
    expect(await screen.findAllByText('Ce champ est obligatoire.')).toHaveLength(4);
    expect(screen.getByLabelText('Nom et prénom *')).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((c) => c.path === '/contact')).toBe(false);
    // No captcha configured: no widget.
    expect(screen.queryByTestId('captcha')).toBeNull();

    await fill(user);
    await user.type(screen.getByLabelText('Téléphone (facultatif)'), '+228 90 11 22 77');
    await user.click(screen.getByRole('button', { name: 'Envoyer le message' }));
    expect(await screen.findByRole('heading', { name: 'Message envoyé' })).toBeInTheDocument();
    expect(
      screen.getByText(/Un accusé de réception vient de vous être envoyé à yawa@example.com/),
    ).toBeInTheDocument();
    const post = calls.find((c) => c.path === '/contact')!;
    expect(post.headers['idempotency-key']).toBeTruthy();
    expect(post.body).toMatchObject({
      name: 'Yawa Kpodo',
      email: 'yawa@example.com',
      phone: '+228 90 11 22 77',
      subject: 'Séminaire',
      locale: 'fr',
    });
    expect(post.body).not.toHaveProperty('website');
    expect(post.body).not.toHaveProperty('tenantId');
  });

  it('pre-fills the signed-in guest and keeps the honeypot hidden from assistive tech', async () => {
    signIn();
    stubApi([SITE_OK, NO_CAPTCHA, (c) => (c.path === '/auth/me' ? json(200, {}) : undefined)]);
    const { container } = renderApp('/contact');
    expect(await screen.findByLabelText('Nom et prénom *')).toHaveValue('Ama Kossi');
    expect(screen.getByLabelText('E-mail *')).toHaveValue('ama@example.com');
    const hp = container.querySelector<HTMLInputElement>('#c-site')!;
    expect(hp.tabIndex).toBe(-1);
    expect(hp.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(await runAxe(container)).toEqual([]);
  });

  it('loads the captcha widget when a provider is configured and sends its token', async () => {
    const user = userEvent.setup();
    const calls = stubApi([
      SITE_OK,
      (c) =>
        c.path === '/site/captcha'
          ? json(200, {
              provider: 'turnstile',
              siteKey: 'site-key-1',
              scriptUrl: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
            })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/contact'
          ? json(201, { id: 'm2', status: 'NEW', createdAt: '2026-12-08T10:00:00Z' })
          : undefined,
    ]);
    renderApp('/contact');
    await screen.findByTestId('captcha');
    const script = await waitFor(() => {
      const s = document.head.querySelector<HTMLScriptElement>('script[src*="turnstile"]');
      expect(s).not.toBeNull();
      return s!;
    });
    window.turnstile = {
      render: (_el, opts) => {
        (opts.callback as (t: string) => void)('captcha-ok');
        return 'w1';
      },
    };
    script.onload?.(new Event('load'));
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Envoyer le message' }));
    await screen.findByRole('heading', { name: 'Message envoyé' });
    expect(calls.find((c) => c.path === '/contact')!.body).toMatchObject({
      captchaToken: 'captcha-ok',
    });
  });

  it('explains a refused captcha (422) and a rate limit (429), then retries with a new key', async () => {
    const user = userEvent.setup();
    const answers = [
      json(422, {
        title: 'Validation failed',
        code: 'VALIDATION_ERROR',
        errors: [
          { path: 'captchaToken', message: 'Captcha verification failed', code: 'CAPTCHA_FAILED' },
        ],
      }),
      json(429, { title: 'Too many', code: 'RATE_LIMITED', meta: { retryAfterSeconds: 60 } }),
      json(500, { title: 'Boom', code: 'INTERNAL_ERROR' }),
    ];
    const calls = stubApi([
      SITE_OK,
      NO_CAPTCHA,
      (c) => (c.method === 'POST' && c.path === '/contact' ? answers.shift() : undefined),
    ]);
    renderApp('/contact');
    await fill(user);
    const submit = screen.getByRole('button', { name: 'Envoyer le message' });
    await user.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(/vérification anti-robot a échoué/);
    await user.click(submit);
    expect(await screen.findByText(/plusieurs messages en peu de temps/)).toBeInTheDocument();
    await user.click(submit);
    expect(await screen.findByText(/n’a pas pu être envoyé/)).toBeInTheDocument();
    const keys = calls
      .filter((c) => c.path === '/contact')
      .map((c) => c.headers['idempotency-key']);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });

  it('is reachable from the navigation and translated in English', async () => {
    useUiStore.setState({ language: 'en' });
    await i18n.changeLanguage('en');
    stubApi([SITE_OK, NO_CAPTCHA]);
    renderApp('/contact');
    expect(await screen.findByRole('heading', { name: 'Write to the hotel' })).toBeInTheDocument();
    expect(screen.getByLabelText('Phone (optional)')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Contact' }).length).toBeGreaterThan(0);
  });
});
