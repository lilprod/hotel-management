import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { PAYMENT_METHODS, sKeys, sget, spost, sput } from './api';
import type { Appointment } from './api';
import { StatusTag, money, useSpaError } from './common';

type Dialog = null | 'cancel' | 'noShow' | 'pay' | 'reverse' | 'record';

/**
 * Appointment (OP-62): lifecycle (confirm, start, complete), cancellation with policy, no-show,
 * settlement (room charge or immediate payment, idempotent on the server), reversal of a settled
 * appointment and treatment notes (OP-64, restricted).
 */
export function AppointmentDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form] = Form.useForm();
  const q = useQuery({
    queryKey: [...sKeys.appointments, 'one', id],
    queryFn: () => sget<Appointment>(`/appointments/${id}`),
    enabled: !!id,
  });
  const a = q.data;
  const act = useMutation({
    mutationFn: ({ path, body, put }: { path: string; body?: unknown; put?: boolean }) =>
      put ? sput(`/appointments/${id}${path}`, body) : spost(`/appointments/${id}${path}`, body ?? {}),
    onSuccess: () => {
      void message.success(t('saved'));
      setDialog(null);
      form.resetFields();
      void qc.invalidateQueries({ queryKey: sKeys.all });
    },
    onError: (err) => void message.error(spaError(err)),
  });
  const manage = can('spa.appointments.manage');
  const open = a && (a.status === 'BOOKED' || a.status === 'CONFIRMED');
  const finished = a && ['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.status);
  const due =
    a &&
    !a.settledAt &&
    ((a.status === 'COMPLETED' && (a.price ?? 0) > 0) || ((a.feeAmount ?? 0) > 0 && finished));
  const reversible =
    a && a.settledAt && (a.settlement === 'ROOM' || a.settlement === 'PAID') && !a.reversedAt;

  const submit = async () => {
    const v = await form.validateFields();
    if (dialog === 'cancel') act.mutate({ path: '/cancel', body: { reason: v.reason, waiveFee: !!v.waiveFee } });
    if (dialog === 'noShow') act.mutate({ path: '/no-show', body: { waiveFee: !!v.waiveFee } });
    if (dialog === 'reverse') act.mutate({ path: '/reverse', body: { reason: v.reason } });
    if (dialog === 'pay')
      act.mutate({
        path: '/pay',
        body: { payments: [{ method: v.method, amount: v.amount, ...(v.reference ? { reference: v.reference } : {}) }] },
      });
    if (dialog === 'record')
      act.mutate({
        path: '/record',
        put: true,
        body: { therapistNotes: v.therapistNotes ?? null, contraindications: v.contraindications ?? null },
      });
  };
  const amountDue = a ? (a.status === 'COMPLETED' ? (a.price ?? 0) : (a.feeAmount ?? 0)) : 0;

  return (
    <Drawer open={!!id} onClose={onClose} title={t('appointment')} width={520} destroyOnHidden>
      {q.isLoading ? (
        <Spin />
      ) : q.isError ? (
        <Alert type="error" showIcon message={spaError(q.error)} />
      ) : a ? (
        <>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label={t('statusLabel')}>
              <StatusTag status={a.status} />
              {a.reversedAt ? <Tag color="red">{t('reversed')}</Tag> : null}
            </Descriptions.Item>
            <Descriptions.Item label={t('service')}>{a.serviceName}</Descriptions.Item>
            <Descriptions.Item label={t('guest')}>
              {a.guestName} {a.guestVip ? <Tag color="gold">VIP</Tag> : null}
            </Descriptions.Item>
            <Descriptions.Item label={t('when')}>
              {(a.localStart ?? a.startAt).replace('T', ' ').slice(0, 16)} →{' '}
              {(a.localEnd ?? a.endAt).slice(11, 16)}
            </Descriptions.Item>
            <Descriptions.Item label={t('therapist')}>{a.therapistName}</Descriptions.Item>
            <Descriptions.Item label={t('room')}>{a.treatmentRoomName ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('price')}>
              {a.packageEntitlementId ? <Tag color="purple">{t('package')}</Tag> : money(a.price, a.currency)}
            </Descriptions.Item>
            {a.feeAmount ? (
              <Descriptions.Item label={t('fee')}>{money(a.feeAmount, a.currency)}</Descriptions.Item>
            ) : null}
            <Descriptions.Item label={t('settlement.label')}>
              {a.settlement ? t(`settlement.${a.settlement}`) : t('settlement.due')}
            </Descriptions.Item>
            {a.preferences && (a.preferences.gender || a.preferences.pressure || a.preferences.note) ? (
              <Descriptions.Item label={t('preferences')}>
                {[
                  a.preferences.gender ? t(`gender.${a.preferences.gender}`) : null,
                  a.preferences.pressure ? t(`pressure.${a.preferences.pressure}`) : null,
                  a.preferences.note,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Descriptions.Item>
            ) : null}
            {a.cancelReason ? (
              <Descriptions.Item label={t('cancelReason')}>{a.cancelReason}</Descriptions.Item>
            ) : null}
          </Descriptions>
          {a.allergyAlerts?.length ? (
            <Alert
              style={{ marginTop: 12 }}
              type="warning"
              showIcon
              message={t('alerts.title')}
              description={a.allergyAlerts
                .map((x) => `${t(`alerts.${x.kind}`)}${x.label ? ` — ${x.label}` : ''}`)
                .join(' ; ')}
            />
          ) : null}
          {manage ? (
            <Space wrap style={{ marginTop: 16 }}>
              {a.status === 'BOOKED' ? (
                <Button onClick={() => act.mutate({ path: '/status', body: { status: 'CONFIRMED' } })}>
                  {t('actions.confirm')}
                </Button>
              ) : null}
              {open ? (
                <Button onClick={() => act.mutate({ path: '/status', body: { status: 'IN_PROGRESS' } })}>
                  {t('actions.start')}
                </Button>
              ) : null}
              {open || a.status === 'IN_PROGRESS' ? (
                <Button
                  type="primary"
                  onClick={() => act.mutate({ path: '/status', body: { status: 'COMPLETED' } })}
                >
                  {t('actions.complete')}
                </Button>
              ) : null}
              {open ? <Button onClick={() => setDialog('cancel')}>{t('actions.cancel')}</Button> : null}
              {open ? <Button danger onClick={() => setDialog('noShow')}>{t('actions.noShow')}</Button> : null}
              {due && a.stayId ? (
                <Button onClick={() => act.mutate({ path: '/charge-room', body: {} })}>
                  {t('actions.chargeRoom')}
                </Button>
              ) : null}
              {due ? (
                <Button
                  onClick={() => {
                    form.resetFields();
                    form.setFieldsValue({ method: 'CASH', amount: amountDue });
                    setDialog('pay');
                  }}
                >
                  {t('actions.pay')}
                </Button>
              ) : null}
              {reversible && can('folio.reverse') ? (
                <Button danger onClick={() => setDialog('reverse')}>
                  {t('actions.reverse')}
                </Button>
              ) : null}
            </Space>
          ) : null}
          {can('spa.records.write') && (a.status === 'IN_PROGRESS' || a.status === 'COMPLETED') ? (
            <div style={{ marginTop: 12 }}>
              <Button onClick={() => setDialog('record')}>{t('actions.record')}</Button>
            </div>
          ) : null}
          <Modal
            open={!!dialog}
            title={dialog ? t(`dialog.${dialog}`) : ''}
            onCancel={() => setDialog(null)}
            onOk={() => void submit().catch(() => undefined)}
            okButtonProps={{ loading: act.isPending }}
            destroyOnHidden
          >
            <Form form={form} layout="vertical">
              {dialog === 'cancel' || dialog === 'reverse' ? (
                <Form.Item
                  name="reason"
                  label={t('reason.label')}
                  rules={[{ required: true, min: 3, message: t('reason.min') }]}
                >
                  <Input.TextArea rows={2} maxLength={300} />
                </Form.Item>
              ) : null}
              {(dialog === 'cancel' || dialog === 'noShow') && can('spa.services.manage') ? (
                <Form.Item name="waiveFee" valuePropName="checked">
                  <Checkbox>{t('waiveFee')}</Checkbox>
                </Form.Item>
              ) : null}
              {dialog === 'noShow' ? <p>{t('noShowHint')}</p> : null}
              {dialog === 'pay' ? (
                <>
                  <Form.Item name="method" label={t('method')} rules={[{ required: true }]}>
                    <Select options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`methods.${m}`) }))} />
                  </Form.Item>
                  <Form.Item name="amount" label={t('amount')} rules={[{ required: true }]}>
                    <InputNumber min={1} precision={0} style={{ width: '100%' }} addonAfter={a.currency} />
                  </Form.Item>
                  <Form.Item name="reference" label={t('reference')}>
                    <Input maxLength={120} />
                  </Form.Item>
                </>
              ) : null}
              {dialog === 'record' ? (
                <>
                  <Alert type="info" showIcon message={t('recordPrivacy')} style={{ marginBottom: 12 }} />
                  <Form.Item name="therapistNotes" label={t('therapistNotes')}>
                    <Input.TextArea rows={4} maxLength={4000} />
                  </Form.Item>
                  <Form.Item name="contraindications" label={t('contraindications')}>
                    <Input.TextArea rows={2} maxLength={2000} />
                  </Form.Item>
                </>
              ) : null}
            </Form>
          </Modal>
        </>
      ) : null}
    </Drawer>
  );
}
