import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaptchaWidget } from './components/CaptchaWidget';
import { json, stubApi } from './test-utils';

function mount(onToken = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CaptchaWidget onToken={onToken} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.head
    .querySelectorAll('script[src*="captcha"], script[src*="turnstile"]')
    .forEach((s) => s.remove());
  delete window.turnstile;
});

describe('captcha widget', () => {
  it('renders nothing and loads no script when the platform has no captcha', async () => {
    const calls = stubApi([
      (c) =>
        c.path === '/site/captcha'
          ? json(200, { provider: 'none', siteKey: null, scriptUrl: null })
          : undefined,
    ]);
    const view = mount();
    await waitFor(() => expect(calls.some((c) => c.path === '/site/captcha')).toBe(true));
    expect(view.queryByTestId('captcha')).toBeNull();
    expect(document.head.querySelector('script[src*="turnstile"]')).toBeNull();
  });

  it('loads the provider script lazily and hands the token to the form', async () => {
    stubApi([
      (c) =>
        c.path === '/site/captcha'
          ? json(200, {
              provider: 'turnstile',
              siteKey: 'site-key-1',
              scriptUrl: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
            })
          : undefined,
    ]);
    const onToken = vi.fn();
    const view = mount(onToken);
    await waitFor(() => expect(view.getByTestId('captcha')).toBeInTheDocument());
    const script = await waitFor(() => {
      const s = document.head.querySelector<HTMLScriptElement>('script[src*="turnstile"]');
      expect(s).not.toBeNull();
      return s!;
    });
    const render = vi.fn((_el: HTMLElement, opts: Record<string, unknown>) => {
      (opts.callback as (t: string) => void)('token-xyz');
      return 'w1';
    });
    window.turnstile = { render };
    script.onload?.(new Event('load'));
    await waitFor(() => expect(onToken).toHaveBeenCalledWith('token-xyz'));
    expect(render.mock.calls[0]?.[1]).toMatchObject({ sitekey: 'site-key-1' });
  });
});
