import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { sKeys, sget, spost, qs } from './api';
import type { Appointment, Gender, Slot, SpaAlert } from './api';
import { GuestSelect, money, today, useServices, useSpaError } from './common';
import { DateInput } from '../components/DateInput';

interface Prefill {
  date?: string;
  therapistId?: string;
  guestId?: string;
  packageEntitlementId?: string;
  serviceId?: string;
}

/**
 * Booking (OP-62): treatment, client and day, then the server proposes free slots (therapist AND
 * room, preparation included, preferred gender first). Allergy / contra-indication alerts
 * (EX-44) must be acknowledged; a slot taken meanwhile comes back as a clear conflict.
 */
export function BookingModal({
  propertyId,
  open,
  prefill,
  onClose,
}: {
  propertyId: string;
  open: boolean;
  prefill?: Prefill;
  onClose: () => void;
}) {
  const { t } = useTranslation('spa');
  const qc = useQueryClient();
  const spaError = useSpaError();
  const services = useServices(propertyId);
  const [form] = Form.useForm<{
    serviceId: string;
    guestId: string;
    date: string;
    gender?: Gender;
    pressure?: string;
    note?: string;
  }>();
  const [query, setQuery] = useState<{ serviceId: string; date: string; gender?: Gender } | null>(
    null,
  );
  const [picked, setPicked] = useState<Slot | null>(null);
  const [alerts, setAlerts] = useState<SpaAlert[] | null>(null);
  const [ack, setAck] = useState(false);

  const slots = useQuery({
    queryKey: [...sKeys.availability, propertyId, query],
    queryFn: () =>
      sget<{ slots: Slot[]; timezone: string }>(
        `/availability${qs({
          propertyId,
          serviceId: query!.serviceId,
          date: query!.date,
          gender: query!.gender,
          therapistId: prefill?.therapistId,
          limit: 60,
        })}`,
      ),
    enabled: !!query,
  });

  const book = useMutation({
    mutationFn: (acknowledge: boolean) => {
      const v = form.getFieldsValue();
      return spost<Appointment>('/appointments', {
        propertyId,
        serviceId: v.serviceId,
        guestId: v.guestId,
        startAt: picked!.start,
        therapistId: picked!.therapistId,
        ...(picked!.roomId ? { treatmentRoomId: picked!.roomId } : {}),
        preferences: {
          ...(v.gender ? { gender: v.gender } : {}),
          ...(v.pressure ? { pressure: v.pressure } : {}),
          ...(v.note ? { note: v.note } : {}),
        },
        ...(prefill?.packageEntitlementId
          ? { packageEntitlementId: prefill.packageEntitlementId }
          : {}),
        acknowledgeAlerts: acknowledge,
      });
    },
    onSuccess: () => {
      void message.success(t('booked'));
      void qc.invalidateQueries({ queryKey: sKeys.all });
      reset();
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.reason === 'ALERTS') {
        setAlerts((err.meta?.['alerts'] as SpaAlert[] | undefined) ?? []);
        return;
      }
      void message.error(spaError(err));
      if (err instanceof ApiError && err.status === 409) {
        setPicked(null);
        void slots.refetch();
      }
    },
  });

  function reset() {
    form.resetFields();
    setQuery(null);
    setPicked(null);
    setAlerts(null);
    setAck(false);
  }

  const search = async () => {
    const v = await form.validateFields(['serviceId', 'guestId', 'date']);
    const g = form.getFieldValue('gender') as Gender | undefined;
    setPicked(null);
    setAlerts(null);
    setQuery({ serviceId: v.serviceId, date: v.date, ...(g ? { gender: g } : {}) });
  };

  const service = services.data?.find((s) => s.id === form.getFieldValue('serviceId'));

  return (
    <Modal
      open={open}
      title={t('book.title')}
      onCancel={() => {
        reset();
        onClose();
      }}
      width={720}
      okText={t('book.confirm')}
      okButtonProps={{ disabled: !picked || (!!alerts && !ack), loading: book.isPending }}
      onOk={() => book.mutate(!!alerts && ack)}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          date: prefill?.date ?? today(),
          serviceId: prefill?.serviceId,
          guestId: prefill?.guestId,
        }}
      >
        <Space wrap style={{ width: '100%' }} align="start">
          <Form.Item
            name="serviceId"
            label={t('service')}
            rules={[{ required: true, message: t('required') }]}
          >
            <Select
              style={{ minWidth: 240 }}
              loading={services.isLoading}
              options={(services.data ?? [])
                .filter((s) => s.isActive)
                .map((s) => ({
                  value: s.id,
                  label: `${s.label} · ${s.durationMin} min · ${money(s.price, s.currency)}`,
                }))}
            />
          </Form.Item>
          <Form.Item
            name="guestId"
            label={t('guest')}
            rules={[{ required: true, message: t('required') }]}
          >
            <GuestSelect />
          </Form.Item>
          <Form.Item name="date" label={t('date')} rules={[{ required: true }]}>
            <DateInput aria-label={t('date')} />
          </Form.Item>
          <Form.Item name="gender" label={t('preferredGender')}>
            <Radio.Group
              optionType="button"
              options={[
                { value: 'F', label: t('gender.F') },
                { value: 'M', label: t('gender.M') },
              ]}
            />
          </Form.Item>
          <Form.Item name="pressure" label={t('pressure.label')}>
            <Select
              allowClear
              style={{ minWidth: 140 }}
              options={['LIGHT', 'MEDIUM', 'FIRM'].map((p) => ({ value: p, label: t(`pressure.${p}`) }))}
            />
          </Form.Item>
        </Space>
        <Form.Item name="note" label={t('notes')}>
          <Input.TextArea rows={2} maxLength={300} />
        </Form.Item>
      </Form>
      <Button onClick={() => void search().catch(() => undefined)} type="default">
        {t('book.findSlots')}
      </Button>
      {service?.allergens.length ? (
        <div style={{ marginTop: 8 }}>
          {t('allergens')}:{' '}
          {service.allergens.map((a) => (
            <Tag key={a}>{a}</Tag>
          ))}
        </div>
      ) : null}
      <div style={{ marginTop: 12 }} aria-live="polite">
        {slots.isFetching ? (
          <Spin />
        ) : slots.isError ? (
          <Alert type="error" message={spaError(slots.error)} showIcon />
        ) : query && !slots.data?.slots.length ? (
          <Empty description={t('book.noSlot')} />
        ) : slots.data ? (
          <List
            size="small"
            aria-label={t('book.proposals')}
            dataSource={slots.data.slots}
            style={{ maxHeight: 260, overflow: 'auto' }}
            renderItem={(s) => {
              const active = picked?.start === s.start && picked.therapistId === s.therapistId;
              return (
                <List.Item
                  onClick={() => setPicked(s)}
                  style={{ cursor: 'pointer', background: active ? 'rgba(22,119,255,0.08)' : undefined }}
                  actions={[
                    <Button
                      key="pick"
                      size="small"
                      type={active ? 'primary' : 'default'}
                      onClick={() => setPicked(s)}
                    >
                      {active ? t('book.picked') : t('book.pick')}
                    </Button>,
                  ]}
                >
                  <Space wrap>
                    <strong>{s.localStart.slice(11, 16)}</strong>
                    <span>{s.therapistName}</span>
                    {s.roomName ? <Tag>{s.roomName}</Tag> : null}
                    {s.genderMatch ? null : <Tag color="orange">{t('book.otherGender')}</Tag>}
                  </Space>
                </List.Item>
              );
            }}
          />
        ) : null}
      </div>
      {alerts ? (
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          message={t('alerts.title')}
          description={
            <>
              <ul style={{ paddingInlineStart: 18, margin: 0 }}>
                {alerts.map((a, i) => (
                  <li key={i}>
                    {t(`alerts.${a.kind}`)}
                    {a.label ? ` — ${a.label}` : ''}
                    {a.allergy ? ` (${a.allergy})` : ''}
                    {a.restricted ? ` — ${t('alerts.restricted')}` : a.detail ? ` — ${a.detail}` : ''}
                  </li>
                ))}
              </ul>
              <Checkbox checked={ack} onChange={(e) => setAck(e.target.checked)}>
                {t('alerts.acknowledge')}
              </Checkbox>
            </>
          }
        />
      ) : null}
    </Modal>
  );
}
