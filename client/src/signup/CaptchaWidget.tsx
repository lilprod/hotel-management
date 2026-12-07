import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { publicClient } from './api';

/**
 * Captcha of the self-service signup (doc 05 §1): rendered only when the platform configured a provider
 * (Turnstile or hCaptcha). The provider script is injected lazily, the first time a form shows the
 * widget: nothing is added to the initial bundle nor loaded when the captcha is off.
 */
export interface CaptchaConfig {
  provider: 'none' | 'turnstile' | 'hcaptcha';
  siteKey: string | null;
  scriptUrl: string | null;
}

interface WidgetApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string | number;
  remove?(id: string | number): void;
}

declare global {
  interface Window {
    turnstile?: WidgetApi;
    hcaptcha?: WidgetApi;
  }
}

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  let p = loading.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => {
        loading.delete(src);
        reject(new Error('captcha script failed to load'));
      };
      document.head.appendChild(s);
    });
    loading.set(src, p);
  }
  return p;
}

export function useCaptchaConfig() {
  return useQuery({
    queryKey: ['signup-captcha-config'],
    queryFn: () => publicClient.get<CaptchaConfig>('/captcha', { skipAuth: true }),
    staleTime: Infinity,
    retry: false,
  });
}

export function CaptchaWidget({ onToken }: { onToken: (token: string | undefined) => void }) {
  const { data } = useCaptchaConfig();
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onToken);
  cb.current = onToken;

  const active = !!data && data.provider !== 'none' && !!data.siteKey && !!data.scriptUrl;
  useEffect(() => {
    if (!active || !data) return;
    let cancelled = false;
    let id: string | number | undefined;
    const api = () => (data.provider === 'turnstile' ? window.turnstile : window.hcaptcha);
    loadScript(data.scriptUrl!)
      .then(() => {
        const w = api();
        if (cancelled || !ref.current || !w) return;
        id = w.render(ref.current, {
          sitekey: data.siteKey,
          callback: (t: string) => cb.current(t),
          'expired-callback': () => cb.current(undefined),
          'error-callback': () => cb.current(undefined),
        });
      })
      .catch(() => cb.current(undefined));
    return () => {
      cancelled = true;
      if (id !== undefined) api()?.remove?.(id);
    };
  }, [active, data]);

  if (!active) return null;
  return <div ref={ref} className="captcha" data-testid="captcha" />;
}
