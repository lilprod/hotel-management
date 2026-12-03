import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, message } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { sKeys, spatch, spost } from './api';
import type { SpaService } from './api';
import { NoProperty, QueryState, money, useServices, useSpaError } from './common';

interface ServiceForm {
  nameFr: string;
  nameEn?: string;
  category?: string;
  durationMin: number;
  prepMin: number;
  bufferMin: number;
  price: number;
  requiredSkill?: string;
  roomTypeRequired?: string;
  preferredTherapistGender?: 'F' | 'M';
  allergens: string[];
  contraindications: string[];
  isActive: boolean;
}

/** Treatment catalogue (OP-61): duration, preparation, cleaning, integer price, resources. */
export function CatalogTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const q = useServices(propertyId);
  const [editing, setEditing] = useState<SpaService | 'new' | null>(null);
  const [form] = Form.useForm<ServiceForm>();
  const save = useMutation({
    mutationFn: (v: ServiceForm) => {
      const body = {
        name: { fr: v.nameFr, ...(v.nameEn ? { en: v.nameEn } : {}) },
        category: v.category || undefined,
        durationMin: v.durationMin,
        prepMin: v.prepMin ?? 0,
        bufferMin: v.bufferMin ?? 0,
        price: v.price,
        requiredSkill: v.requiredSkill || null,
        roomTypeRequired: v.roomTypeRequired || null,
        preferredTherapistGender: v.preferredTherapistGender ?? null,
        allergens: v.allergens ?? [],
        contraindications: v.contraindications ?? [],
        isActive: v.isActive,
      };
      return editing === 'new'
        ? spost('/services', { propertyId, ...body })
        : spatch(`/services/${(editing as SpaService).id}`, body);
    },
    onSuccess: () => {
      void message.success(t('saved'));
      setEditing(null);
      void qc.invalidateQueries({ queryKey: sKeys.services });
    },
    onError: (err) => void message.error(spaError(err)),
  });
  if (!propertyId) return <NoProperty />;
  const manage = can('spa.services.manage');

  const openForm = (s: SpaService | 'new') => {
    setEditing(s);
    form.setFieldsValue(
      s === 'new'
        ? { durationMin: 60, prepMin: 0, bufferMin: 15, price: 0, allergens: [], contraindications: [], isActive: true }
        : {
            nameFr: s.name.fr,
            nameEn: s.name.en,
            category: s.category ?? undefined,
            durationMin: s.durationMin,
            prepMin: s.prepMin,
            bufferMin: s.bufferMin,
            price: s.price,
            requiredSkill: s.requiredSkill ?? undefined,
            roomTypeRequired: s.roomTypeRequired ?? undefined,
            preferredTherapistGender: s.preferredTherapistGender ?? undefined,
            allergens: s.allergens,
            contraindications: s.contraindications,
            isActive: s.isActive,
          },
    );
  };

  return (
    <>
      {manage ? (
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} style={{ marginBottom: 12 }}>
          {t('catalog.new')}
        </Button>
      ) : null}
      <QueryState
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={!q.data?.length}
        emptyText={t('catalog.empty')}
      >
        <Table<SpaService>
          rowKey="id"
          size="small"
          scroll={{ x: 640 }}
          dataSource={q.data ?? []}
          pagination={false}
          onRow={(s) => (manage ? { onClick: () => openForm(s), style: { cursor: 'pointer' } } : {})}
          columns={[
            { title: t('service'), dataIndex: 'label' },
            { title: t('catalog.category'), dataIndex: 'category', render: (v: string | null) => v ?? '—' },
            {
              title: t('catalog.duration'),
              render: (_, s) => `${s.durationMin} min${s.prepMin || s.bufferMin ? ` (+${s.prepMin}/${s.bufferMin})` : ''}`,
            },
            { title: t('price'), align: 'right', render: (_, s) => money(s.price, s.currency) },
            {
              title: t('catalog.resources'),
              render: (_, s) => (
                <Space wrap size={4}>
                  {s.requiredSkill ? <Tag>{s.requiredSkill}</Tag> : null}
                  {s.roomTypeRequired ? <Tag color="blue">{s.roomTypeRequired}</Tag> : null}
                  {s.preferredTherapistGender ? <Tag color="magenta">{t(`gender.${s.preferredTherapistGender}`)}</Tag> : null}
                </Space>
              ),
            },
            {
              title: t('catalog.active'),
              render: (_, s) => (s.isActive ? <Tag color="green">{t('yes')}</Tag> : <Tag>{t('no')}</Tag>),
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!editing}
        title={editing === 'new' ? t('catalog.new') : t('catalog.edit')}
        onCancel={() => setEditing(null)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v)).catch(() => undefined)}
        okButtonProps={{ loading: save.isPending }}
        width={640}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Space wrap align="start">
            <Form.Item name="nameFr" label={t('catalog.nameFr')} rules={[{ required: true, message: t('required') }]}>
              <Input maxLength={160} />
            </Form.Item>
            <Form.Item name="nameEn" label={t('catalog.nameEn')}>
              <Input maxLength={160} />
            </Form.Item>
            <Form.Item name="category" label={t('catalog.category')}>
              <Input maxLength={40} />
            </Form.Item>
          </Space>
          <Space wrap align="start">
            <Form.Item name="durationMin" label={t('catalog.durationMin')} rules={[{ required: true }]}>
              <InputNumber min={5} max={480} precision={0} />
            </Form.Item>
            <Form.Item name="prepMin" label={t('catalog.prepMin')}>
              <InputNumber min={0} max={120} precision={0} />
            </Form.Item>
            <Form.Item name="bufferMin" label={t('catalog.bufferMin')}>
              <InputNumber min={0} max={120} precision={0} />
            </Form.Item>
            <Form.Item name="price" label={t('price')} rules={[{ required: true }]}>
              <InputNumber min={0} precision={0} addonAfter="XOF" />
            </Form.Item>
          </Space>
          <Space wrap align="start">
            <Form.Item name="requiredSkill" label={t('catalog.skill')}>
              <Input maxLength={40} />
            </Form.Item>
            <Form.Item name="roomTypeRequired" label={t('catalog.roomType')}>
              <Input maxLength={40} />
            </Form.Item>
            <Form.Item name="preferredTherapistGender" label={t('preferredGender')}>
              <Select
                allowClear
                style={{ minWidth: 120 }}
                options={[
                  { value: 'F', label: t('gender.F') },
                  { value: 'M', label: t('gender.M') },
                ]}
              />
            </Form.Item>
          </Space>
          <Form.Item name="allergens" label={t('allergens')}>
            <Select mode="tags" tokenSeparators={[',']} />
          </Form.Item>
          <Form.Item name="contraindications" label={t('contraindications')}>
            <Select mode="tags" tokenSeparators={[',']} />
          </Form.Item>
          <Form.Item name="isActive" label={t('catalog.active')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
