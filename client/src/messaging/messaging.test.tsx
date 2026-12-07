import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { ME, json, signIn, signOut } from '../test-utils';
import type { Conversation, Message, Notice, Preferences } from './api';
import { MessagesPage } from './MessagesPage';
import { NotificationBell } from './NotificationBell';
import { NotificationPreferencesPage } from './NotificationPreferencesPage';

// ── fake Socket.io client ──
const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const emitted: unknown[][] = [];
  const socket = {
    on: (e: string, h: (...a: unknown[]) => void) => {
      (handlers.get(e) ?? handlers.set(e, new Set()).get(e)!).add(h);
    },
    off: (e: string, h: (...a: unknown[]) => void) => handlers.get(e)?.delete(h),
    emit: (...a: unknown[]) => emitted.push(a),
    disconnect: () => undefined,
  };
  return {
    handlers,
    emitted,
    emit: (e: string, ...a: unknown[]) => handlers.get(e)?.forEach((h) => h(...a)),
    io: vi.fn(() => socket),
  };
});
vi.mock('socket.io-client', () => ({ io: socketMock.io }));

const now = () => new Date().toISOString();

const conv = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
  type: 'DEPARTMENT',
  title: 'Maintenance',
  department: { id: 'd1', code: 'MAINT', name: 'Maintenance' },
  createdBy: null,
  createdAt: now(),
  lastMessageAt: now(),
  lastMessage: {
    id: 'm1',
    senderId: 'u2',
    senderName: 'Afi Mensah',
    body: 'Climatisation en panne chambre 204',
    deleted: false,
    hasAttachments: false,
    createdAt: now(),
  },
  unread: 2,
  members: [
    { userId: 'u1', name: 'Demo User', active: true, auto: false, lastReadAt: null },
    { userId: 'u2', name: 'Afi Mensah', active: true, auto: true, lastReadAt: null },
  ],
  ...over,
});

const msg = (over: Partial<Message> = {}): Message => ({
  id: 'm1',
  conversationId: 'c1',
  senderId: 'u2',
  senderName: 'Afi Mensah',
  body: 'Bonjour',
  deleted: false,
  editedAt: null,
  createdAt: now(),
  mentionIds: [],
  attachments: [],
  ...over,
});

interface Call {
  method: string;
  path: string;
  body?: unknown;
}
type Handler = (c: Call) => Response | undefined | Promise<Response | undefined>;

function mockApi(handlers: Handler[]) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^.*\/api\/v1\/t/, '').split('?')[0]!;
      const raw = init?.body;
      const body =
        typeof raw === 'string' ? JSON.parse(raw) : raw instanceof FormData ? 'form' : undefined;
      const call = { method: init?.method ?? 'GET', path, body };
      calls.push(call);
      for (const h of handlers) {
        const r = await h(call);
        if (r) return r;
      }
      return json(404, { title: 'nf', code: 'NOT_FOUND' });
    }),
  );
  return calls;
}

const at = (c: Call, method: string, path: string) => c.method === method && c.path === path;

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function setup(ui: React.ReactElement, entry = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[entry]}>
          {ui}
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn();
  useMeStore.setState({ me: ME });
  socketMock.handlers.clear();
  socketMock.emitted.length = 0;
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

/** Wide window: the list and the thread side by side. */
function desktop() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: /min-width/.test(query),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      onchange: null,
      dispatchEvent: () => false,
    })),
  );
}

describe('MessagesPage', () => {
  beforeEach(desktop);

  it('lists conversations with unread badge and preview, opens one, marks it read and sends', async () => {
    let sent: unknown;
    const calls = mockApi([
      (c) =>
        at(c, 'GET', '/messaging/conversations') ? json(200, { items: [conv()] }) : undefined,
      (c) =>
        at(c, 'GET', '/messaging/conversations/c1/messages')
          ? json(200, {
              items: [
                msg(),
                msg({ id: 'm2', senderId: 'u1', senderName: 'Demo User', body: 'Je passe' }),
              ],
              nextCursor: null,
              reads: [
                { userId: 'u1', lastReadAt: null },
                { userId: 'u2', lastReadAt: new Date(Date.now() + 60_000).toISOString() },
              ],
            })
          : undefined,
      (c) => (at(c, 'POST', '/messaging/conversations/c1/read') ? json(200, {}) : undefined),
      (c) => {
        if (!at(c, 'POST', '/messaging/conversations/c1/messages')) return undefined;
        sent = c.body;
        return json(201, msg({ id: 'm3', senderId: 'u1', body: 'On y va' }));
      },
    ]);
    setup(<MessagesPage />);
    const row = await screen.findByRole('button', { name: /Maintenance/ });
    expect(row).toHaveTextContent('Climatisation en panne chambre 204');
    expect(within(row).getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Sélectionnez une conversation')).toBeInTheDocument();

    await userEvent.click(row);
    expect(await screen.findByText('Bonjour')).toBeInTheDocument();
    expect(screen.getByText('Je passe')).toBeInTheDocument();
    // Read receipt on my last message (the other member read after it).
    expect(screen.getByText(/Lu par 1/)).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((c) => at(c, 'POST', '/messaging/conversations/c1/read'))).toBe(true),
    );

    const box = screen.getByRole('textbox', { name: 'Écrire un message' });
    await userEvent.type(box, 'On y va');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(sent).toEqual({ body: 'On y va', fileIds: [], mentionIds: [] }));
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('shows French department names (translation by code for the legacy English default)', async () => {
    mockApi([
      (c) =>
        at(c, 'GET', '/messaging/conversations')
          ? json(200, {
              items: [
                conv({
                  id: 'c9',
                  title: 'Housekeeping',
                  department: { id: 'd9', code: 'HK', name: 'Housekeeping' },
                }),
              ],
            })
          : undefined,
    ]);
    setup(<MessagesPage />);
    const row = await screen.findByRole('button', { name: /Ménage/ });
    expect(row).not.toHaveTextContent('Housekeeping');
  });

  it('renders message text as text (no HTML) with safe links and highlighted mentions', async () => {
    mockApi([
      (c) =>
        at(c, 'GET', '/messaging/conversations')
          ? json(200, { items: [conv({ unread: 0 })] })
          : undefined,
      (c) =>
        at(c, 'GET', '/messaging/conversations/c1/messages')
          ? json(200, {
              items: [
                msg({
                  body: '<img src=x onerror=alert(1)> voir https://example.com/doc, javascript:alert(1) @Demo User',
                  mentionIds: ['u1'],
                }),
              ],
              nextCursor: null,
              reads: [],
            })
          : undefined,
    ]);
    const { container } = setup(<MessagesPage />, '/?c=c1');
    const bubble = await screen.findByTestId('msg-m1');
    expect(bubble).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
    const link = within(bubble).getByRole('link', { name: 'https://example.com/doc' });
    expect(link).toHaveAttribute('href', 'https://example.com/doc');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(within(bubble).getAllByRole('link')).toHaveLength(1);
    expect(within(bubble).getByText('@Demo User').tagName).toBe('STRONG');
  });

  it('edits and deletes my own message, and shows a deleted message as such', async () => {
    const calls = mockApi([
      (c) =>
        at(c, 'GET', '/messaging/conversations')
          ? json(200, { items: [conv({ unread: 0 })] })
          : undefined,
      (c) =>
        at(c, 'GET', '/messaging/conversations/c1/messages')
          ? json(200, {
              items: [
                msg({ id: 'm2', senderId: 'u1', senderName: 'Demo User', body: 'Brouillon' }),
                msg({ id: 'm9', body: null, deleted: true }),
              ],
              nextCursor: null,
              reads: [],
            })
          : undefined,
      (c) => (at(c, 'PATCH', '/messaging/messages/m2') ? json(200, msg({ id: 'm2' })) : undefined),
      (c) => (at(c, 'DELETE', '/messaging/messages/m2') ? json(200, msg({ id: 'm2' })) : undefined),
    ]);
    setup(<MessagesPage />, '/?c=c1');
    expect(await screen.findByText('Message supprimé')).toBeInTheDocument();
    const bubble = screen.getByTestId('msg-m2');
    await userEvent.click(within(bubble).getByRole('button', { name: /Modifier/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Modifier/ }));
    const field = await screen.findByRole('textbox', { name: 'Modifier le message' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Corrigé');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(calls.find((c) => at(c, 'PATCH', '/messaging/messages/m2'))?.body).toEqual({
        body: 'Corrigé',
      }),
    );

    await userEvent.click(
      within(screen.getByTestId('msg-m2')).getByRole('button', { name: /Modifier/ }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: /Supprimer/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() =>
      expect(calls.some((c) => at(c, 'DELETE', '/messaging/messages/m2'))).toBe(true),
    );
  });

  it('refreshes live on a realtime message and shows who is typing', async () => {
    let list = [conv({ unread: 0 })];
    mockApi([
      (c) => (at(c, 'GET', '/messaging/conversations') ? json(200, { items: list }) : undefined),
      (c) =>
        at(c, 'GET', '/messaging/conversations/c1/messages')
          ? json(200, { items: [msg()], nextCursor: null, reads: [] })
          : undefined,
      (c) => (at(c, 'GET', '/messaging/unread') ? json(200, { unread: 0 }) : undefined),
      (c) => (at(c, 'POST', '/messaging/conversations/c1/read') ? json(200, {}) : undefined),
    ]);
    setup(<MessagesPage />, '/?c=c1');
    await screen.findByText('Bonjour');
    list = [
      conv({
        unread: 0,
        lastMessage: { ...conv().lastMessage!, id: 'm5', body: 'Nouveau message live' },
      }),
    ];
    act(() => socketMock.emit('message.created', { conversationId: 'c1' }));
    await waitFor(() =>
      expect(screen.getAllByText(/Nouveau message live/).length).toBeGreaterThan(0),
    );

    act(() => socketMock.emit('conversation.typing', { conversationId: 'c1', userId: 'u2' }));
    expect(await screen.findByText('Afi Mensah écrit…')).toBeInTheDocument();

    // Typing is announced to the others while I write.
    await userEvent.type(screen.getByRole('textbox', { name: 'Écrire un message' }), 'a');
    expect(socketMock.emitted.some((a) => a[0] === 'typing')).toBe(true);
  });

  it('hides the composer without messaging.send and shows an empty state without conversation', async () => {
    signIn({ permissions: ['messaging.read'] });
    mockApi([
      (c) =>
        at(c, 'GET', '/messaging/conversations')
          ? json(200, { items: [conv({ unread: 0 })] })
          : undefined,
      (c) =>
        at(c, 'GET', '/messaging/conversations/c1/messages')
          ? json(200, { items: [msg()], nextCursor: null, reads: [] })
          : undefined,
    ]);
    setup(<MessagesPage />, '/?c=c1');
    await screen.findByText('Bonjour');
    expect(screen.queryByRole('textbox', { name: 'Écrire un message' })).toBeNull();
    expect(screen.getByText(/pas y écrire/)).toBeInTheDocument();
  });

  it('shows an empty state and opens a direct conversation with a colleague', async () => {
    const calls = mockApi([
      (c) => (at(c, 'GET', '/messaging/conversations') ? json(200, { items: [] }) : undefined),
      (c) =>
        at(c, 'GET', '/messaging/people')
          ? json(200, {
              items: [{ id: 'u2', name: 'Afi Mensah', position: 'Technicienne', department: null }],
            })
          : undefined,
      (c) =>
        at(c, 'POST', '/messaging/conversations') ? json(201, conv({ type: 'DIRECT' })) : undefined,
    ]);
    setup(<MessagesPage />);
    expect(await screen.findByText('Aucune conversation')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Nouvelle conversation/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Collègue' }));
    await userEvent.click(await screen.findByText('Afi Mensah'));
    await waitFor(() =>
      expect(calls.find((c) => at(c, 'POST', '/messaging/conversations'))?.body).toEqual({
        type: 'DIRECT',
        userId: 'u2',
      }),
    );
  });
});

describe('NotificationBell', () => {
  const notice = (over: Partial<Notice>): Notice => ({
    id: 'n1',
    type: 'tasks.assigned',
    title: 'Nouvelle tâche : réparer la douche',
    body: 'Chambre 12',
    link: '/tasks',
    read: false,
    readAt: null,
    createdAt: now(),
    ...over,
  });

  it('shows the unread counter, lists notifications, marks one read and follows its link', async () => {
    let unread = 2;
    const calls = mockApi([
      (c) => (at(c, 'GET', '/notifications/unread-count') ? json(200, { unread }) : undefined),
      (c) =>
        at(c, 'GET', '/notifications')
          ? json(200, {
              items: [
                notice({}),
                notice({ id: 'n2', title: 'Congé accepté', read: true, link: null }),
              ],
              nextCursor: null,
              unread,
            })
          : undefined,
      (c) => {
        if (!at(c, 'POST', '/notifications/n1/read')) return undefined;
        unread = 1;
        return json(200, { id: 'n1', unread });
      },
    ]);
    setup(<NotificationBell />);
    const bell = await screen.findByRole('button', { name: '2 notifications non lues' });
    await userEvent.click(bell);
    await userEvent.click(await screen.findByRole('button', { name: /réparer la douche/ }));
    await waitFor(() =>
      expect(calls.some((c) => at(c, 'POST', '/notifications/n1/read'))).toBe(true),
    );
    expect(screen.getByTestId('where')).toHaveTextContent('/tasks');
  });

  it('never navigates to an external link and marks everything read', async () => {
    const calls = mockApi([
      (c) => (at(c, 'GET', '/notifications/unread-count') ? json(200, { unread: 1 }) : undefined),
      (c) =>
        at(c, 'GET', '/notifications')
          ? json(200, {
              items: [notice({ link: 'https://evil.example.com/x' })],
              nextCursor: null,
              unread: 1,
            })
          : undefined,
      (c) =>
        at(c, 'POST', '/notifications/read-all') ? json(200, { updated: 1, unread: 0 }) : undefined,
      (c) =>
        at(c, 'POST', '/notifications/n1/read') ? json(200, { id: 'n1', unread: 0 }) : undefined,
    ]);
    setup(<NotificationBell />);
    await userEvent.click(await screen.findByRole('button', { name: /non lue/ }));
    await userEvent.click(await screen.findByRole('button', { name: /réparer la douche/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/');
    expect(screen.getByTestId('where')).not.toHaveTextContent('evil');
    await userEvent.click(screen.getByRole('button', { name: 'Tout marquer comme lu' }));
    await waitFor(() =>
      expect(calls.some((c) => at(c, 'POST', '/notifications/read-all'))).toBe(true),
    );
  });

  it('shows an empty state and refreshes on a realtime notification', async () => {
    let unread = 0;
    mockApi([
      (c) => (at(c, 'GET', '/notifications/unread-count') ? json(200, { unread }) : undefined),
      (c) =>
        at(c, 'GET', '/notifications')
          ? json(200, { items: [], nextCursor: null, unread })
          : undefined,
    ]);
    setup(<NotificationBell />);
    const bell = await screen.findByRole('button', { name: 'Notifications' });
    unread = 3;
    act(() => socketMock.emit('notification.created', { id: 'n9' }));
    expect(
      await screen.findByRole('button', { name: '3 notifications non lues' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /non lues/ }));
    expect(await screen.findByText('Aucune notification')).toBeInTheDocument();
    expect(bell).toBeDefined();
  });
});

describe('NotificationPreferencesPage', () => {
  const prefs = (sms: boolean): Preferences => ({
    channels: { in_app: true, email: true, sms },
    defaults: ['in_app'],
    items: [
      { type: 'tasks.assigned', group: 'tasks', channels: ['in_app'] },
      { type: 'messaging.mention', group: 'messaging', channels: ['in_app', 'email'] },
    ],
  });

  it('toggles channels per type and saves them; SMS is disabled when no provider is configured', async () => {
    const calls = mockApi([
      (c) => (at(c, 'GET', '/notifications/preferences') ? json(200, prefs(false)) : undefined),
      (c) => (at(c, 'PUT', '/notifications/preferences') ? json(200, prefs(false)) : undefined),
    ]);
    setup(<NotificationPreferencesPage />);
    expect(await screen.findByText(/SMS n'est pas disponible/)).toBeInTheDocument();
    const sms = screen.getByRole('checkbox', { name: /Une tâche m'est assignée - SMS/ });
    expect(sms).toBeDisabled();
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    await userEvent.click(
      screen.getByRole('checkbox', { name: /Une tâche m'est assignée - E-mail/ }),
    );
    await userEvent.click(
      screen.getByRole('checkbox', { name: /mentionné dans un message - Cloche/ }),
    );
    await userEvent.click(save);
    await waitFor(() => {
      const put = calls.find((c) => at(c, 'PUT', '/notifications/preferences'));
      expect(put?.body).toEqual({
        items: [
          { type: 'tasks.assigned', channels: ['in_app', 'email'] },
          { type: 'messaging.mention', channels: ['email'] },
        ],
      });
    });
  });

  it('offers SMS when the establishment has an SMS provider', async () => {
    mockApi([
      (c) => (at(c, 'GET', '/notifications/preferences') ? json(200, prefs(true)) : undefined),
    ]);
    setup(<NotificationPreferencesPage />);
    const sms = await screen.findByRole('checkbox', { name: /Une tâche m'est assignée - SMS/ });
    expect(sms).toBeEnabled();
    expect(screen.queryByText(/SMS n'est pas disponible/)).toBeNull();
  });
});
