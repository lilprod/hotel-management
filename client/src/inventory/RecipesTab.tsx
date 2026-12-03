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
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { formatXof, iKeys, iget, ipatch, ipost, idel, qs, useInventoryError } from './api';
import type { Recipe } from './api';
import { NoProperty, QueryState, useItems } from './common';
import { get } from '../reservations/api';

interface MenuOption {
  id: string;
  label: string;
}

/** Menu items of every outlet of the property, to link a recipe to dishes. */
function useMenuOptions(propertyId: string | null) {
  return useQuery({
    queryKey: [...iKeys.recipes, 'menu-options', propertyId],
    enabled: !!propertyId,
    queryFn: async (): Promise<MenuOption[]> => {
      const outlets = await get<{ items: { id: string; name: string }[] }>(
        `/restaurant/outlets${qs({ propertyId })}`,
      );
      const out: MenuOption[] = [];
      for (const o of outlets.items) {
        const m = await get<{
          categories: { items: { id: string; name: { fr: string | null; en: string | null } }[] }[];
          uncategorized: { id: string; name: { fr: string | null; en: string | null } }[];
        }>(`/restaurant/outlets/${o.id}/menu`);
        for (const i of [...m.categories.flatMap((c) => c.items), ...m.uncategorized])
          out.push({ id: i.id, label: `${i.name.fr ?? i.name.en ?? ''} — ${o.name}` });
      }
      return out;
    },
  });
}

interface RecipeForm {
  name: string;
  yieldQty: number;
  lines: { itemId: string; qty: number }[];
  menuItemIds?: string[];
}

/** Technical sheets: quantities per portion in consumption units, cost per portion, linked dishes. */
export function RecipesTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const items = useItems();
  const menu = useMenuOptions(propertyId);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Recipe | 'new' | null>(null);
  const [form] = Form.useForm<RecipeForm>();
  const list = useQuery({
    queryKey: [...iKeys.recipes, q],
    queryFn: () => iget<{ items: Recipe[] }>(`/recipes${qs({ q: q || undefined })}`),
  });
  const save = useMutation({
    mutationFn: (v: RecipeForm) =>
      editing && editing !== 'new'
        ? ipatch(`/recipes/${editing.id}`, { ...v, menuItemIds: v.menuItemIds ?? [] })
        : ipost('/recipes', { ...v, kind: 'MENU_ITEM', menuItemIds: v.menuItemIds ?? [] }),
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.recipes });
      setEditing(null);
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => idel(`/recipes/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: iKeys.recipes }),
    onError: (e) => void message.error(toMessage(e)),
  });
  if (!propertyId) return <NoProperty />;
  const rows = list.data?.items ?? [];
  const manage = can('inventory.manage');
  const open = (r: Recipe | 'new') => {
    form.resetFields();
    if (r === 'new') form.setFieldsValue({ yieldQty: 1, lines: [{}] });
    else
      form.setFieldsValue({
        name: r.name,
        yieldQty: r.yieldQty,
        lines: r.lines.map((l) => ({ itemId: l.itemId, qty: l.qty })),
        menuItemIds: r.menuItems.map((m) => m.id),
      });
    setEditing(r);
  };
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <Input.Search
          aria-label={t('search')}
          placeholder={t('search')}
          allowClear
          onSearch={setQ}
          style={{ maxWidth: 260 }}
        />
        {manage ? (
          <Button type="primary" onClick={() => open('new')}>
            {t('recipe.new')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('recipe.empty')}
      >
        <Table<Recipe>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('recipe.name'), dataIndex: 'name' },
            {
              title: t('recipe.ingredients'),
              key: 'l',
              render: (_: unknown, r) =>
                r.lines.map((l) => `${l.itemName} ${l.qty} ${l.consumptionUnit}`).join(', '),
            },
            {
              title: t('recipe.portionCost'),
              key: 'c',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.portionCost, i18n.language),
            },
            {
              title: t('recipe.dishes'),
              key: 'd',
              render: (_: unknown, r) =>
                r.menuItems.length === 0 ? (
                  <Tag>{t('recipe.unlinked')}</Tag>
                ) : (
                  r.menuItems.map((m) => (
                    <Tag
                      key={m.id}
                      color={m.price > 0 && r.portionCost / m.price > 0.4 ? 'orange' : 'green'}
                    >
                      {m.name} · {formatXof(m.price, i18n.language)}
                    </Tag>
                  ))
                ),
            },
            {
              title: '',
              key: 'a',
              render: (_: unknown, r) =>
                manage ? (
                  <Flex gap={6}>
                    <Button size="small" onClick={() => open(r)}>
                      {t('edit')}
                    </Button>
                    <Button size="small" danger onClick={() => remove.mutate(r.id)}>
                      {t('remove')}
                    </Button>
                  </Flex>
                ) : null,
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!editing}
        width={680}
        title={editing === 'new' ? t('recipe.new') : t('recipe.edit')}
        onCancel={() => setEditing(null)}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={save.isPending}
        onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      >
        <Form form={form} layout="vertical">
          <Flex gap={12} wrap>
            <Form.Item
              name="name"
              label={t('recipe.name')}
              rules={[{ required: true }]}
              style={{ flex: 3, minWidth: 220 }}
            >
              <Input maxLength={150} />
            </Form.Item>
            <Form.Item name="yieldQty" label={t('recipe.yield')} style={{ flex: 1, minWidth: 100 }}>
              <InputNumber min={0.001} precision={3} style={{ width: '100%' }} />
            </Form.Item>
          </Flex>
          <Form.List name="lines">
            {(fields, { add, remove: rm }) => (
              <>
                {fields.map((f) => (
                  <Flex key={f.key} gap={8} wrap align="start">
                    <Form.Item
                      name={[f.name, 'itemId']}
                      rules={[{ required: true }]}
                      style={{ flex: 3, minWidth: 200 }}
                    >
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder={t('item.name')}
                        aria-label={t('item.name')}
                        options={(items.data ?? []).map((i) => ({
                          value: i.id,
                          label: `${i.name} (${i.consumptionUnit ?? i.unit})`,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item name={[f.name, 'qty']} rules={[{ required: true }]}>
                      <InputNumber
                        min={0.001}
                        precision={3}
                        placeholder={t('recipe.qtyPerPortion')}
                        aria-label={t('recipe.qtyPerPortion')}
                      />
                    </Form.Item>
                    {fields.length > 1 ? (
                      <Button onClick={() => rm(f.name)}>{t('remove')}</Button>
                    ) : null}
                  </Flex>
                ))}
                <Button onClick={() => add({})}>{t('recipe.addLine')}</Button>
              </>
            )}
          </Form.List>
          <Form.Item
            name="menuItemIds"
            label={t('recipe.dishes')}
            style={{ marginTop: 12 }}
            extra={t('recipe.dishesHelp')}
          >
            <Select
              mode="multiple"
              showSearch
              optionFilterProp="label"
              loading={menu.isLoading}
              options={(menu.data ?? []).map((m) => ({ value: m.id, label: m.label }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
