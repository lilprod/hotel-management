import { ArrowDownOutlined, ArrowUpOutlined, LockOutlined } from '@ant-design/icons';
import { Alert, Button, Result, Skeleton, Tag, Typography } from 'antd';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useApiError } from '../auth/useApiError';
import { SUBSCRIPTION_PATH } from '../billing/common';
import { variationText } from './format';

/** Loading / error frame shared by the analytics screens. */
export function State({
  loading,
  error,
  onRetry,
  children,
  rows = 4,
}: {
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  children: ReactNode;
  rows?: number;
}) {
  const { t } = useTranslation('analytics');
  const toMessage = useApiError();
  if (loading) return <Skeleton active paragraph={{ rows }} aria-label={t('loading')} />;
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={toMessage(error)}
        action={
          <Button size="small" onClick={onRetry}>
            {t('retry')}
          </Button>
        }
      />
    );
  return <>{children}</>;
}

/** Plan or permission wall shown instead of a screen that is not available. */
export function Locked({ reason }: { reason: 'plan' | 'permission' }) {
  const { t } = useTranslation('analytics');
  return (
    <Result
      icon={<LockOutlined />}
      title={t(reason === 'plan' ? 'locked.planTitle' : 'locked.permissionTitle')}
      subTitle={t(reason === 'plan' ? 'locked.planBody' : 'locked.permissionBody')}
      extra={
        reason === 'plan' ? (
          <Link to={SUBSCRIPTION_PATH}>
            <Button type="primary">{t('locked.seePlans')}</Button>
          </Link>
        ) : null
      }
    />
  );
}

/** Upsell banner of the Standard plan: dashboard yes, advanced analytics and reports no. */
export function UpsellBanner() {
  const { t } = useTranslation('analytics');
  return (
    <Alert
      type="info"
      showIcon
      style={{ marginBottom: 16 }}
      message={t('upsell.title')}
      description={t('upsell.body')}
      action={
        <Link to={SUBSCRIPTION_PATH}>
          <Button size="small" type="primary">
            {t('upsell.cta')}
          </Button>
        </Link>
      }
    />
  );
}

/** "+4,2 %" in green / red with an arrow; neutral when there is no base. */
export function Delta({
  bp,
  label,
  lang,
  points,
}: {
  bp: number | null | undefined;
  label: string;
  lang: string;
  /** Occupancy compares in points, not in percent: already formatted. */
  points?: string;
}) {
  const none = bp === null || bp === undefined;
  const color = none || bp === 0 ? 'default' : bp > 0 ? 'success' : 'error';
  return (
    <Tag
      color={color}
      style={{ marginInlineEnd: 4 }}
      aria-label={`${label} ${points ?? variationText(bp, lang)}`}
    >
      {!none && bp !== 0 ? bp > 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined /> : null}{' '}
      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
        {label}
      </Typography.Text>{' '}
      {points ?? variationText(bp, lang)}
    </Tag>
  );
}
