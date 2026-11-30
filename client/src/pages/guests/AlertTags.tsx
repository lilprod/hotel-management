import { Space, Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';

import type { GuestAlerts } from '@hm/shared';

interface AlertTagsProps {
  alerts: GuestAlerts | undefined;
  /** Blacklist reason, shown in a tooltip. */
  reason?: string | null;
}

/** Blacklist, VIP and allergy indicators of a guest (EX-44, EX-45), shared by every screen. */
export function AlertTags({ alerts, reason }: AlertTagsProps) {
  const { t } = useTranslation('crm');
  if (!alerts || (!alerts.blacklisted && !alerts.vip && alerts.allergies.length === 0)) return null;
  return (
    <Space size={4} wrap>
      {alerts.blacklisted ? (
        <Tooltip title={reason ?? undefined}>
          <Tag color="red">{t('alerts.blacklisted')}</Tag>
        </Tooltip>
      ) : null}
      {alerts.vip ? <Tag color="gold">{t('alerts.vip')}</Tag> : null}
      {alerts.allergies.length > 0 ? (
        <Tooltip title={alerts.allergies.join(', ')}>
          <Tag color="volcano">{t('alerts.allergies', { list: alerts.allergies.join(', ') })}</Tag>
        </Tooltip>
      ) : null}
    </Space>
  );
}
