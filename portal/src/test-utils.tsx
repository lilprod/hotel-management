import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';

import { useSessionStore } from '@hm/ui/core';

import { App } from './App';
import { apiClient, applyMe, useMeStore } from './auth/session';
import type { PortalMe } from './auth/session';
import type { SiteContent } from './api/portal';

export const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const ME: PortalMe = {
  account: {
    id: 'a1',
    email: 'ama@example.com',
    locale: 'fr',
    emailVerified: true,
    lastLoginAt: '2026-11-10T09:30:00Z',
  },
  guest: { id: 'g1', firstName: 'Ama', lastName: 'Kossi', phone: '+22890000000', email: null },
  tenant: { id: 't1', slug: 'demo', name: 'Hôtel Démo' },
};

export const SITE = (over: Partial<SiteContent['features']> = {}): SiteContent => ({
  hotel: {
    propertyId: 'p1',
    name: 'Hôtel Démo',
    city: 'Lomé',
    address: null,
    phone: null,
    email: null,
    currency: 'XOF',
    checkinTime: '14:00',
    checkoutTime: '12:00',
    intro: 'Bienvenue à Lomé.',
  },
  features: {
    booking: true,
    spa: true,
    restaurant: true,
    activities: true,
    loyalty: true,
    ...over,
  },
  unitTypes: [],
  spa: null,
  restaurant: null,
  activities: null,
});

export interface Call {
  method: string;
  path: string;
  query: string;
  body: unknown;
  headers: Record<string, string>;
}
export type Handler = (c: Call) => Response | undefined;

/** Stubs `fetch`; handlers see the path after `/api/v1/portal` and answer or pass. */
export function stubApi(handlers: Handler[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const [path = '', query = ''] = url.replace(/^.*\/api\/v1\/portal/, '').split('?');
      const raw = init?.body;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      const call: Call = {
        method: init?.method ?? 'GET',
        path,
        query,
        body: typeof raw === 'string' ? JSON.parse(raw) : undefined,
        headers,
      };
      calls.push(call);
      for (const h of handlers) {
        const r = h(call);
        if (r) return r;
      }
      return json(404, { title: 'Not found', code: 'NOT_FOUND' });
    }),
  );
  return calls;
}

export function signIn() {
  apiClient.setAccessToken('at-1', 'c1');
  applyMe(ME);
}

export function signOut() {
  apiClient.setAccessToken(null, null);
  useMeStore.setState({ me: null });
  useSessionStore.getState().clearSession();
}

export function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}
