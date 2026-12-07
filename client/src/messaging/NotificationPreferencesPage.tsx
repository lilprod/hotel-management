import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Alert, Button, Card, Checkbox, Flex, Skeleton, Typography, theme } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NOTIFICATION_CHANNELS } from '@hm/shared';
import type { NotificationChannelKey } from '@hm/shared';
import { PageHeader } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { msgKeys, noticeApi } from './api';

type Draft = Record<string, NotificationChannelKey[]>;

/** Per user and per event type: bell, e-mail and (when the hotel has an SMS provider) SMS. */
export function NotificationPreferencesPage() {
  const { t } = useTranslation('messages');
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: msgKeys.preferences, queryFn: noticeApi.preferences });
  const [draft, setDraft] = useState<Draft>({});
  useEffect(() => {
    if (q.data) setDraft(Object.fromEntries(q.data.items.map((i) => [i.type, i.channels])));
  }, [q.data]);

  const save = useMutation({
    mutationFn: () =>
      noticeApi.savePreferences(
        Object.entries(draft).map(([type, channels]) => ({ type, channels })),
      ),
    onSuccess: (p) => {
      qc.setQueryData(msgKeys.preferences, p);
      void message.success(t('prefs.saved'));
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  const toggle = (type: string, ch: NotificationChannelKey, on: boolean) =>
    setDraft((d) => {
      const cur = d[type] ?? [];
      return { ...d, [type]: on ? [...new Set([...cur, ch])] : cur.filter((c) => c !== ch) };
    });

  const prefs = q.data;
  const groups = prefs ? [...new Set(prefs.items.map((i) => i.group))] : [];
  const dirty = prefs
    ? prefs.items.some((i) => {
        const d = draft[i.type] ?? [];
        return d.length !== i.channels.length || d.some((c) => !i.channels.includes(c));
      })
    : false;

  return (
    <>
      <PageHeader
        title={t('prefs.title')}
        subtitle={t('prefs.subtitle')}
        breadcrumb={[{ title: t('bell.title') }]}
      />
      {!prefs ? (
        <Skeleton active />
      ) : (
        <Flex vertical gap={16} style={{ maxWidth: 760 }}>
          {!prefs.channels.sms ? (
            <Alert type="info" showIcon message={t('prefs.smsUnavailable')} />
          ) : null}
          {groups.map((g) => (
            <Card key={g} size="small" title={t(`prefs.groups.${g}`)}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th
                      scope="col"
                      style={{ textAlign: 'start', fontWeight: 500, padding: '4px 0' }}
                    >
                      <Typography.Text type="secondary">{t('prefs.type')}</Typography.Text>
                    </th>
                    {NOTIFICATION_CHANNELS.map((c) => (
                      <th key={c} scope="col" style={{ width: 84, fontWeight: 500 }}>
                        <Typography.Text type="secondary">
                          {t(`prefs.channels.${c}`)}
                        </Typography.Text>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {prefs.items
                    .filter((i) => i.group === g)
                    .map((i) => (
                      <tr
                        key={i.type}
                        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
                      >
                        <th
                          scope="row"
                          style={{
                            textAlign: 'start',
                            fontWeight: 400,
                            padding: '10px 8px 10px 0',
                          }}
                        >
                          {t(`prefs.types.${i.type.replace('.', '_')}`)}
                        </th>
                        {NOTIFICATION_CHANNELS.map((c) => (
                          <td key={c} style={{ textAlign: 'center' }}>
                            <Checkbox
                              checked={(draft[i.type] ?? []).includes(c)}
                              disabled={c === 'sms' && !prefs.channels.sms}
                              onChange={(e) => toggle(i.type, c, e.target.checked)}
                              aria-label={`${t(`prefs.types.${i.type.replace('.', '_')}`)} - ${t(`prefs.channels.${c}`)}`}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              </table>
            </Card>
          ))}
          <Flex gap={8}>
            <Button
              type="primary"
              disabled={!dirty}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              {t('prefs.save')}
            </Button>
            <Button
              disabled={!dirty}
              onClick={() =>
                setDraft(Object.fromEntries(prefs.items.map((i) => [i.type, i.channels])))
              }
            >
              {t('prefs.reset')}
            </Button>
          </Flex>
        </Flex>
      )}
    </>
  );
}
