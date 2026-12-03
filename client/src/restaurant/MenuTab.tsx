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
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ALLERGEN_LABELS, ALLERGENS, DIETARY_TAG_LABELS, DIETARY_TAGS } from '@hm/shared';

import { useCan } from '../auth/useCan';
import { formatXof, rKeys, rget, rpost, rpatch, put, useRestaurantError } from './api';
import type { Menu, MenuItem } from './api';
import { NoProperty, OutletSelect, QueryState, useActiveOutlet } from './common';

interface ItemForm {
  nameFr: string;
  nameEn?: string;
  price: number;
  categoryId?: string;
  station?: string;
  dietaryTags: string[];
  allergens: string[];
}

/** Menu admin: categories, dishes (price, allergens, diets), sold-out switch, daily specials. */
export function MenuTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('restaurant');
  const lang = i18n.language === 'en' ? 'en' : 'fr';
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const manage = can('restaurant.menu.manage');
  const qc = useQueryClient();
  const { query, outlets, outlet, outletId, setOutletId } = useActiveOutlet(propertyId);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<MenuItem | 'new' | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [special, setSpecial] = useState<{
    itemId?: string;
    from: string;
    to: string;
    price: number | null;
  } | null>(null);
  const [form] = Form.useForm<ItemForm>();

  const menu = useQuery({
    queryKey: [...rKeys.menu, outletId, 'admin'],
    queryFn: () => rget<Menu>(`/outlets/${outletId}/menu?includeInactive=true`),
    enabled: !!outletId,
  });
  const done = () => {
    void qc.invalidateQueries({ queryKey: rKeys.menu });
    void message.success(t('menu.saved'));
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const availability = useMutation({
    mutationFn: (v: { id: string; isAvailable: boolean }) =>
      put(`/outlets/${outletId}/menu/items/${v.id}/availability`, { isAvailable: v.isAvailable }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: rKeys.menu }),
    onError: fail,
  });
  const save = useMutation({
    mutationFn: (v: ItemForm) => {
      const body = {
        name: { fr: v.nameFr, ...(v.nameEn ? { en: v.nameEn } : {}) },
        price: v.price,
        categoryId: v.categoryId ?? null,
        station: v.station ?? null,
        dietaryTags: v.dietaryTags,
        allergens: v.allergens,
      };
      return editing && editing !== 'new'
        ? rpatch(`/outlets/${outletId}/menu/items/${editing.id}`, body)
        : rpost(`/outlets/${outletId}/menu/items`, body);
    },
    onSuccess: () => {
      setEditing(null);
      done();
    },
    onError: fail,
  });
  const addCategory = useMutation({
    mutationFn: (fr: string) => rpost(`/outlets/${outletId}/menu/categories`, { name: { fr } }),
    onSuccess: () => {
      setCategory(null);
      done();
    },
    onError: fail,
  });
  const addSpecial = useMutation({
    mutationFn: () =>
      rpost(`/outlets/${outletId}/menu/specials`, {
        menuItemId: special!.itemId,
        fromDate: special!.from,
        toDate: special!.to,
        specialPrice: special!.price,
      }),
    onSuccess: () => {
      setSpecial(null);
      done();
    },
    onError: fail,
  });

  if (!propertyId) return <NoProperty />;
  const items = [
    ...(menu.data?.categories.flatMap((c) => c.items) ?? []),
    ...(menu.data?.uncategorized ?? []),
  ];
  const categoryName = (id: string | null) =>
    menu.data?.categories.find((c) => c.id === id)?.name.fr ?? '—';
  const shown = items.filter((i) =>
    `${i.name.fr} ${i.name.en ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  );

  const openEdit = (i: MenuItem | 'new') => {
    setEditing(i);
    form.resetFields();
    if (i !== 'new')
      form.setFieldsValue({
        nameFr: i.name.fr,
        nameEn: i.name.en ?? undefined,
        price: i.price,
        categoryId: i.categoryId ?? undefined,
        station: i.station ?? undefined,
        dietaryTags: i.dietaryTags,
        allergens: i.allergens,
      });
    else form.setFieldsValue({ dietaryTags: [], allergens: [] });
  };

  return (
    <QueryState
      loading={query.isLoading}
      error={query.isError}
      onRetry={() => void query.refetch()}
      empty={outlets.length === 0}
      emptyText={t('noOutlet')}
    >
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <OutletSelect outlets={outlets} value={outletId} onChange={setOutletId} />
        <Input.Search
          allowClear
          aria-label={t('menu.search')}
          placeholder={t('menu.search')}
          onSearch={setSearch}
          onChange={(e) => setSearch(e.target.value)}
          style={{ maxWidth: 240 }}
        />
        {manage ? (
          <Space wrap>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openEdit('new')}>
              {t('menu.add')}
            </Button>
            <Button onClick={() => setCategory('')}>{t('menu.addCategory')}</Button>
            <Button onClick={() => setSpecial({ from: '', to: '', price: null })}>
              {t('menu.addSpecial')}
            </Button>
          </Space>
        ) : null}
      </Flex>
      <QueryState
        loading={menu.isLoading}
        error={menu.isError}
        errorMessage={menu.isError ? toMessage(menu.error) : undefined}
        onRetry={() => void menu.refetch()}
        empty={items.length === 0}
        emptyText={t('menu.empty')}
      >
        <Table<MenuItem>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={shown}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('menu.item'),
              key: 'name',
              render: (_: unknown, i) => i.name[lang] ?? i.name.fr,
            },
            {
              title: t('menu.category'),
              key: 'cat',
              render: (_: unknown, i) => categoryName(i.categoryId),
            },
            {
              title: t('menu.price'),
              key: 'price',
              align: 'right',
              render: (_: unknown, i) => (
                <>
                  {formatXof(i.price, i18n.language)}
                  {i.special ? (
                    <Tag color="gold" style={{ marginLeft: 4 }}>
                      {formatXof(i.special.price, i18n.language)}
                    </Tag>
                  ) : null}
                </>
              ),
            },
            {
              title: t('menu.allergens'),
              key: 'allergens',
              render: (_: unknown, i) =>
                i.allergens.length ? (
                  <Space size={2} wrap>
                    {i.allergens.map((a) => (
                      <Tag key={a} color="orange">
                        {ALLERGEN_LABELS[a as keyof typeof ALLERGEN_LABELS]?.[lang] ?? a}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  '—'
                ),
            },
            {
              title: t('menu.dietary'),
              key: 'diet',
              render: (_: unknown, i) => (
                <Space size={2} wrap>
                  {i.dietaryTags.map((d) => (
                    <Tag key={d}>
                      {DIETARY_TAG_LABELS[d as keyof typeof DIETARY_TAG_LABELS]?.[lang] ?? d}
                    </Tag>
                  ))}
                </Space>
              ),
            },
            {
              title: t('menu.available'),
              key: 'avail',
              render: (_: unknown, i) => (
                <Switch
                  aria-label={`${t('menu.available')} ${i.name.fr}`}
                  checked={i.isAvailable}
                  disabled={!can('restaurant.orders.update')}
                  onChange={(v) => availability.mutate({ id: i.id, isAvailable: v })}
                />
              ),
            },
            {
              title: '',
              key: 'actions',
              render: (_: unknown, i) =>
                manage ? (
                  <Button size="small" onClick={() => openEdit(i)}>
                    {t('menu.edit')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>

      <Modal
        open={editing !== null}
        title={editing === 'new' ? t('menu.add') : t('menu.edit')}
        onCancel={() => setEditing(null)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v))}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{ loading: save.isPending }}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="nameFr" label={t('menu.nameFr')} rules={[{ required: true }]}>
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="nameEn" label={t('menu.nameEn')}>
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="price" label={t('menu.price')} rules={[{ required: true }]}>
            <InputNumber min={0} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="categoryId" label={t('menu.category')}>
            <Select
              allowClear
              options={(menu.data?.categories ?? []).map((c) => ({
                value: c.id,
                label: c.name.fr,
              }))}
            />
          </Form.Item>
          <Form.Item name="station" label={t('menu.station')}>
            <Select
              allowClear
              options={(outlet?.kitchenConfig.stations ?? []).map((s) => ({
                value: s.code,
                label: s.name,
              }))}
            />
          </Form.Item>
          <Form.Item name="dietaryTags" label={t('menu.dietary')}>
            <Select
              mode="multiple"
              options={DIETARY_TAGS.map((d) => ({ value: d, label: DIETARY_TAG_LABELS[d][lang] }))}
            />
          </Form.Item>
          <Form.Item name="allergens" label={t('menu.allergens')}>
            <Select
              mode="multiple"
              placeholder={t('menu.noAllergen')}
              options={ALLERGENS.map((a) => ({ value: a, label: ALLERGEN_LABELS[a][lang] }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={category !== null}
        title={t('menu.addCategory')}
        onCancel={() => setCategory(null)}
        onOk={() => category && addCategory.mutate(category)}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{ disabled: !category?.trim(), loading: addCategory.isPending }}
        destroyOnClose
      >
        <Input
          aria-label={t('menu.nameFr')}
          placeholder={t('menu.nameFr')}
          value={category ?? ''}
          onChange={(e) => setCategory(e.target.value)}
          maxLength={120}
        />
      </Modal>

      <Modal
        open={special !== null}
        title={t('menu.addSpecial')}
        onCancel={() => setSpecial(null)}
        onOk={() => addSpecial.mutate()}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{
          disabled: !special?.itemId || !special.from || !special.to || !special.price,
          loading: addSpecial.isPending,
        }}
        destroyOnClose
      >
        {special ? (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Select
              showSearch
              optionFilterProp="label"
              aria-label={t('menu.item')}
              placeholder={t('menu.item')}
              value={special.itemId}
              onChange={(v) => setSpecial({ ...special, itemId: v })}
              style={{ width: '100%' }}
              options={items.map((i) => ({ value: i.id, label: i.name.fr }))}
            />
            <label>
              {t('menu.from')}{' '}
              <Input
                type="date"
                value={special.from}
                onChange={(e) => setSpecial({ ...special, from: e.target.value })}
              />
            </label>
            <label>
              {t('menu.to')}{' '}
              <Input
                type="date"
                value={special.to}
                onChange={(e) => setSpecial({ ...special, to: e.target.value })}
              />
            </label>
            <InputNumber
              aria-label={t('menu.specialPrice')}
              placeholder={t('menu.specialPrice')}
              min={0}
              precision={0}
              value={special.price}
              onChange={(v) => setSpecial({ ...special, price: v })}
              style={{ width: '100%' }}
            />
          </Space>
        ) : null}
      </Modal>
    </QueryState>
  );
}
