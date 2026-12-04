import { useEffect, useRef } from 'react';

import { apiClient } from './auth/session';

/**
 * Guest realtime (doc 03 §4): the socket is loaded on demand (`socket.io-client` stays out of the
 * initial bundle) and authenticated with the guest access token. The server joins the guest's own
 * room: the page never chooses one. Events arrive as `{ type, payload }` on the `event` channel.
 */
export function useGuestEvents(
  types: readonly string[],
  onEvent: (type: string, payload: Record<string, unknown>) => void,
): void {
  const cb = useRef(onEvent);
  useEffect(() => {
    cb.current = onEvent;
  });
  const key = types.join('|');
  useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    void import('socket.io-client')
      .then(({ io }) => {
        if (cancelled) return;
        const wanted = new Set(key.split('|'));
        const socket = io({
          path: '/socket.io',
          withCredentials: true,
          reconnectionDelayMax: 10_000,
          auth: (done) => done({ token: apiClient.getAccessToken() ?? '' }),
        });
        const onEnvelope = (msg: { type?: string; payload?: Record<string, unknown> }) => {
          if (msg?.type && wanted.has(msg.type)) cb.current(msg.type, msg.payload ?? {});
        };
        socket.on('event', onEnvelope);
        off = () => {
          socket.off('event', onEnvelope);
          socket.disconnect();
        };
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      off?.();
    };
  }, [key]);
}
