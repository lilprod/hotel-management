import { DeleteOutlined, EditOutlined, MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Skeleton,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import {
  DEFAULT_LOYALTY_RULES,
  LOYALTY_RULE_LINE_TYPES,
  LOYALTY_TIER_BASES,
  loyaltyMultiplierSchema,
  type LoyaltyRules,
} from '@hm/shared';

import { apiClient } from '../../auth/session';
import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { Field, a11y } from '../../components/Field';
import { post } from '../../reservations/api';
import { money } from '../billing/model';
import { loyaltyKeys, useProgram } from './api';
import type { Program, Tier } from './api';

const { Text } = Typography;

const formSchema = z.object({
  name: z.string().trim().min(1, 'loyalty:errors.required').max(100),
  pointsPerUnit: z.number({ error: 'loyalty:errors.required' }).int().min(1),
  unitAmount: z.number({ error: 'loyalty:errors.required' }).int().min(1),
  pointValue: z.number({ error: 'loyalty:errors.required' }).int().min(1),
  expiryMonths: z.number().int().min(1).max(120).nullable(),
  autoEnroll: z.boolean(),
  isActive: z.boolean(),
  defaultMultiplier: loyaltyMultiplierSchema,
  departments: z.array(
    z.object({
      code: z
        .string()
        .trim()
        .regex(/^[A-Z0-9_]{1,40}$/, 'loyalty:errors.code'),
      multiplier: loyaltyMultiplierSchema,
    }),
  ),
  lineTypes: z.array(
    z.object({ type: z.enum(LOYALTY_RULE_LINE_TYPES), multiplier: loyaltyMultiplierSchema }),
  ),
  basis: z.enum(LOYALTY_TIER_BASES),
  months: z.number().int().min(1).max(60),
  downgrade: z.boolean(),
});
type Values = z.infer<typeof formSchema>;

function toValues(p: Program | null): Values {
  const r: LoyaltyRules = p?.rules ?? DEFAULT_LOYALTY_RULES;
  return {
    name: p?.name ?? 'Club Fidélité',
    pointsPerUnit: p?.pointsPerUnit ?? 1,
    unitAmount: p?.unitAmount ?? 1_000,
    pointValue: p?.pointValue ?? 10,
    expiryMonths: p ? p.expiryMonths : 12,
    autoEnroll: p?.autoEnroll ?? true,
    isActive: p?.isActive ?? true,
    defaultMultiplier: r.defaultMultiplier,
    departments: Object.entries(r.byDepartment).map(([code, multiplier]) => ({ code, multiplier })),
    lineTypes: Object.entries(r.byLineType).map(([type, multiplier]) => ({
      type: type as (typeof LOYALTY_RULE_LINE_TYPES)[number],
      multiplier: multiplier ?? 1,
    })),
    basis: r.tierPolicy.basis,
    months: r.tierPolicy.months,
    downgrade: r.tierPolicy.downgrade,
  };
}

export const toPayload = (v: Values) => ({
  name: v.name,
  currency: 'XOF',
  pointsPerUnit: v.pointsPerUnit,
  unitAmount: v.unitAmount,
  pointValue: v.pointValue,
  expiryMonths: v.expiryMonths,
  autoEnroll: v.autoEnroll,
  isActive: v.isActive,
  rules: {
    defaultMultiplier: v.defaultMultiplier,
    byDepartment: Object.fromEntries(v.departments.map((d) => [d.code, d.multiplier])),
    byLineType: Object.fromEntries(v.lineTypes.map((d) => [d.type, d.multiplier])),
    tierPolicy: { basis: v.basis, months: v.months, downgrade: v.downgrade },
  },
});

function ProgramForm({ program }: { program: Program | null }) {
  const { t } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const qc = useQueryClient();
  const readOnly = !can('loyalty.manage');
  const {
    control,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(formSchema), defaultValues: toValues(program) });
  useEffect(() => reset(toValues(program)), [program, reset]);
  const deps = useFieldArray({ control, name: 'departments' });
  const types = useFieldArray({ control, name: 'lineTypes' });
  const save = useMutation({
    mutationFn: (v: Values) =>
      apiClient.put<{ program: Program }>('/loyalty/program', toPayload(v)),
    onSuccess: () => {
      void message.success(t('settings.saved'));
      void qc.invalidateQueries({ queryKey: loyaltyKeys.all });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const [ppu, unit, value] = watch(['pointsPerUnit', 'unitAmount', 'pointValue']);
  const num = (name: 'pointsPerUnit' | 'unitAmount' | 'pointValue', min = 1) => (
    <Controller
      name={name}
      control={control}
      render={({ field }) => (
        <InputNumber
          {...a11y(`loy-${name}`, errors[name])}
          aria-label={t(`settings.${name}`)}
          min={min}
          precision={0}
          style={{ width: '100%' }}
          disabled={readOnly}
          value={field.value}
          onChange={(v) => field.onChange(v ?? undefined)}
        />
      )}
    />
  );
  return (
    <Form
      layout="vertical"
      onFinish={() => void handleSubmit((v) => save.mutate(v))()}
      aria-label={t('settings.program')}
    >
      <Card size="small" title={t('settings.program')}>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Field id="loy-name" label={t('settings.name')} error={errors.name?.message} required>
              <Controller
                name="name"
                control={control}
                render={({ field }) => (
                  <Input {...a11y('loy-name', errors.name)} disabled={readOnly} {...field} />
                )}
              />
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field id="loy-isActive" label={t('settings.isActive')}>
              <Controller
                name="isActive"
                control={control}
                render={({ field }) => (
                  <Switch
                    id="loy-isActive"
                    disabled={readOnly}
                    checked={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field id="loy-autoEnroll" label={t('settings.autoEnroll')}>
              <Controller
                name="autoEnroll"
                control={control}
                render={({ field }) => (
                  <Switch
                    id="loy-autoEnroll"
                    disabled={readOnly}
                    checked={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field
              id="loy-pointsPerUnit"
              label={t('settings.pointsPerUnit')}
              error={errors.pointsPerUnit?.message}
              required
            >
              {num('pointsPerUnit')}
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field
              id="loy-unitAmount"
              label={t('settings.unitAmount')}
              error={errors.unitAmount?.message}
              required
            >
              {num('unitAmount')}
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field
              id="loy-pointValue"
              label={t('settings.pointValue')}
              error={errors.pointValue?.message}
              required
            >
              {num('pointValue')}
            </Field>
          </Col>
          <Col xs={12} md={6}>
            <Field
              id="loy-expiry"
              label={t('settings.expiryMonths')}
              extra={t('settings.expiryHint')}
            >
              <Controller
                name="expiryMonths"
                control={control}
                render={({ field }) => (
                  <InputNumber
                    id="loy-expiry"
                    aria-label={t('settings.expiryMonths')}
                    min={1}
                    max={120}
                    precision={0}
                    style={{ width: '100%' }}
                    disabled={readOnly}
                    value={field.value}
                    onChange={(v) => field.onChange(v ?? null)}
                  />
                )}
              />
            </Field>
          </Col>
        </Row>
        <Text type="secondary" data-testid="summary">
          {t('settings.summary', {
            points: ppu || 0,
            amount: money(unit || 0),
            value: money(value || 0),
          })}
        </Text>
      </Card>

      <Card size="small" title={t('settings.rules')} style={{ marginTop: 16 }}>
        <Text type="secondary">{t('settings.rulesHint')}</Text>
        <Row gutter={16} style={{ marginTop: 12 }}>
          <Col xs={24} md={8}>
            <Field id="loy-default" label={t('settings.defaultMultiplier')}>
              <Controller
                name="defaultMultiplier"
                control={control}
                render={({ field }) => (
                  <InputNumber
                    id="loy-default"
                    aria-label={t('settings.defaultMultiplier')}
                    min={0}
                    max={10}
                    step={0.5}
                    style={{ width: '100%' }}
                    disabled={readOnly}
                    value={field.value}
                    onChange={(v) => field.onChange(v ?? 0)}
                  />
                )}
              />
            </Field>
          </Col>
        </Row>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Text strong>{t('settings.byDepartment')}</Text>
            {deps.fields.map((f, i) => (
              <Flex key={f.id} gap={8} align="start" style={{ marginTop: 8 }}>
                <Controller
                  name={`departments.${i}.code`}
                  control={control}
                  render={({ field }) => (
                    <Input
                      aria-label={t('settings.department')}
                      placeholder="SPA"
                      status={errors.departments?.[i]?.code ? 'error' : undefined}
                      disabled={readOnly}
                      {...field}
                      onChange={(e) => field.onChange(e.target.value.toUpperCase())}
                    />
                  )}
                />
                <Controller
                  name={`departments.${i}.multiplier`}
                  control={control}
                  render={({ field }) => (
                    <InputNumber
                      aria-label={t('settings.multiplier')}
                      min={0}
                      max={10}
                      step={0.5}
                      disabled={readOnly}
                      value={field.value}
                      onChange={(v) => field.onChange(v ?? 0)}
                    />
                  )}
                />
                {!readOnly ? (
                  <Button
                    aria-label={t('settings.remove')}
                    icon={<MinusCircleOutlined />}
                    onClick={() => deps.remove(i)}
                  />
                ) : null}
              </Flex>
            ))}
            {!readOnly ? (
              <Button
                type="dashed"
                icon={<PlusOutlined />}
                style={{ marginTop: 8 }}
                onClick={() => deps.append({ code: '', multiplier: 1 })}
              >
                {t('settings.addDepartment')}
              </Button>
            ) : null}
          </Col>
          <Col xs={24} md={12}>
            <Text strong>{t('settings.byLineType')}</Text>
            {types.fields.map((f, i) => (
              <Flex key={f.id} gap={8} align="start" style={{ marginTop: 8 }}>
                <Controller
                  name={`lineTypes.${i}.type`}
                  control={control}
                  render={({ field }) => (
                    <Select
                      aria-label={t('settings.lineType')}
                      style={{ minWidth: 150 }}
                      disabled={readOnly}
                      value={field.value}
                      onChange={field.onChange}
                      options={LOYALTY_RULE_LINE_TYPES.map((lt) => ({
                        value: lt,
                        label: t(`lineTypes.${lt}`),
                      }))}
                    />
                  )}
                />
                <Controller
                  name={`lineTypes.${i}.multiplier`}
                  control={control}
                  render={({ field }) => (
                    <InputNumber
                      aria-label={t('settings.multiplier')}
                      min={0}
                      max={10}
                      step={0.5}
                      disabled={readOnly}
                      value={field.value}
                      onChange={(v) => field.onChange(v ?? 0)}
                    />
                  )}
                />
                {!readOnly ? (
                  <Button
                    aria-label={t('settings.remove')}
                    icon={<MinusCircleOutlined />}
                    onClick={() => types.remove(i)}
                  />
                ) : null}
              </Flex>
            ))}
            {!readOnly ? (
              <Button
                type="dashed"
                icon={<PlusOutlined />}
                style={{ marginTop: 8 }}
                onClick={() => types.append({ type: 'EXTRA', multiplier: 1 })}
              >
                {t('settings.addLineType')}
              </Button>
            ) : null}
          </Col>
        </Row>
        {errors.departments || errors.lineTypes ? (
          <Alert type="error" showIcon style={{ marginTop: 12 }} message={t('errors.rules')} />
        ) : null}
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          {t('settings.taxesExcluded')}
        </Text>
      </Card>

      <Card size="small" title={t('settings.tierPolicy')} style={{ marginTop: 16 }}>
        <Row gutter={16}>
          <Col xs={24} md={8}>
            <Field id="loy-basis" label={t('settings.basis')}>
              <Controller
                name="basis"
                control={control}
                render={({ field }) => (
                  <Select
                    id="loy-basis"
                    aria-label={t('settings.basis')}
                    disabled={readOnly}
                    value={field.value}
                    onChange={field.onChange}
                    options={LOYALTY_TIER_BASES.map((b) => ({ value: b, label: t(`bases.${b}`) }))}
                  />
                )}
              />
            </Field>
          </Col>
          <Col xs={12} md={8}>
            <Field id="loy-months" label={t('settings.months')}>
              <Controller
                name="months"
                control={control}
                render={({ field }) => (
                  <InputNumber
                    id="loy-months"
                    aria-label={t('settings.months')}
                    min={1}
                    max={60}
                    precision={0}
                    style={{ width: '100%' }}
                    disabled={readOnly || watch('basis') === 'LIFETIME'}
                    value={field.value}
                    onChange={(v) => field.onChange(v ?? 12)}
                  />
                )}
              />
            </Field>
          </Col>
          <Col xs={12} md={8}>
            <Field id="loy-downgrade" label={t('settings.downgrade')}>
              <Controller
                name="downgrade"
                control={control}
                render={({ field }) => (
                  <Switch
                    id="loy-downgrade"
                    disabled={readOnly}
                    checked={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </Field>
          </Col>
        </Row>
        <Text type="secondary">{t('settings.tierPolicyHint')}</Text>
      </Card>
      {!readOnly ? (
        <Button type="primary" htmlType="submit" loading={save.isPending} style={{ marginTop: 16 }}>
          {t('settings.save')}
        </Button>
      ) : null}
    </Form>
  );
}

const tierForm = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_]{2,30}$/),
  name: z.string().trim().min(1).max(60),
  minPoints: z.number().int().min(0),
  discountPercent: z.number().min(0).max(100),
  perks: z.string().max(2000),
  sort: z.number().int().min(0),
  vip: z.boolean(),
});
type TierValues = z.infer<typeof tierForm>;

function TierModal({ tier, onClose }: { tier: Tier | 'new'; onClose: () => void }) {
  const { t } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const editing = tier !== 'new' ? tier : null;
  const [v, setV] = useState<TierValues>({
    code: editing?.code ?? '',
    name: editing?.name ?? '',
    minPoints: editing?.minPoints ?? 0,
    discountPercent: editing?.discountPercent ?? 0,
    perks: (editing?.perks ?? []).join('\n'),
    sort: editing?.sort ?? 0,
    vip: editing?.vip ?? false,
  });
  const parsed = tierForm.safeParse(v);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...v,
        perks: v.perks
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      return editing
        ? apiClient.patch(`/loyalty/tiers/${editing.id}`, body)
        : post('/loyalty/tiers', body);
    },
    onSuccess: () => {
      void message.success(t('tiers.saved'));
      void qc.invalidateQueries({ queryKey: loyaltyKeys.program });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const set = <K extends keyof TierValues>(k: K, x: TierValues[K]) =>
    setV((o) => ({ ...o, [k]: x }));
  return (
    <Modal
      open
      title={editing ? t('tiers.edit') : t('tiers.add')}
      onCancel={onClose}
      okText={t('settings.save')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: !parsed.success, loading: save.isPending }}
      onOk={() => save.mutate()}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Row gutter={12}>
          <Col xs={12}>
            <Form.Item label={t('tiers.code')} required>
              <Input
                aria-label={t('tiers.code')}
                value={v.code}
                onChange={(e) => set('code', e.target.value.toUpperCase())}
              />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label={t('tiers.name')} required>
              <Input
                aria-label={t('tiers.name')}
                value={v.name}
                onChange={(e) => set('name', e.target.value)}
              />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label={t('tiers.minPoints')}>
              <InputNumber
                aria-label={t('tiers.minPoints')}
                min={0}
                precision={0}
                style={{ width: '100%' }}
                value={v.minPoints}
                onChange={(x) => set('minPoints', x ?? 0)}
              />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label={t('tiers.discount')}>
              <InputNumber
                aria-label={t('tiers.discount')}
                min={0}
                max={100}
                precision={2}
                style={{ width: '100%' }}
                value={v.discountPercent}
                onChange={(x) => set('discountPercent', x ?? 0)}
              />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label={t('tiers.sort')}>
              <InputNumber
                aria-label={t('tiers.sort')}
                min={0}
                precision={0}
                style={{ width: '100%' }}
                value={v.sort}
                onChange={(x) => set('sort', x ?? 0)}
              />
            </Form.Item>
          </Col>
          <Col xs={12}>
            <Form.Item label={t('tiers.vip')}>
              <Switch aria-label={t('tiers.vip')} checked={v.vip} onChange={(x) => set('vip', x)} />
            </Form.Item>
          </Col>
          <Col xs={24}>
            <Form.Item label={t('tiers.perks')} extra={t('tiers.perksHint')}>
              <Input.TextArea
                aria-label={t('tiers.perks')}
                rows={3}
                value={v.perks}
                onChange={(e) => set('perks', e.target.value)}
              />
            </Form.Item>
          </Col>
        </Row>
      </Form>
    </Modal>
  );
}

function TiersCard({ program }: { program: Program }) {
  const { t } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Tier | 'new' | null>(null);
  const manage = can('loyalty.manage');
  const remove = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/loyalty/tiers/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: loyaltyKeys.program }),
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Card
      size="small"
      title={t('tiers.title')}
      style={{ marginTop: 16 }}
      extra={
        manage ? (
          <Button size="small" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
            {t('tiers.add')}
          </Button>
        ) : null
      }
    >
      <Table<Tier>
        size="small"
        rowKey="id"
        pagination={false}
        scroll={{ x: 560 }}
        dataSource={program.tiers}
        locale={{ emptyText: t('tiers.empty') }}
        columns={[
          {
            title: t('tiers.name'),
            dataIndex: 'name',
            render: (n: string, r) => (
              <Flex gap={4} wrap>
                <Text strong>{n}</Text>
                <Tag>{r.code}</Tag>
                {r.vip ? <Tag color="purple">VIP</Tag> : null}
              </Flex>
            ),
          },
          { title: t('tiers.minPoints'), dataIndex: 'minPoints', align: 'right' },
          {
            title: t('tiers.discount'),
            dataIndex: 'discountPercent',
            align: 'right',
            render: (d: number) => `${d} %`,
          },
          {
            title: t('tiers.perks'),
            dataIndex: 'perks',
            render: (p: string[]) => p.join(' · ') || '—',
          },
          { title: t('tiers.members'), dataIndex: 'accounts', align: 'right' },
          ...(manage
            ? [
                {
                  key: 'a',
                  title: '',
                  render: (_: unknown, r: Tier) => (
                    <Flex gap={4}>
                      <Button
                        size="small"
                        aria-label={t('tiers.edit')}
                        icon={<EditOutlined />}
                        onClick={() => setEditing(r)}
                      />
                      <Popconfirm
                        title={t('tiers.deleteConfirm')}
                        okText={t('tiers.delete')}
                        cancelText={t('common.cancel')}
                        onConfirm={() => remove.mutate(r.id)}
                      >
                        <Button
                          size="small"
                          danger
                          aria-label={t('tiers.delete')}
                          icon={<DeleteOutlined />}
                          disabled={r.accounts > 0}
                        />
                      </Popconfirm>
                    </Flex>
                  ),
                },
              ]
            : []),
        ]}
      />
      {editing ? <TierModal tier={editing} onClose={() => setEditing(null)} /> : null}
    </Card>
  );
}

/** Settings > Loyalty (OP-31): program parameters, earning rules per department / line type, tiers. */
export function LoyaltySettings() {
  const { t } = useTranslation('loyalty');
  const toMessage = useApiError();
  const q = useProgram();
  if (q.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (q.isError)
    return (
      <Alert
        type="error"
        showIcon
        message={toMessage(q.error)}
        action={
          <Button size="small" onClick={() => void q.refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  const program = q.data?.program ?? null;
  return (
    <div style={{ maxWidth: 960 }}>
      {!program ? (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('settings.none')} />
      ) : null}
      {program && !program.isActive ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('settings.inactive')}
        />
      ) : null}
      <ProgramForm program={program} />
      {program ? <TiersCard program={program} /> : null}
    </div>
  );
}
