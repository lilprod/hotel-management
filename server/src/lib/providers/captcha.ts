import type { Config } from '../../config.js';
import type { Logger } from '../logger.js';

/**
 * Captcha adapter (doc 05 §1): server-side verification of the token produced by the widget of
 * the public forms (signup, portal booking / stay request, magic link). Provider chosen by the
 * platform configuration (`CAPTCHA_PROVIDER`): Cloudflare Turnstile or hCaptcha over plain HTTPS
 * (no dependency); `none` (default, development) accepts everything.
 */
export type CaptchaProviderName = 'none' | 'turnstile' | 'hcaptcha';

export interface CaptchaVerifier {
  readonly name?: string;
  verify(token: string | undefined, ctx: { ip: string | null }): Promise<boolean>;
}

/** Public part handed to the front-ends (the secret never leaves the server). */
export interface CaptchaPublicConfig {
  provider: CaptchaProviderName;
  siteKey: string | null;
  /** Script loaded lazily by the widget (explicit render). */
  scriptUrl: string | null;
}

export const CAPTCHA_PROVIDERS = {
  turnstile: {
    verifyUrl: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    scriptUrl: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    origins: ['https://challenges.cloudflare.com'],
  },
  hcaptcha: {
    verifyUrl: 'https://api.hcaptcha.com/siteverify',
    scriptUrl: 'https://js.hcaptcha.com/1/api.js?render=explicit',
    origins: ['https://hcaptcha.com', 'https://*.hcaptcha.com'],
  },
} as const;

export const acceptAllCaptcha: CaptchaVerifier = {
  name: 'none',
  verify: () => Promise.resolve(true),
};

/**
 * `siteverify` call shared by Turnstile and hCaptcha (same form contract: secret, response,
 * remoteip → `{ success }`). Fails closed: missing token, network error or timeout → false.
 */
export class SiteVerifyCaptcha implements CaptchaVerifier {
  constructor(
    readonly name: 'turnstile' | 'hcaptcha',
    private readonly secret: string,
    private readonly logger: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 5_000,
  ) {}

  async verify(token: string | undefined, ctx: { ip: string | null }): Promise<boolean> {
    if (!token) return false;
    const form = new URLSearchParams({ secret: this.secret, response: token });
    if (ctx.ip) form.set('remoteip', ctx.ip);
    try {
      const res = await this.fetchImpl(CAPTCHA_PROVIDERS[this.name].verifyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.logger.warn('captcha siteverify failed', { provider: this.name, status: res.status });
        return false;
      }
      const body = (await res.json()) as { success?: unknown };
      return body.success === true;
    } catch (err) {
      this.logger.warn('captcha siteverify unreachable', {
        provider: this.name,
        err: (err as Error).message,
      });
      return false;
    }
  }
}

export function createCaptchaVerifier(
  config: Config,
  logger: Logger,
  fetchImpl: typeof fetch = fetch,
): CaptchaVerifier {
  if (config.CAPTCHA_PROVIDER === 'none' || !config.CAPTCHA_SECRET_KEY) return acceptAllCaptcha;
  return new SiteVerifyCaptcha(
    config.CAPTCHA_PROVIDER,
    config.CAPTCHA_SECRET_KEY,
    logger,
    fetchImpl,
  );
}

export function captchaPublicConfig(config: Config): CaptchaPublicConfig {
  if (config.CAPTCHA_PROVIDER === 'none' || !config.CAPTCHA_SITE_KEY)
    return { provider: 'none', siteKey: null, scriptUrl: null };
  return {
    provider: config.CAPTCHA_PROVIDER,
    siteKey: config.CAPTCHA_SITE_KEY,
    scriptUrl: CAPTCHA_PROVIDERS[config.CAPTCHA_PROVIDER].scriptUrl,
  };
}

/**
 * Helmet CSP: Helmet's defaults, plus the captcha provider's origins (script, frame, connect)
 * only when a provider is configured.
 */
export function cspDirectives(config: Config): Record<string, string[]> {
  const extra =
    config.CAPTCHA_PROVIDER === 'none'
      ? []
      : [...CAPTCHA_PROVIDERS[config.CAPTCHA_PROVIDER].origins];
  if (!extra.length) return {};
  return {
    'script-src': ["'self'", ...extra],
    'frame-src': ["'self'", ...extra],
    'connect-src': ["'self'", ...extra],
  };
}
