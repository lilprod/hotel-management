import type { Services } from '../../core/container.js';
import { createCaptchaVerifier, type CaptchaVerifier } from '../../lib/providers/captcha.js';

export type { CaptchaVerifier } from '../../lib/providers/captcha.js';

/**
 * Captcha of the public forms (signup, portal booking and stay request, magic link). The
 * verifier comes from the platform configuration (`CAPTCHA_PROVIDER`: Turnstile, hCaptcha, or
 * `none` which accepts everything). `setCaptchaVerifier()` is the test seam.
 */
let override: CaptchaVerifier | null = null;
const verifiers = new WeakMap<Services, CaptchaVerifier>();

export function setCaptchaVerifier(verifier: CaptchaVerifier | null): void {
  override = verifier;
}

export function getCaptchaVerifier(services: Services): CaptchaVerifier {
  if (override) return override;
  let v = verifiers.get(services);
  if (!v) {
    v = createCaptchaVerifier(services.config, services.logger);
    verifiers.set(services, v);
  }
  return v;
}
