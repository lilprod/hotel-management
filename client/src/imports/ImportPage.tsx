import { Alert, Tabs, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';

import { HistoryTab } from './HistoryTab';
import { Wizard } from './Wizard';

/** Settings > Import (EX-20): the import wizard and the immutable history of the imports. */
export function ImportPage() {
  const { t } = useTranslation('imports');
  const { can } = useCan();
  const [tab, setTab] = useState('wizard');
  const canRun = can('imports.run');

  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ maxWidth: 820 }}>
        {t('intro')}
      </Typography.Paragraph>
      {!canRun && <Alert type="info" showIcon message={t('readOnly')} style={{ marginBottom: 16 }} />}
      <Tabs
        activeKey={canRun ? tab : 'history'}
        onChange={setTab}
        items={[
          ...(canRun
            ? [{ key: 'wizard', label: t('tabs.wizard'), children: <Wizard onHistory={() => setTab('history')} /> }]
            : []),
          { key: 'history', label: t('tabs.history'), children: <HistoryTab /> },
        ]}
      />
    </div>
  );
}
