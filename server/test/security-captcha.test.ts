import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  acceptAllCaptcha,
  CAPTCHA_PROVIDERS,
  captchaPublicConfig,
  createCaptchaVerifier,
  cspDirectives,
  SiteVerifyCaptcha,
} from '../src/lib/providers/captcha.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import { setCaptchaVerifier } from '../src/modules/signup/captcha.js';
import { createTestEnv, testConfig, type TestEnv } from './helpers/env.js';
import { createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  A = await createTenantFixture(env.services.admin, { label: 'ca' });
});

afterAll(async () => {
  setCaptchaVerifier(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('captcha adapter', () => {
  it('turnstile / hcaptcha siteverify: ok, refused, unreachable, missing token (fail closed)', async () => {
    const calls: { url: string; body: string }[] = [];
    let answer: () => Promise<Response> = async () => Response.json({ success: true });
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return answer();
    }) as never;
    const v = new SiteVerifyCaptcha('turnstile', 'secret-1', env.services.logger, f);
    expect(await v.verify('tok', { ip: '1.2.3.4' })).toBe(true);
    expect(calls[0]!.url).toBe(CAPTCHA_PROVIDERS.turnstile.verifyUrl);
    expect(calls[0]!.body).toContain('secret=secret-1');
    expect(calls[0]!.body).toContain('remoteip=1.2.3.4');
    answer = async () =>
      Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
    expect(await v.verify('bad', { ip: null })).toBe(false);
    answer = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await v.verify('tok', { ip: null })).toBe(false);
    expect(await v.verify(undefined, { ip: null })).toBe(false);
    const h = new SiteVerifyCaptcha('hcaptcha', 's', env.services.logger, (async (url: string) => {
      calls.push({ url, body: '' });
      return Response.json({ success: true });
    }) as never);
    expect(await h.verify('t', { ip: null })).toBe(true);
    expect(calls.at(-1)!.url).toBe(CAPTCHA_PROVIDERS.hcaptcha.verifyUrl);
  });

  it('provider chosen by the platform configuration; none accepts; CSP only when configured', async () => {
    const none = testConfig();
    expect(createCaptchaVerifier(none, env.services.logger)).toBe(acceptAllCaptcha);
    expect(await acceptAllCaptcha.verify(undefined, { ip: null })).toBe(true);
    expect(captchaPublicConfig(none)).toEqual({ provider: 'none', siteKey: null, scriptUrl: null });
    expect(cspDirectives(none)).toEqual({});
    const ts = testConfig({
      CAPTCHA_PROVIDER: 'turnstile',
      CAPTCHA_SITE_KEY: 'pub',
      CAPTCHA_SECRET_KEY: 'sec',
    });
    expect(createCaptchaVerifier(ts, env.services.logger).name).toBe('turnstile');
    expect(captchaPublicConfig(ts)).toMatchObject({ provider: 'turnstile', siteKey: 'pub' });
    expect(JSON.stringify(captchaPublicConfig(ts))).not.toContain('sec');
    expect(cspDirectives(ts)['script-src']).toContain('https://challenges.cloudflare.com');
    expect(() => testConfig({ CAPTCHA_PROVIDER: 'hcaptcha' })).toThrow(/CAPTCHA_SITE_KEY/);

    const tsApp = createApp({ ...env.services, config: ts }).app;
    const r = await request(tsApp).get('/api/v1/portal/site/captcha').set('Host', A.host);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ provider: 'turnstile', siteKey: 'pub' });
    expect(r.headers['content-security-policy']).toContain('https://challenges.cloudflare.com');
    const plain = await request(app).get('/api/v1/portal/site/captcha').set('Host', A.host);
    expect(plain.body.provider).toBe('none');
    expect(plain.headers['content-security-policy']).not.toContain('challenges.cloudflare.com');
  });
});

describe('captcha on the public forms', () => {
  it('magic link: refused with a failed captcha, 202 with a valid one', async () => {
    setCaptchaVerifier({ verify: (t) => Promise.resolve(t === 'good') });
    try {
      const bad = await request(app)
        .post('/api/v1/portal/auth/magic-link')
        .set('Host', A.host)
        .send({ email: 'someone@x.test', captchaToken: 'nope' });
      expect(bad.status).toBe(422);
      expect(JSON.stringify(bad.body)).toContain('CAPTCHA_FAILED');
      const good = await request(app)
        .post('/api/v1/portal/auth/magic-link')
        .set('Host', A.host)
        .send({ email: 'someone@x.test', captchaToken: 'good' });
      expect(good.status).toBe(202);
    } finally {
      setCaptchaVerifier(null);
    }
  });
});
