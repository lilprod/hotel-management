import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { meGet, mePost, qk } from '../../api/portal';
import type { ConsentState, DataRequest } from '../../api/portal';
import { useApiError } from '../../auth/useApiError';
import { AccountShell, shortDate } from './AccountShell';

const PURPOSES = ['MARKETING', 'PROFILING'] as const;

/** Consents (append-only history), export of my data and erasure request. */
export function PrivacyPage() {
  const { t, i18n } = useTranslation('account');
  const toMessage = useApiError();
  const qc = useQueryClient();
  const consents = useQuery({
    queryKey: qk.consents,
    queryFn: () => meGet<ConsentState>('/privacy/consents'),
  });
  const deletion = useQuery({
    queryKey: qk.deletion,
    queryFn: () => meGet<{ items: DataRequest[] }>('/privacy/deletion'),
  });
  const setConsent = useMutation({
    mutationFn: (v: { purpose: (typeof PURPOSES)[number]; granted: boolean }) =>
      mePost<ConsentState>('/privacy/consents', v),
    onSuccess: (data) => qc.setQueryData(qk.consents, data),
  });
  const exportData = useMutation({
    mutationFn: () => meGet<unknown>('/privacy/export'),
    onSuccess: (doc) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my-data.json';
      a.click();
      URL.revokeObjectURL(url);
    },
  });
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const erase = useMutation({
    mutationFn: () => mePost('/privacy/deletion', note.trim() ? { note: note.trim() } : {}),
    onSuccess: () => {
      setConfirm(false);
      setNote('');
      void qc.invalidateQueries({ queryKey: qk.deletion });
    },
  });
  const pending = deletion.data?.items.find((r) => r.status === 'PENDING');

  return (
    <AccountShell title={t('privacy.title')}>
      <h2 className="section-title">{t('privacy.consents')}</h2>
      <ul className="cards">
        {PURPOSES.map((p) => {
          const cur = consents.data?.current.find((c) => c.purpose === p);
          const granted = cur?.granted ?? false;
          return (
            <li key={p} className="card">
              <div className="consent-row">
                <input
                  id={`consent-${p}`}
                  type="checkbox"
                  checked={granted}
                  disabled={setConsent.isPending}
                  aria-describedby={`consent-${p}-help`}
                  onChange={(e) => setConsent.mutate({ purpose: p, granted: e.target.checked })}
                />
                <div>
                  <label htmlFor={`consent-${p}`}>
                    <strong>{t(`privacy.purpose.${p}`)}</strong>
                  </label>
                  <br />
                  <small id={`consent-${p}-help`}>{t(`privacy.purposeHelp.${p}`)}</small>
                </div>
              </div>
              {cur?.at ? <small>{shortDate(cur.at, i18n.language)}</small> : null}
            </li>
          );
        })}
      </ul>
      {setConsent.error ? (
        <p className="form-error" role="alert">
          {toMessage(setConsent.error)}
        </p>
      ) : null}

      <h2 className="section-title">{t('privacy.export')}</h2>
      <p>{t('privacy.exportHelp')}</p>
      <button
        type="button"
        className="button button-ghost"
        disabled={exportData.isPending}
        onClick={() => exportData.mutate()}
      >
        {t('privacy.exportButton')}
      </button>
      {exportData.error ? (
        <p className="form-error" role="alert">
          {toMessage(exportData.error)}
        </p>
      ) : null}

      <h2 className="section-title">{t('privacy.erasure')}</h2>
      {pending ? (
        <p className="notice">
          {t('privacy.pending', { date: shortDate(pending.createdAt, i18n.language) })}
        </p>
      ) : (
        <form
          className="panel"
          aria-label={t('privacy.erasure')}
          onSubmit={(e) => {
            e.preventDefault();
            if (confirm) erase.mutate();
          }}
        >
          <p>{t('privacy.erasureHelp')}</p>
          <div className="field">
            <label htmlFor="erase-note">{t('privacy.note')}</label>
            <textarea
              id="erase-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
            />
            {t('privacy.erasureConfirm')}
          </label>
          {erase.error ? (
            <p className="form-error" role="alert">
              {toMessage(erase.error)}
            </p>
          ) : null}
          <button type="submit" className="button" disabled={!confirm || erase.isPending}>
            {t('privacy.erasureButton')}
          </button>
        </form>
      )}
      {deletion.data?.items
        .filter((r) => r.status !== 'PENDING')
        .map((r) => (
          <p key={r.id} className="flow-hint">
            {t(`privacy.decision.${r.status}`)} · {shortDate(r.createdAt, i18n.language)}
            {r.decisionNote ? ` · ${r.decisionNote}` : ''}
          </p>
        ))}
    </AccountShell>
  );
}
