import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App as AntApp, Badge, Button, Card, Flex, Select, Space, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { qs, rKeys, rget, rpost, useRestaurantError } from './api';
import type { ItemStatus, KitchenTicket } from './api';
import { NoProperty, OutletSelect, QueryState, useActiveOutlet, useRestaurantLive } from './common';

const NEXT: Partial<Record<ItemStatus, 'PREPARING' | 'READY' | 'SERVED'>> = {
  SENT: 'PREPARING',
  PREPARING: 'READY',
  READY: 'SERVED',
};
const ITEM_COLORS: Record<string, string> = { SENT: 'blue', PREPARING: 'gold', READY: 'green' };

/** Kitchen screen: tickets sent and not yet served, per station, refreshed live. */
export function KitchenTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const qc = useQueryClient();
  const { query, outlets, outlet, outletId, setOutletId } = useActiveOutlet(propertyId);
  const [station, setStation] = useState<string | undefined>();
  useRestaurantLive();

  const board = useQuery({
    queryKey: [...rKeys.kitchen, outletId, station],
    queryFn: () =>
      rget<{ tickets: KitchenTicket[]; stations: { code: string; name: string }[] }>(
        `/kitchen${qs({ outletId, station })}`,
      ),
    enabled: !!outletId,
    refetchInterval: 30_000,
  });
  const advance = useMutation({
    mutationFn: (v: { orderId: string; itemId: string; status: string }) =>
      rpost(`/orders/${v.orderId}/items/${v.itemId}/status`, { status: v.status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: rKeys.kitchen }),
    onError: (e) => void message.error(toMessage(e)),
  });

  if (!propertyId) return <NoProperty />;
  return (
    <QueryState
      loading={query.isLoading}
      error={query.isError}
      onRetry={() => void query.refetch()}
      empty={outlets.length === 0}
      emptyText={t('noOutlet')}
    >
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <OutletSelect
          outlets={outlets}
          value={outletId}
          onChange={(id) => {
            setOutletId(id);
            setStation(undefined);
          }}
        />
        <Select
          allowClear
          aria-label={t('kitchen.station')}
          placeholder={t('kitchen.allStations')}
          value={station}
          onChange={setStation}
          style={{ minWidth: 180 }}
          options={(outlet?.kitchenConfig.stations ?? board.data?.stations ?? []).map((s) => ({
            value: s.code,
            label: s.name,
          }))}
        />
      </Flex>
      <QueryState
        loading={board.isLoading}
        error={board.isError}
        errorMessage={board.isError ? toMessage(board.error) : undefined}
        onRetry={() => void board.refetch()}
        empty={(board.data?.tickets.length ?? 0) === 0}
        emptyText={t('kitchen.empty')}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
            gap: 12,
          }}
        >
          {board.data?.tickets.map((tk) => (
            <Card
              key={tk.orderId}
              size="small"
              style={tk.hasAllergyAlert ? { borderColor: '#cf1322', borderWidth: 2 } : undefined}
              title={
                <Space wrap>
                  <strong>
                    {tk.tableNumber ??
                      (tk.roomNumber
                        ? `${t('floor.room')} ${tk.roomNumber}`
                        : t(`order.type.${tk.type}`))}
                  </strong>
                  <span>{tk.number}</span>
                  <Badge
                    count={t('kitchen.age', { count: tk.ageMinutes })}
                    color={tk.ageMinutes > 20 ? 'red' : 'blue'}
                  />
                </Space>
              }
            >
              {tk.hasAllergyAlert ? (
                <Alert
                  type="error"
                  showIcon
                  message={t('kitchen.allergyAlert')}
                  style={{ marginBottom: 8 }}
                />
              ) : null}
              <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {tk.items.map((i) => {
                  const next = NEXT[i.status];
                  return (
                    <li
                      key={i.id}
                      style={{ padding: '6px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}
                    >
                      <Flex justify="space-between" align="center" gap={8} wrap>
                        <div>
                          <strong>{i.qty} ×</strong> {i.label}
                          {i.modifiers.length ? (
                            <div style={{ fontSize: 12 }}>+ {i.modifiers.join(', ')}</div>
                          ) : null}
                          {i.note ? <div style={{ fontSize: 12 }}>› {i.note}</div> : null}
                          {i.allergyAlerts.map((a, n) => (
                            <Tag key={n} color="red">
                              {a.label} ({a.allergy})
                            </Tag>
                          ))}
                        </div>
                        <Space>
                          <Tag color={ITEM_COLORS[i.status]}>{t(`order.item.${i.status}`)}</Tag>
                          {next ? (
                            <Button
                              size="small"
                              type="primary"
                              onClick={() =>
                                advance.mutate({ orderId: tk.orderId, itemId: i.id, status: next })
                              }
                            >
                              {next === 'PREPARING'
                                ? t('kitchen.start')
                                : next === 'READY'
                                  ? t('kitchen.ready')
                                  : t('kitchen.served')}
                            </Button>
                          ) : null}
                        </Space>
                      </Flex>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      </QueryState>
    </QueryState>
  );
}
