import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Checkbox, Form, Input, Modal, Select, Space, Table, Tag, message } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { qs, sKeys, sdel, sget, spost, sput } from './api';
import type { Therapist, TreatmentRoom, Unavailability } from './api';
import { NoProperty, QueryState, addDays, instantOf, today, useRooms, useSpaError, useTherapists } from './common';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

/** Therapists with their weekly hours, treatment rooms and unavailabilities (OP-61). */
export function TeamTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const therapists = useTherapists(propertyId);
  const rooms = useRooms(propertyId);
  const [dialog, setDialog] = useState<null | 'therapist' | 'room' | 'unavailability' | { hours: Therapist }>(null);
  const [form] = Form.useForm();
  const from = today();
  const to = addDays(from, 30);
  const unav = useQuery({
    queryKey: [...sKeys.unavailabilities, propertyId, from],
    queryFn: async () =>
      (await sget<{ items: Unavailability[]; timezone?: string }>(`/unavailabilities${qs({ propertyId, from, to })}`)),
    enabled: !!propertyId,
  });
  const done = () => {
    void message.success(t('saved'));
    setDialog(null);
    form.resetFields();
    void qc.invalidateQueries({ queryKey: sKeys.all });
  };
  const save = useMutation({
    mutationFn: async (v: Record<string, unknown>) => {
      if (dialog === 'therapist')
        return spost('/therapists', {
          propertyId,
          firstName: v.firstName,
          lastName: v.lastName,
          gender: v.gender ?? null,
          skills: v.skills ?? [],
        });
      if (dialog === 'room')
        return spost('/rooms', { propertyId, name: v.name, capabilities: v.capabilities ?? [] });
      if (dialog === 'unavailability') {
        // Local times of the property (the list carries its time zone).
        const tz = unav.data?.timezone ?? 'UTC';
        return spost('/unavailabilities', {
          propertyId,
          kind: v.kind,
          therapistId: v.kind === 'ABSENCE' ? v.resourceId : null,
          treatmentRoomId: v.kind === 'MAINTENANCE' ? v.resourceId : null,
          startAt: instantOf(String(v.start), tz),
          endAt: instantOf(String(v.end), tz),
          reason: v.reason || undefined,
        });
      }
      if (dialog && typeof dialog === 'object') {
        const days = (v.days as number[] | undefined) ?? [];
        return sput(`/therapists/${dialog.hours.id}/hours`, {
          hours: days.map((weekday) => ({ weekday, start: v.start, end: v.end })),
        });
      }
      return null;
    },
    onSuccess: done,
    onError: (err) => void message.error(spaError(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => sdel(`/unavailabilities/${id}`),
    onSuccess: done,
    onError: (err) => void message.error(spaError(err)),
  });
  if (!propertyId) return <NoProperty />;
  const manage = can('spa.services.manage');
  const name = (id: string | null) =>
    therapists.data?.find((x) => x.id === id)?.name ?? rooms.data?.find((r) => r.id === id)?.name ?? '—';

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="large">
      <Card
        title={t('therapists')}
        size="small"
        extra={
          manage ? (
            <Button size="small" icon={<PlusOutlined />} onClick={() => setDialog('therapist')}>
              {t('team.newTherapist')}
            </Button>
          ) : null
        }
      >
        <QueryState
          loading={therapists.isLoading}
          error={therapists.error}
          onRetry={() => void therapists.refetch()}
          empty={!therapists.data?.length}
          emptyText={t('noTherapist')}
        >
          <Table<Therapist>
            rowKey="id"
            size="small"
            pagination={false}
            scroll={{ x: 560 }}
            dataSource={therapists.data ?? []}
            columns={[
              { title: t('therapist'), dataIndex: 'name' },
              { title: t('team.gender'), render: (_, x) => (x.gender ? t(`gender.${x.gender}`) : '—') },
              { title: t('catalog.skill'), render: (_, x) => x.skills.map((s) => <Tag key={s}>{s}</Tag>) },
              {
                title: t('team.hours'),
                render: (_, x) =>
                  x.hours.length
                    ? x.hours.map((h) => `${t(`weekday.${h.weekday}`)} ${h.start}–${h.end}`).join(', ')
                    : t('team.noHours'),
              },
              {
                title: '',
                render: (_, x) =>
                  manage ? (
                    <Button
                      size="small"
                      onClick={() => {
                        form.resetFields();
                        form.setFieldsValue({
                          days: x.hours.map((h) => h.weekday),
                          start: x.hours[0]?.start ?? '09:00',
                          end: x.hours[0]?.end ?? '18:00',
                        });
                        setDialog({ hours: x });
                      }}
                    >
                      {t('team.editHours')}
                    </Button>
                  ) : null,
              },
            ]}
          />
        </QueryState>
        <p style={{ marginTop: 8, opacity: 0.7 }}>{t('team.hrHint')}</p>
      </Card>
      <Card
        title={t('rooms')}
        size="small"
        extra={
          manage ? (
            <Button size="small" icon={<PlusOutlined />} onClick={() => setDialog('room')}>
              {t('team.newRoom')}
            </Button>
          ) : null
        }
      >
        <QueryState
          loading={rooms.isLoading}
          error={rooms.error}
          onRetry={() => void rooms.refetch()}
          empty={!rooms.data?.length}
          emptyText={t('team.noRoom')}
        >
          <Table<TreatmentRoom>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={rooms.data ?? []}
            columns={[
              { title: t('room'), dataIndex: 'name' },
              { title: t('team.capabilities'), render: (_, r) => r.capabilities.map((c) => <Tag key={c}>{c}</Tag>) },
            ]}
          />
        </QueryState>
      </Card>
      <Card
        title={t('team.unavailabilities')}
        size="small"
        extra={
          manage ? (
            <Button size="small" icon={<PlusOutlined />} onClick={() => setDialog('unavailability')}>
              {t('team.newUnavailability')}
            </Button>
          ) : null
        }
      >
        <QueryState
          loading={unav.isLoading}
          error={unav.error}
          onRetry={() => void unav.refetch()}
          empty={!unav.data?.items.length}
          emptyText={t('team.noUnavailability')}
        >
          <Table<Unavailability>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={unav.data?.items ?? []}
            columns={[
              { title: t('team.kind'), render: (_, u) => t(`unavailability.${u.kind}`) },
              { title: t('team.resource'), render: (_, u) => (u.kind === 'CLOSURE' ? t('team.allSpa') : name(u.therapistId ?? u.treatmentRoomId)) },
              { title: t('when'), render: (_, u) => `${u.localStart.replace('T', ' ')} → ${u.localEnd.replace('T', ' ')}` },
              { title: t('reason.label'), dataIndex: 'reason' },
              {
                title: '',
                render: (_, u) =>
                  manage ? (
                    <Button size="small" danger onClick={() => remove.mutate(u.id)}>
                      {t('delete')}
                    </Button>
                  ) : null,
              },
            ]}
          />
        </QueryState>
      </Card>
      <Modal
        open={!!dialog}
        title={
          dialog === 'therapist'
            ? t('team.newTherapist')
            : dialog === 'room'
              ? t('team.newRoom')
              : dialog === 'unavailability'
                ? t('team.newUnavailability')
                : t('team.editHours')
        }
        onCancel={() => setDialog(null)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v as Record<string, unknown>)).catch(() => undefined)}
        okButtonProps={{ loading: save.isPending }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          {dialog === 'therapist' ? (
            <>
              <Form.Item name="firstName" label={t('team.firstName')} rules={[{ required: true, message: t('required') }]}>
                <Input maxLength={80} />
              </Form.Item>
              <Form.Item name="lastName" label={t('team.lastName')} rules={[{ required: true, message: t('required') }]}>
                <Input maxLength={80} />
              </Form.Item>
              <Form.Item name="gender" label={t('team.gender')}>
                <Select allowClear options={[{ value: 'F', label: t('gender.F') }, { value: 'M', label: t('gender.M') }]} />
              </Form.Item>
              <Form.Item name="skills" label={t('catalog.skill')}>
                <Select mode="tags" />
              </Form.Item>
            </>
          ) : null}
          {dialog === 'room' ? (
            <>
              <Form.Item name="name" label={t('room')} rules={[{ required: true, message: t('required') }]}>
                <Input maxLength={80} />
              </Form.Item>
              <Form.Item name="capabilities" label={t('team.capabilities')}>
                <Select mode="tags" />
              </Form.Item>
            </>
          ) : null}
          {dialog === 'unavailability' ? (
            <>
              <Form.Item name="kind" label={t('team.kind')} initialValue="ABSENCE" rules={[{ required: true }]}>
                <Select options={['ABSENCE', 'MAINTENANCE', 'CLOSURE'].map((k) => ({ value: k, label: t(`unavailability.${k}`) }))} />
              </Form.Item>
              <Form.Item noStyle shouldUpdate>
                {({ getFieldValue }) =>
                  getFieldValue('kind') === 'CLOSURE' ? null : (
                    <Form.Item name="resourceId" label={t('team.resource')} rules={[{ required: true, message: t('required') }]}>
                      <Select
                        options={(getFieldValue('kind') === 'ABSENCE' ? (therapists.data ?? []) : (rooms.data ?? [])).map((x) => ({
                          value: x.id,
                          label: x.name,
                        }))}
                      />
                    </Form.Item>
                  )
                }
              </Form.Item>
              <Space wrap>
                <Form.Item name="start" label={t('team.start')} rules={[{ required: true, message: t('required') }]}>
                  <Input type="datetime-local" />
                </Form.Item>
                <Form.Item name="end" label={t('team.end')} rules={[{ required: true, message: t('required') }]}>
                  <Input type="datetime-local" />
                </Form.Item>
              </Space>
              <Form.Item name="reason" label={t('reason.label')}>
                <Input maxLength={200} />
              </Form.Item>
            </>
          ) : null}
          {dialog && typeof dialog === 'object' ? (
            <>
              <Form.Item name="days" label={t('team.days')}>
                <Checkbox.Group options={WEEKDAYS.map((d) => ({ value: d, label: t(`weekday.${d}`) }))} />
              </Form.Item>
              <Space wrap>
                <Form.Item name="start" label={t('team.start')} rules={[{ required: true }]}>
                  <Input type="time" />
                </Form.Item>
                <Form.Item name="end" label={t('team.end')} rules={[{ required: true }]}>
                  <Input type="time" />
                </Form.Item>
              </Space>
            </>
          ) : null}
        </Form>
      </Modal>
    </Space>
  );
}
