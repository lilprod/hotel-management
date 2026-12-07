import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { meGet, mePost, newIdempotencyKey, qk } from '../../api/portal';
import type { GuestRequest, StayServices as Services, StayView } from '../../api/portal';
import { useApiError } from '../../auth/useApiError';
import { useGuestEvents } from '../../realtime';
import { AccountShell, shortDate } from './AccountShell';
import { StayServices } from './StayServices';

type RequestType = GuestRequest['type'];
const TYPES: RequestType[] = ['ROOM_SERVICE', 'AMENITY', 'MAINTENANCE', 'OTHER'];

/** In-stay services: requests to the hotel, with their status updated live. */
export function StayPage() {
  const { t, i18n } = useTranslation('account');
  const toMessage = useApiError();
  const qc = useQueryClient();
  const stay = useQuery({
    queryKey: qk.stay,
    queryFn: () => meGet<{ stay: StayView | null; services?: Services }>('/stay'),
  });
  const active = !!stay.data?.stay;
  const requests = useQuery({
    queryKey: qk.requests,
    queryFn: () => meGet<{ items: GuestRequest[] }>('/requests'),
    enabled: active,
  });
  // The server pushes `portal.guest_request.updated` to the guest's own room only.
  useGuestEvents(['portal.guest_request.updated'], () => {
    void qc.invalidateQueries({ queryKey: qk.requests });
  });

  const [type, setType] = useState<RequestType>('AMENITY');
  const [details, setDetails] = useState('');
  const key = useRef(newIdempotencyKey());
  const create = useMutation({
    mutationFn: () =>
      mePost('/requests', { type, details, acknowledgeAllergies: false }, key.current),
    onSuccess: () => {
      key.current = newIdempotencyKey();
      setDetails('');
      void qc.invalidateQueries({ queryKey: qk.requests });
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => mePost(`/requests/${id}/cancel`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.requests }),
  });

  return (
    <AccountShell title={t('stay.title')}>
      {stay.isLoading ? <p aria-live="polite">{t('loading')}</p> : null}
      {stay.error ? (
        <p className="form-error" role="alert">
          {toMessage(stay.error)}
        </p>
      ) : null}
      {stay.data && !stay.data.stay ? <p>{t('stay.none')}</p> : null}
      {stay.data?.stay ? (
        <>
          <p className="notice notice-ok">
            {t('stay.current', {
              room: stay.data.stay.roomNumber ?? '—',
              departure: shortDate(stay.data.stay.departure, i18n.language),
            })}
          </p>
          <StayServices
            services={stay.data.services}
            tz={stay.data.stay.timezone ?? 'Africa/Lome'}
          />
          <form
            className="panel"
            aria-label={t('stay.new')}
            onSubmit={(e) => {
              e.preventDefault();
              if (details.trim().length >= 2) create.mutate();
            }}
          >
            <h2 className="section-title">{t('stay.new')}</h2>
            <div className="field">
              <label htmlFor="req-type">{t('stay.type')}</label>
              <select
                id="req-type"
                value={type}
                onChange={(e) => setType(e.target.value as RequestType)}
              >
                {TYPES.map((x) => (
                  <option key={x} value={x}>
                    {t(`stay.types.${x}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="req-details">{t('stay.details')}</label>
              <textarea
                id="req-details"
                rows={3}
                maxLength={1000}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
              />
            </div>
            {create.error ? (
              <p className="form-error" role="alert">
                {toMessage(create.error)}
              </p>
            ) : null}
            <button
              type="submit"
              className="button"
              disabled={create.isPending || details.trim().length < 2}
            >
              {t('stay.send')}
            </button>
          </form>
          <h2 className="section-title">{t('stay.mine')}</h2>
          {requests.data && !requests.data.items.length ? <p>{t('stay.noRequests')}</p> : null}
          <ul className="cards" aria-live="polite">
            {requests.data?.items.map((r) => (
              <li key={r.id} className="card">
                <div>
                  <p>
                    <strong>{t(`stay.types.${r.type}`)}</strong>
                  </p>
                  {r.details ? <p>{r.details}</p> : null}
                </div>
                <div className="card-side">
                  <span className={`badge ${r.status === 'DONE' ? 'badge-ok' : ''}`}>
                    {t(`stay.status.${r.status}`)}
                  </span>
                  {r.status === 'OPEN' ? (
                    <button type="button" className="text-link" onClick={() => cancel.mutate(r.id)}>
                      {t('stay.cancel')}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </AccountShell>
  );
}
