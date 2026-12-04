import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { get } from '../reservations/api';
import { BookingModal } from './BookingModal';
import { qs, sKeys, sget, spost } from './api';
import type { Package, PackageBooking } from './api';
import { GuestSelect, NoProperty, QueryState, money, today, useServices, useSpaError } from './common';
import { DateInput } from '../components/DateInput';

const TYPES = ['ROOM_NIGHT', 'SPA', 'MEAL', 'ACTIVITY'] as const;

/**
 * Packages (OP-63): components with their share of the global price (split by department), sale
 * = reservation + treatment / activity rights. The server posts the non-room shares at once.
 */
export function PackagesTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const services = useServices(propertyId);
  const [dialog, setDialog] = useState<null | 'new' | { sell: Package } | { cancel: PackageBooking }>(null);
  const [useRight, setUseRight] = useState<{ guestId: string; entitlementId: string; serviceId?: string } | null>(null);
  const [form] = Form.useForm();
  const pkgs = useQuery({
    queryKey: [...sKeys.packages, propertyId],
    queryFn: async () => (await sget<{ items: Package[] }>(`/packages${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
  const bookings = useQuery({
    queryKey: [...sKeys.packageBookings, propertyId],
    queryFn: async () =>
      (await sget<{ items: PackageBooking[] }>(`/package-bookings${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
  const roomTypes = useQuery({
    queryKey: ['room-types', propertyId],
    queryFn: async () =>
      (await get<{ items: { id: string; name: string }[] }>(`/lodging/room-types${qs({ propertyId, limit: 200 })}`)).items,
    enabled: !!propertyId && dialog === 'new',
  });
  const ratePlans = useQuery({
    queryKey: ['rate-plans', propertyId],
    queryFn: async () =>
      (await get<{ items: { id: string; name: string }[] }>(`/pricing/rate-plans${qs({ propertyId, limit: 200 })}`)).items,
    enabled: !!propertyId && dialog === 'new',
  });
  const save = useMutation({
    mutationFn: async (v: Record<string, unknown>) => {
      if (dialog === 'new')
        return spost('/packages', {
          propertyId,
          code: v.code || undefined,
          name: { fr: v.nameFr },
          price: v.price,
          roomTypeId: v.roomTypeId,
          ratePlanId: v.ratePlanId,
          components: ((v.components as { type: string; refId?: string; qty: number; share: number }[]) ?? []).map((c) => ({
            type: c.type,
            refId: c.refId ?? null,
            qty: c.qty,
            revenueShare: c.share / 100,
          })),
        });
      if (dialog && 'sell' in dialog)
        return spost(`/packages/${dialog.sell.id}/book`, {
          guestId: v.guestId,
          arrival: v.arrival,
          adults: v.adults,
        });
      if (dialog && 'cancel' in dialog)
        return spost(`/package-bookings/${dialog.cancel.id}/cancel`, { reason: v.reason, reasonCode: v.reasonCode });
      return null;
    },
    onSuccess: () => {
      void message.success(t('saved'));
      setDialog(null);
      form.resetFields();
      void qc.invalidateQueries({ queryKey: sKeys.all });
    },
    onError: (err) => void message.error(spaError(err)),
  });
  if (!propertyId) return <NoProperty />;

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card
        size="small"
        title={t('packages.title')}
        extra={
          can('spa.packages.manage') ? (
            <Button size="small" icon={<PlusOutlined />} onClick={() => setDialog('new')}>
              {t('packages.new')}
            </Button>
          ) : null
        }
      >
        <QueryState
          loading={pkgs.isLoading}
          error={pkgs.error}
          onRetry={() => void pkgs.refetch()}
          empty={!pkgs.data?.length}
          emptyText={t('packages.empty')}
        >
          <Table<Package>
            rowKey="id"
            size="small"
            pagination={false}
            scroll={{ x: 560 }}
            dataSource={pkgs.data ?? []}
            columns={[
              { title: t('packages.name'), dataIndex: 'label' },
              { title: t('price'), align: 'right', render: (_, p) => money(p.price, p.currency) },
              {
                title: t('packages.split'),
                render: (_, p) =>
                  p.breakdown.map((b, i) => (
                    <Tag key={i}>
                      {t(`packages.type.${b.type}`)} · {money(b.amount, p.currency)}
                    </Tag>
                  )),
              },
              {
                title: '',
                render: (_, p) =>
                  can('reservations.create') && p.isActive ? (
                    <Button size="small" type="primary" onClick={() => setDialog({ sell: p })}>
                      {t('packages.sell')}
                    </Button>
                  ) : null,
              },
            ]}
          />
        </QueryState>
      </Card>
      <Card size="small" title={t('packages.bookings')}>
        <QueryState
          loading={bookings.isLoading}
          error={bookings.error}
          onRetry={() => void bookings.refetch()}
          empty={!bookings.data?.length}
          emptyText={t('packages.noBooking')}
        >
          <Table<PackageBooking>
            rowKey="id"
            size="small"
            pagination={{ pageSize: 20 }}
            scroll={{ x: 640 }}
            dataSource={bookings.data ?? []}
            columns={[
              { title: t('packages.name'), dataIndex: 'packageName' },
              { title: t('guest'), dataIndex: 'guestName' },
              { title: t('packages.stay'), render: (_, b) => `${b.arrival} → ${b.departure}` },
              {
                title: t('statusLabel'),
                render: (_, b) => <Tag color={b.status === 'BOOKED' ? 'green' : 'default'}>{t(`packages.status.${b.status}`)}</Tag>,
              },
              {
                title: t('packages.rights'),
                render: (_, b) =>
                  b.entitlements
                    .filter((e) => e.type === 'SPA' || e.type === 'ACTIVITY')
                    .map((e) => (
                      <Space key={e.id} size={4}>
                        <Tag>
                          {t(`packages.type.${e.type}`)} {e.used}/{e.qty}
                        </Tag>
                        {e.type === 'SPA' && e.remaining > 0 && b.status === 'BOOKED' && can('spa.appointments.manage') ? (
                          <Button
                            size="small"
                            onClick={() =>
                              setUseRight({ guestId: b.guestId, entitlementId: e.id, ...(e.refId ? { serviceId: e.refId } : {}) })
                            }
                          >
                            {t('packages.bookTreatment')}
                          </Button>
                        ) : null}
                      </Space>
                    )),
              },
              {
                title: '',
                render: (_, b) =>
                  b.status === 'BOOKED' && can('reservations.cancel') ? (
                    <Button size="small" danger onClick={() => setDialog({ cancel: b })}>
                      {t('actions.cancel')}
                    </Button>
                  ) : null,
              },
            ]}
          />
        </QueryState>
      </Card>
      <Modal
        open={!!dialog}
        title={dialog === 'new' ? t('packages.new') : dialog && 'sell' in dialog ? t('packages.sell') : t('actions.cancel')}
        onCancel={() => setDialog(null)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v as Record<string, unknown>)).catch(() => undefined)}
        okButtonProps={{ loading: save.isPending }}
        width={dialog === 'new' ? 720 : 480}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false}>
          {dialog === 'new' ? (
            <>
              <Space wrap align="start">
                <Form.Item name="nameFr" label={t('packages.name')} rules={[{ required: true, message: t('required') }]}>
                  <Input maxLength={160} />
                </Form.Item>
                <Form.Item name="code" label={t('packages.code')}>
                  <Input maxLength={40} />
                </Form.Item>
                <Form.Item name="price" label={t('price')} rules={[{ required: true, message: t('required') }]}>
                  <InputNumber min={0} precision={0} addonAfter="XOF" />
                </Form.Item>
              </Space>
              <Space wrap align="start">
                <Form.Item name="roomTypeId" label={t('packages.roomType')} rules={[{ required: true, message: t('required') }]}>
                  <Select style={{ minWidth: 180 }} options={(roomTypes.data ?? []).map((r) => ({ value: r.id, label: r.name }))} />
                </Form.Item>
                <Form.Item name="ratePlanId" label={t('packages.ratePlan')} rules={[{ required: true, message: t('required') }]}>
                  <Select style={{ minWidth: 180 }} options={(ratePlans.data ?? []).map((r) => ({ value: r.id, label: r.name }))} />
                </Form.Item>
              </Space>
              <Form.List name="components" initialValue={[{ type: 'ROOM_NIGHT', qty: 2, share: 75 }]}>
                {(fields, { add, remove }) => (
                  <>
                    {fields.map((f) => (
                      <Space key={f.key} wrap align="baseline">
                        <Form.Item name={[f.name, 'type']} rules={[{ required: true }]}>
                          <Select style={{ width: 140 }} aria-label={t('packages.componentType')} options={TYPES.map((x) => ({ value: x, label: t(`packages.type.${x}`) }))} />
                        </Form.Item>
                        <Form.Item noStyle shouldUpdate>
                          {({ getFieldValue }) =>
                            getFieldValue(['components', f.name, 'type']) === 'SPA' ? (
                              <Form.Item name={[f.name, 'refId']}>
                                <Select
                                  style={{ width: 200 }}
                                  aria-label={t('service')}
                                  options={(services.data ?? []).map((s) => ({ value: s.id, label: s.label }))}
                                />
                              </Form.Item>
                            ) : null
                          }
                        </Form.Item>
                        <Form.Item name={[f.name, 'qty']} rules={[{ required: true }]}>
                          <InputNumber min={1} max={60} precision={0} aria-label={t('packages.qty')} addonAfter="×" />
                        </Form.Item>
                        <Form.Item name={[f.name, 'share']} rules={[{ required: true }]}>
                          <InputNumber min={0} max={100} aria-label={t('packages.share')} addonAfter="%" />
                        </Form.Item>
                        <MinusCircleOutlined aria-label={t('delete')} onClick={() => remove(f.name)} />
                      </Space>
                    ))}
                    <Button type="dashed" onClick={() => add({ type: 'SPA', qty: 1, share: 25 })} icon={<PlusOutlined />}>
                      {t('packages.addComponent')}
                    </Button>
                    <p style={{ opacity: 0.7, marginTop: 8 }}>{t('packages.shareHint')}</p>
                  </>
                )}
              </Form.List>
            </>
          ) : null}
          {dialog && typeof dialog === 'object' && 'sell' in dialog ? (
            <>
              <Form.Item name="guestId" label={t('guest')} rules={[{ required: true, message: t('required') }]}>
                <GuestSelect />
              </Form.Item>
              <Space wrap>
                <Form.Item name="arrival" label={t('packages.arrival')} initialValue={today()} rules={[{ required: true }]}>
                  <DateInput />
                </Form.Item>
                <Form.Item name="adults" label={t('packages.adults')} initialValue={2}>
                  <InputNumber min={1} max={10} precision={0} />
                </Form.Item>
              </Space>
            </>
          ) : null}
          {dialog && typeof dialog === 'object' && 'cancel' in dialog ? (
            <>
              <Form.Item name="reason" label={t('reason.label')} rules={[{ required: true, min: 3, message: t('reason.min') }]}>
                <Input.TextArea rows={2} maxLength={300} />
              </Form.Item>
              <Form.Item name="reasonCode" label={t('packages.reasonCode')} initialValue="OTHER" rules={[{ required: true }]}>
                <Input maxLength={60} />
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>
      {useRight ? (
        <BookingModal
          propertyId={propertyId}
          open
          prefill={{ guestId: useRight.guestId, packageEntitlementId: useRight.entitlementId, ...(useRight.serviceId ? { serviceId: useRight.serviceId } : {}) }}
          onClose={() => setUseRight(null)}
        />
      ) : null}
    </Space>
  );
}
