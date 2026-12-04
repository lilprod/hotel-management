import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import { adoptTokens, apiClient, loadMe } from '../../auth/session';
import { AuthShell } from '../../components/AuthShell';
import '../auth.css';

/** `/magic?token=`: single-use sign-in link (15 min) sent by e-mail. */
export default function MagicPage() {
  const { t } = useTranslation('account');
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [failed, setFailed] = useState(!token);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true; // the token is single-use: never consume it twice (StrictMode)
    void (async () => {
      try {
        const r = await apiClient.post<{ accessToken?: string; csrfToken?: string }>(
          '/auth/magic-link/consume',
          { token },
          { skipAuth: true },
        );
        if (!adoptTokens(r)) throw new Error('no token');
        await loadMe();
        navigate('/account/reservations', { replace: true });
      } catch {
        setFailed(true);
      }
    })();
  }, [token, navigate]);

  return (
    <AuthShell
      titleId="magic-title"
      title={t('magic.title')}
      lead={failed ? undefined : t('magic.pending')}
    >
      {failed ? (
        <p className="notice notice-error" role="alert">
          {t('magic.invalid')}{' '}
          <Link className="text-link" to="/account/login">
            {t('magic.again')}
          </Link>
        </p>
      ) : null}
    </AuthShell>
  );
}
