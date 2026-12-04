import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntApp,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { del, rKeys, rget, rpatch, rpost, useRestaurantError } from './api';
import type { Outlet, TableRow } from './api';
import { NoProperty, OutletSelect, QueryState, useActiveOutlet } from './common';

const OUTLET_TYPES = ['RESTAURANT', 'BAR', 'ROOM_SERVICE'] as const;

interface OutletForm {
  name: string;
  type: (typeof OUTLET_TYPES)[number];
  hours?: string;
  stations?: string;
}
interface TableForm {
  number: string;
  zone?: string;
  capacity: number;
  shape?: 'SQUARE' | 'ROUND' | 'RECT';
  posX?: number;
  posY?: number;
  outOfService?: boolean;
}

/** Outlets (hours, kitchen stations) and the floor plan editor (zones, tables, capacity, x/y, shape). */
export function SetupTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const qc = useQueryClient();
  const { query, outlets, outlet, outletId, setOutletId } = useActiveOutlet(propertyId);
  const [editOutlet, setEditOutlet] = useState<Outlet | 'new' | null>(null);
  const [editTable, setEditTable] = useState<TableRow | 'new' | null>(null);
  const [outletForm] = Form.useForm<OutletForm>();
  const [tableForm] = Form.useForm<TableForm>();

  const tables = useQuery({
    queryKey: [...rKeys.tables, outletId],
    queryFn: async () => (await rget<{ items: TableRow[] }>(`/outlets/${outletId}/tables`)).items,
    enabled: !!outletId,
  });
  const fail = (e: unknown) => void message.error(toMessage(e));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['restaurant'] });
    void message.success(t('setup.saved'));
  };

  const saveOutlet = useMutation({
    mutationFn: (v: OutletForm) => {
      const stations = (v.stations ?? '')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .map((code) => ({ code, name: code }));
      const hours = v.hours?.trim() ? { daily: v.hours.trim() } : null;
      const body = { name: v.name, openingHours: hours, kitchenConfig: { stations, screen: true } };
      return editOutlet && editOutlet !== 'new'
        ? rpatch(`/outlets/${editOutlet.id}`, body)
        : rpost('/outlets', { ...body, propertyId, type: v.type });
    },
    onSuccess: () => {
      setEditOutlet(null);
      refresh();
    },
    onError: fail,
  });
  const saveTable = useMutation({
    mutationFn: (v: TableForm) => {
      const body = {
        number: v.number,
        zone: v.zone || null,
        capacity: v.capacity,
        shape: v.shape ?? null,
        posX: v.posX ?? null,
        posY: v.posY ?? null,
      };
      return editTable && editTable !== 'new'
        ? rpatch(`/outlets/${outletId}/tables/${editTable.id}`, {
            ...body,
            outOfService: !!v.outOfService,
          })
        : rpost(`/outlets/${outletId}/tables`, body);
    },
    onSuccess: () => {
      setEditTable(null);
      refresh();
    },
    onError: fail,
  });
  const removeTable = useMutation({
    mutationFn: (id: string) => del(`/outlets/${outletId}/tables/${id}`),
    onSuccess: refresh,
    onError: fail,
  });

  if (!propertyId) return <NoProperty />;
  const manageOutlets = can('restaurant.outlets.manage');
  const manageTables = can('restaurant.tables.manage');

  return (
    <>
      <Flex gap={12} wrap align="center" justify="space-between" style={{ marginBottom: 12 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t('setup.outlets')}
        </Typography.Title>
        {manageOutlets ? (
          <Button
            icon={<PlusOutlined />}
            onClick={() => {
              outletForm.resetFields();
              outletForm.setFieldsValue({ type: 'RESTAURANT' });
              setEditOutlet('new');
            }}
          >
            {t('setup.addOutlet')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={query.isLoading}
        error={query.isError}
        onRetry={() => void query.refetch()}
        empty={outlets.length === 0}
        emptyText={t('noOutlet')}
      >
        <Table<Outlet>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={outlets}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('setup.name'), dataIndex: 'name' },
            {
              title: t('setup.type'),
              key: 'type',
              render: (_: unknown, o) => t(`outletType.${o.type}`),
            },
            {
              title: t('setup.hours'),
              key: 'hours',
              render: (_: unknown, o) => Object.values(o.openingHours ?? {}).join(' · ') || '—',
            },
            {
              title: t('setup.stations'),
              key: 'stations',
              render: (_: unknown, o) =>
                o.kitchenConfig.stations.map((s) => <Tag key={s.code}>{s.code}</Tag>),
            },
            {
              title: '',
              key: 'a',
              render: (_: unknown, o) =>
                manageOutlets ? (
                  <Button
                    size="small"
                    onClick={() => {
                      outletForm.resetFields();
                      outletForm.setFieldsValue({
                        name: o.name,
                        type: o.type as OutletForm['type'],
                        hours: Object.values(o.openingHours ?? {})[0],
                        stations: o.kitchenConfig.stations.map((s) => s.code).join(', '),
                      });
                      setEditOutlet(o);
                    }}
                  >
                    {t('menu.edit')}
                  </Button>
                ) : null,
            },
          ]}
        />

        <Flex
          gap={12}
          wrap
          align="center"
          justify="space-between"
          style={{ margin: '24px 0 12px' }}
        >
          <Flex gap={12} wrap align="center">
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t('setup.tables')}
            </Typography.Title>
            <OutletSelect outlets={outlets} value={outletId} onChange={setOutletId} />
          </Flex>
          {manageTables && outlet ? (
            <Button
              icon={<PlusOutlined />}
              onClick={() => {
                tableForm.resetFields();
                tableForm.setFieldsValue({ capacity: 4 });
                setEditTable('new');
              }}
            >
              {t('setup.addTable')}
            </Button>
          ) : null}
        </Flex>
        <Table<TableRow>
          rowKey="id"
          size="small"
          pagination={false}
          loading={tables.isLoading}
          dataSource={tables.data ?? []}
          locale={{ emptyText: t('setup.noTables') }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('setup.number'), dataIndex: 'number' },
            { title: t('setup.zone'), key: 'zone', render: (_: unknown, r) => r.zone ?? '—' },
            { title: t('setup.capacity'), dataIndex: 'capacity' },
            {
              title: t('setup.shape'),
              key: 'shape',
              render: (_: unknown, r) => (r.shape ? t(`setup.shapes.${r.shape}`) : '—'),
            },
            {
              title: 'x / y',
              key: 'xy',
              render: (_: unknown, r) => (r.posX !== null ? `${r.posX} / ${r.posY}` : '—'),
            },
            {
              title: '',
              key: 'a',
              render: (_: unknown, r) =>
                manageTables ? (
                  <Flex gap={8}>
                    <Button
                      size="small"
                      onClick={() => {
                        tableForm.resetFields();
                        tableForm.setFieldsValue({
                          number: r.number,
                          zone: r.zone ?? undefined,
                          capacity: r.capacity,
                          shape: r.shape ?? undefined,
                          posX: r.posX ?? undefined,
                          posY: r.posY ?? undefined,
                        });
                        setEditTable(r);
                      }}
                    >
                      {t('menu.edit')}
                    </Button>
                    <Button size="small" danger onClick={() => removeTable.mutate(r.id)}>
                      {t('setup.delete')}
                    </Button>
                  </Flex>
                ) : null,
            },
          ]}
        />
      </QueryState>

      <Modal
        open={editOutlet !== null}
        title={editOutlet === 'new' ? t('setup.addOutlet') : t('menu.edit')}
        onCancel={() => setEditOutlet(null)}
        onOk={() => void outletForm.validateFields().then((v) => saveOutlet.mutate(v))}
        okText={t('setup.save')}
        cancelText={t('cancel')}
        okButtonProps={{ loading: saveOutlet.isPending }}
        destroyOnHidden
      >
        <Form form={outletForm} layout="vertical">
          <Form.Item name="name" label={t('setup.name')} rules={[{ required: true }]}>
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="type" label={t('setup.type')} rules={[{ required: true }]}>
            <Select
              disabled={editOutlet !== 'new'}
              options={OUTLET_TYPES.map((o) => ({ value: o, label: t(`outletType.${o}`) }))}
            />
          </Form.Item>
          <Form.Item
            name="hours"
            label={t('setup.hours')}
            rules={[{ pattern: /^\d\d:\d\d-\d\d:\d\d$/ }]}
          >
            <Input placeholder="12:00-22:30" />
          </Form.Item>
          <Form.Item name="stations" label={t('setup.stations')}>
            <Input placeholder="GRILL, CUISINE, BAR" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={editTable !== null}
        title={editTable === 'new' ? t('setup.addTable') : t('menu.edit')}
        onCancel={() => setEditTable(null)}
        onOk={() => void tableForm.validateFields().then((v) => saveTable.mutate(v))}
        okText={t('setup.save')}
        cancelText={t('cancel')}
        okButtonProps={{ loading: saveTable.isPending }}
        destroyOnHidden
      >
        <Form form={tableForm} layout="vertical">
          <Form.Item name="number" label={t('setup.number')} rules={[{ required: true }]}>
            <Input maxLength={20} />
          </Form.Item>
          <Form.Item name="zone" label={t('setup.zone')}>
            <Input maxLength={60} />
          </Form.Item>
          <Form.Item name="capacity" label={t('setup.capacity')} rules={[{ required: true }]}>
            <InputNumber min={1} max={60} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="shape" label={t('setup.shape')}>
            <Select
              allowClear
              options={(['SQUARE', 'ROUND', 'RECT'] as const).map((s) => ({
                value: s,
                label: t(`setup.shapes.${s}`),
              }))}
            />
          </Form.Item>
          <Form.Item name="posX" label={t('setup.posX')}>
            <InputNumber min={0} max={5000} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="posY" label={t('setup.posY')}>
            <InputNumber min={0} max={5000} style={{ width: '100%' }} />
          </Form.Item>
          {editTable && editTable !== 'new' ? (
            <Form.Item name="outOfService" label={t('setup.outOfService')} valuePropName="checked">
              <Switch />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
    </>
  );
}
